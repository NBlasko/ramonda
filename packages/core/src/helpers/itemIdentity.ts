import { valueEqual } from "./valueEqual";
import { diagnose } from "../debug/diagnostics";
import { unwrapArray } from "../debug/mutationGuard";

/**
 * The identity an item carries WITH it, so a replaced object can still be the
 * row it replaces.
 *
 * ## Why the object, and not a map
 *
 * `ListEngine` already maps item → id, keyed by reference. That is enough while
 * the app keeps its references, and useless the moment data arrives from outside:
 * a refetch, a `JSON.parse`, a deserialize hands over objects nothing has seen,
 * every lookup misses, and every row is destroyed and built again — `@destroyed`,
 * `@created`, and whatever the row was holding, gone. Measured on a two-row list
 * where one title changed: both rows recreated, and a half-typed draft lost.
 *
 * An identity written ONTO the item travels with the data instead of with the
 * region, so it survives being handed around, and one item has one identity in
 * every list that shows it.
 *
 * ## Why a symbol, and non-enumerable
 *
 * It has to be invisible to everything the app does with its own data.
 * `JSON.stringify` never sees a symbol. `Object.keys`, `for…in` and equality
 * helpers never see a non-enumerable one. And SPREAD — `{ ...row }` — copies own
 * enumerable symbols, so an enumerable identity would give a copy the same
 * identity as its original, which is the one thing that must never happen: two
 * rows, one id. Non-enumerable, a copy is born with none and is aligned like any
 * other new object.
 *
 * ## A frozen item keeps its identity too
 *
 * `Object.defineProperty` throws on a frozen or sealed object, and for a while
 * that meant those rows had no identity at all — measured, a refetch of frozen
 * rows rebuilt every one of them, changed or not. Freezing your data is a
 * reasonable thing to do and it should not cost you that.
 *
 * So the write falls back to a WeakMap keyed on the item. It is the same identity
 * by every other measure — invisible to serialization, to `Object.keys`, to
 * spread — and weak keys mean an item that goes out of scope takes its entry with
 * it. Only a PRIMITIVE has nowhere to put one, and a primitive does not need one:
 * its value, or which occurrence it is, is already its identity.
 */
/**
 * From the GLOBAL symbol registry, not a fresh symbol.
 *
 * `Symbol.for` survives a build that ends up with two copies of core, where a
 * fresh symbol would quietly give the same row two identities.
 */
export const ITEM_ID = Symbol.for("ramonda.item");

interface Identified {
  [ITEM_ID]?: string;
}

interface Stores {
  /** For items that cannot be written to. Weak, so an item that goes takes its entry. */
  frozen: WeakMap<object, string>;
  /**
   * The items whose identity a list's pairing of two arrays guessed — see `carryIdentity` — rather than one
   * given to it: by the list that showed it first, by `merge()` from the identity the app named. Weak, as
   * `frozen`.
   */
  guessed: WeakSet<object>;
}

/** From the global symbol registry, as `ITEM_ID`: two copies of core in one build share one set of stores. */
const STORES = Symbol.for("ramonda.item.stores");
let held: Stores | undefined;

/**
 * The stores, made on first use: importing core writes nothing. Each one is filled in if missing, so a copy of
 * core that keeps one store more than the copy that made them finds it too. In a realm whose global cannot be
 * written — hardened, as SES does — this copy uses the stores it finds there and keeps the rest itself.
 */
function stores(): Stores {
  if (held !== undefined) return held;
  let shared: Partial<Stores> = {};
  try {
    shared = (globalThis as { [STORES]?: Partial<Stores> })[STORES] ??= shared;
    shared.frozen ??= new WeakMap();
    shared.guessed ??= new WeakSet();
  } catch {
    // Not written: see above.
  }
  held = { frozen: shared.frozen ?? new WeakMap(), guessed: shared.guessed ?? new WeakSet() };
  return held;
}

/**
 * The object the stores know an item by. In development an item read from a `@state` value is the state guard's
 * proxy of it, and another list may hand over the object itself: both are one item, as in production, where
 * there is no guard. A value whose reads throw — a revoked Proxy — is known as it is.
 */
function raw(item: object): object {
  // `if (__DEV__) { … }`, never `if (!__DEV__) return`: see the note in `helpers/common.ts`.
  if (__DEV__) {
    try {
      return unwrapArray(item);
    } catch {
      // Known as it is.
    }
  }
  return item;
}

/** The identity given to an item, as opposed to one a pairing guessed — see `Stores`. */
export function givenIdentityOf(item: unknown): string | undefined {
  return item !== null && typeof item === "object" && stores().guessed.has(raw(item)) ? undefined : identityOf(item);
}

export function identityOf(item: unknown): string | undefined {
  if (item === null || typeof item !== "object") return undefined;
  // The property first: it is where all but the frozen ones keep it, and a miss
  // is the only thing that pays for the second lookup.
  let own: string | undefined;
  try {
    own = (item as Identified)[ITEM_ID];
  } catch {
    // A proxy whose reads throw — a revoked one — throws on the write too: its identity is where a frozen item's is.
  }
  return own ?? stores().frozen.get(raw(item as object));
}

/** Writes an identity onto an item. A primitive has nowhere to put one, and needs none. */
export function stampIdentity(item: unknown, id: string): void {
  if (item === null || typeof item !== "object") return;
  let written = false;
  try {
    Object.defineProperty(item, ITEM_ID, {
      value: id,
      enumerable: false,
      configurable: true,
      writable: true,
    });
    // Read back: a proxy whose reads throw takes the write and never gives it back — see `identityOf`.
    written = (item as Identified)[ITEM_ID] === id;
  } catch {
    // Frozen or sealed.
  }
  // Somewhere else, then — see the note at the top.
  if (!written) stores().frozen.set(raw(item as object), id);
}

/**
 * Writes the identity `merge()` carries onto an item — the row's it was paired with, by the app's key or, with no
 * key, by position: given, whatever a pairing guessed for the item before. `stampIdentity` alone writes onto items that carry none, which no pairing
 * guessed, and pays nothing for this.
 */
export function giveIdentity(item: unknown, id: string): void {
  if (item !== null && typeof item === "object") stores().guessed.delete(raw(item));
  stampIdentity(item, id);
}

/**
 * How many rows a value a list is given has room for, from its `length`: a count, or none for a length that is no
 * count — negative, a fraction. A length no array can have throws, as building an array of it does: read up to
 * it, the list would read for ever.
 */
export function rowCount(length: number): number {
  if (length > 4294967295) throw new RangeError("Invalid array length");
  return Number.isInteger(length) && length > 0 ? length : 0;
}

/**
 * The items of a value a list is given, as an array: one that is not an array — an array-like — is read by index
 * while the index is below its length, as the list reads it, so its length here is the count of its rows.
 */
function rowsOf(value: readonly unknown[]): readonly unknown[] {
  if (Array.isArray(value)) return value;
  rowCount(value.length);
  const rows: unknown[] = [];
  for (let k = 0; k < value.length; k++) rows.push(value[k]);
  return rows;
}

/**
 * Carries identity from the array a list is showing to the array replacing it.
 *
 * This is the piece that makes "the same row, changed" expressible at all. A
 * changed row shares nothing with its predecessor — not the reference, not the
 * contents — so no comparison of the two ALONE can pair them. What pairs them is
 * their NEIGHBOURS: the rows around them that did not change.
 *
 * So it runs the same shape as a text diff. Rows equal by value are anchors, and
 * they are matched first. Whatever sits between two anchors in the old array is
 * then paired, in order, with whatever sits between the same two anchors in the
 * new one — that pairing is what a changed row rides across.
 *
 * ## What it costs, and what it saves — measured
 *
 * The instinct is that this is overhead paid by someone who did not write a key.
 * It is the opposite. A refetch replaces every object, so without this every row
 * is destroyed and built again — `@destroyed`, `@created`, a fresh DOM node and a
 * fresh reactive scope each — and comparing the two arrays once, linearly, is an
 * order of magnitude cheaper than that:
 *
 * ```
 *   rows    with this   without
 *    100      4.6 ms     11.5 ms
 *    500     13.6 ms     40.3 ms
 *   2000     44.9 ms    277.3 ms
 * ```
 *
 * Six times, at two thousand rows, and the gap widens with the list. In the
 * bundle it is 737 B gzipped, 3.3% of the production build.
 *
 * That is what settles whether it earns its place, because `RMD023` — which asks
 * for the key that would make this unnecessary — is DEV ONLY. Whoever does not
 * see it ships to production, and this is what stands between them and a list
 * that tears itself down on every fetch. Deleting it would penalise exactly the
 * person who missed the warning, silently, and six-fold.
 *
 * It costs nothing to anyone who DOES write a key: a list that carried keys last
 * pass skips this entirely, so the price is paid only where the alternative is
 * worse.
 *
 * The failure mode people fear from positional matching is exactly what this
 * avoids, and per ROW rather than by a threshold: a pair is only made when the
 * two still have a field in common, so page 2 of a table shares nothing with
 * page 1 and inherits none of it. That check is the whole guard. An earlier
 * version ALSO bailed out when no two rows were value-equal, which read as extra
 * safety and was not: it threw away the case where every row of a grid was
 * edited at once — a `.map` adding a cell to each — so every row rebuilt and
 * every cell inside it lost its state. Removing it changed nothing about
 * pagination, which was never carried by the anchors.
 *
 * Two answers, for each object of `next` paired with one of `before`. Written onto the object, if it carries
 * none: the identity the old object carries, which every list showing it finds its row by — a guess, which an
 * identity given to an object outranks (see `Stores`). Handed back, at its position: the id THIS list gave
 * the row of the old object — `idAt` answers it for a position of `before` — which a list mints for an object
 * it holds twice, or beside one carrying the same identity, and no other list knows. None for an object that
 * carries an identity it was given, which finds its row; nor for one whose pairing names the row such an
 * object finds.
 */
export function carryIdentity(
  before: readonly unknown[],
  next: readonly unknown[],
  idAt: (index: number) => string | undefined,
  owner = "list",
): (string | undefined)[] | undefined {
  before = rowsOf(before);
  next = rowsOf(next);
  if (before.length === 0 || next.length === 0) return undefined;

  /** For each index in `next`, the index in `before` it was paired with. */
  const pairedTo = new Int32Array(next.length).fill(-1);
  const claimed = new Uint8Array(before.length);
  let unpaired = 0;

  // Anchors by REFERENCE first, which is most of them and costs a map lookup.
  // An update that kept its references — the ordinary local edit — finds every
  // row here and never builds the value index below at all.
  const byReference = new Map<unknown, number[]>();
  for (let i = 0; i < before.length; i++) {
    const at = byReference.get(before[i]);
    if (at) at.push(i);
    else byReference.set(before[i], [i]);
  }

  for (let i = 0; i < next.length; i++) {
    const at = byReference.get(next[i]);
    if (at !== undefined && at.length > 0) {
      const candidate = at.shift()!;
      pairedTo[i] = candidate;
      claimed[candidate] = 1;
    } else {
      unpaired++;
    }
  }

  // Every row accounted for by reference: nothing to carry, and the whole value
  // pass is skipped. This is the shape of a list nothing external touched.
  if (unpaired === 0) return undefined;

  // Anchors by VALUE, for the rows a refetch replaced. Bucketed by a cheap
  // signature so this is one linear pass rather than every-against-every.
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < before.length; i++) {
    if (claimed[i] === 1) continue;
    const key = signature(before[i]);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(i);
    else buckets.set(key, [i]);
  }

  for (let i = 0; i < next.length; i++) {
    if (pairedTo[i] !== -1) continue;
    const bucket = buckets.get(signature(next[i]));
    if (bucket === undefined) continue;
    for (const candidate of bucket) {
      if (claimed[candidate] === 1) continue;
      if (!valueEqual(before[candidate], next[i])) continue;
      pairedTo[i] = candidate;
      claimed[candidate] = 1;
      break;
    }
  }

  // The runs between anchors, paired in order. `anchorBefore` walks the old
  // array's position for the last anchor seen, so an unmatched run knows which
  // stretch of the old array it corresponds to.
  let lastPairedNext = -1;
  let lastPairedBefore = -1;

  /**
   * The rows between two anchors, paired by how much they still have in common.
   *
   * Pairing them in order — first with first — is what a naive positional match
   * does, and it is wrong exactly where it matters. Measured on a front insert
   * that also changed a row: the BRAND NEW row was paired with the row above it,
   * took its identity and its half-typed draft, while the row that had merely
   * changed was handed a fresh one. Precisely inverted.
   *
   * So the run is paired by overlap instead: how many of the item's own primitive
   * fields still hold the same value. No field is privileged — an `id` counts for
   * exactly as much as a `title`, which is what keeps this from being the "guess
   * the id field" rule that cannot be made safe. A row that changed one field of
   * five still overlaps in four; a row that was never here overlaps in none, and
   * zero overlap is never a pair.
   */
  /**
   * Field values that occur more than once in the outgoing array.
   *
   * A field only says WHICH row this is if its value sets that row apart. `done:
   * false` on every row of a to-do list says nothing about which row it is, and
   * counting it is how page 2 of a table came to inherit page 1's rows: every row
   * shared the flag, so every pair scored a point and the first candidate won.
   * Measured — the half-typed draft moved to a different entity.
   */
  const common = new Set<string>();
  {
    const seen = new Map<string, number>();
    // By index, as a list reads the array: a value with a length need not be iterable.
    for (let k = 0; k < before.length; k++) {
      const item = before[k];
      if (item === null || typeof item !== "object") continue;
      for (const [key, value] of Object.entries(item as Record<string, unknown>)) {
        if (value !== null && typeof value === "object") continue;
        const at = `${key}\u0000${String(value)}`;
        const count = (seen.get(at) ?? 0) + 1;
        seen.set(at, count);
        if (count > 1) common.add(at);
      }
    }
  }

  const pairRun = (nextFrom: number, nextTo: number, beforeFrom: number, beforeTo: number) => {
    for (let n = nextFrom; n < nextTo; n++) {
      let best = -1;
      let bestScore = 0;
      for (let b = beforeFrom; b < beforeTo; b++) {
        if (claimed[b] === 1) continue;
        const score = overlap(before[b], next[n], b, n, common);
        if (score > bestScore) {
          bestScore = score;
          best = b;
        }
      }
      if (best === -1) {
        if (__DEV__) reportUnidentifiable(next[n], common, owner);
        continue;
      }
      pairedTo[n] = best;
      claimed[best] = 1;
    }
  };

  for (let i = 0; i < next.length; i++) {
    if (pairedTo[i] === -1) continue;
    pairRun(lastPairedNext + 1, i, lastPairedBefore + 1, pairedTo[i]);
    lastPairedNext = i;
    lastPairedBefore = pairedTo[i];
  }
  pairRun(lastPairedNext + 1, next.length, lastPairedBefore + 1, before.length);

  // The identities objects of `next` were given — by `merge()` from the app's own key, by the list that showed
  // them first — each of which finds its row before any pairing does: one object given it. Two given one — a
  // `merge()` of two copies a refetch carried one identity onto — say nothing about which is its row, and are
  // paired as the others are.
  let given: Set<string> | undefined;
  let twice: Set<string> | undefined;
  // By index, as a list reads the array: a value with a length need not be iterable.
  for (let i = 0; i < next.length; i++) {
    const id = givenIdentityOf(next[i]);
    if (id === undefined) continue;
    if (given?.has(id)) (twice ??= new Set()).add(id);
    else (given ??= new Set()).add(id);
  }
  if (twice !== undefined) for (const id of twice) given!.delete(id);
  const rows: (string | undefined)[] = new Array(next.length);
  for (let i = 0; i < next.length; i++) {
    const from = pairedTo[i];
    if (from === -1) continue;
    const own = givenIdentityOf(next[i]);
    if (own === undefined || twice?.has(own)) {
      const row = idAt(from);
      if (row === undefined || given === undefined || !given.has(row)) rows[i] = row;
    }
    // Only an identity the engine actually minted travels. An old item that was
    // never rendered has none, and inventing one here would hand the new item an
    // id no region knows.
    // Nor one an object of this array was given — to one object, or to two: one more would carry it.
    const id = identityOf(before[from]);
    if (id !== undefined && identityOf(next[i]) === undefined && !given?.has(id) && !twice?.has(id)) {
      stampIdentity(next[i], id);
      stores().guessed.add(raw(next[i] as object));
    }
  }
  return rows;
}

/**
 * How many of two items' own primitive fields still agree.
 *
 * Only own primitive fields, and only at the top level: a nested object is what
 * `valueEqual` is for, and walking it here would pay a deep comparison for every
 * candidate in a run rather than once for the pair that wins.
 *
 * ## A field that only restates the position is skipped
 *
 * `aAt` and `bAt` are where the two items sit in their arrays. A field whose
 * value equals that on BOTH sides is not describing the row, it is describing
 * where the row is — which position already says. Counting it lets it outvote a
 * field that does identify the row.
 *
 * Not hypothetical: a form's array rows are `{ id, index, field }`, so deleting
 * the first row leaves the survivor `{ id: "b", index: 0 }` to be matched against
 * `{ id: "a", index: 0 }` and `{ id: "b", index: 1 }` — one point each, the tie
 * broken by whichever came first, and the survivor took the DELETED row's
 * identity. Measured through the SSR playground, which marks a row's input and
 * checks it survives: the node was reused for the wrong row, taking its focus and
 * caret with it.
 *
 * Skipping can only REMOVE evidence, never invent it, so a field that happens to
 * equal its index by coincidence costs a little precision and cannot make a
 * false pair.
 */
/**
 * Reports a row that could not have been identified by ANY candidate — as opposed
 * to one that simply is not here yet.
 *
 * The distinction is the whole reason this can be said at all. A new row in a
 * paginated table is unpaired too, and reporting that would put a warning on
 * correct code — which is how a diagnostic becomes noise people scroll past. So
 * this asks about the ROW rather than the outcome: does it carry a single field
 * that could ever have paired it? A row of nothing but nested data, or one whose
 * every field is a flag its neighbours share, cannot be told from its siblings by
 * anything, and no amount of new data will change that.
 */
function reportUnidentifiable(item: unknown, common: Set<string>, owner: string): void {
  if (item === null || typeof item !== "object") return;

  for (const [key, value] of Object.entries(item as Record<string, unknown>)) {
    // Nested values are compared by `valueEqual`, never counted as evidence.
    if (value !== null && typeof value === "object") continue;
    // Shared with a sibling, so it identifies neither of them.
    if (common.has(`${key}\u0000${String(value)}`)) continue;
    return;
  }

  diagnose("RMD051", owner, `A row rendered by ${owner} has no field that tells it apart from its siblings.`, {
    owner,
  });
}

const DISTINCT = 2;
const POSITIONAL = 1;

function overlap(a: unknown, b: unknown, aAt: number, bAt: number, common: Set<string>): number {
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return Object.is(a, b) ? DISTINCT : 0;
  }

  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  let score = 0;
  for (const key of Object.keys(left)) {
    const value = left[key];
    if (value !== null && typeof value === "object") continue;
    // Shared by several rows, so it does not tell them apart. See `common`.
    if (common.has(`${key}\u0000${String(value)}`)) continue;
    if (!Object.is(value, right[key])) continue;

    // A match on a field that equals its own index on both sides is worth LESS,
    // not nothing. Both readings are real: `{ id, index, field }` has a field
    // that only restates the position, and `items.map((x, i) => ({ id: i }))`
    // has an identity that happens to look like one. Discarding it fixed the
    // first and broke the second — measured: editing the first row of an
    // id-as-index list rebuilt it and lost what its component held. Weighted, the
    // form row is decided by its `id` (a full match beats a positional one) and
    // the id-as-index row still has its half point when nothing else is left.
    score += value === aAt && right[key] === bAt ? POSITIONAL : DISTINCT;
  }
  return score;
}

/**
 * A cheap bucket key — enough to keep unrelated rows apart, never enough to say
 * two rows are the same row. `valueEqual` decides that.
 */
function signature(value: unknown): string {
  if (value === null || typeof value !== "object") return `p${String(value)}`;
  if (Array.isArray(value)) return `a${value.length}`;

  let out = "o";
  for (const key of Object.keys(value).sort()) {
    const field = (value as Record<string, unknown>)[key];
    out += `${key}=${field === null || typeof field !== "object" ? String(field) : "~"};`;
  }
  return out;
}
