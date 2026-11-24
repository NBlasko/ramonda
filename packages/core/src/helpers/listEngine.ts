import { enclosingBlock, type EnclosingBlock } from "../core/enclosingBlock";
import type { VNode, ListNode } from "../types/vdom";
import { IS_LIST, attach, detach } from "../helpers/constants";
import { isListNode } from "../vdom/guards";
import { trackerContainer } from "../reactivity/tracker";
import type { State } from "../reactivity/State";
import { diagnose } from "../debug/diagnostics";
import { checkRowStability, isStrictRender } from "../debug/renderStability";
import { identityOf, stampIdentity, carryIdentity } from "./itemIdentity";
import { createId } from "./createId";
import type { Each, ItemRender } from "../base/list";

/**
 * What a row has read before its first run: nothing. Shared by every new row, and never written —
 * a run records into a set of its own (see `buildItem`).
 */
const NO_DEPS: Set<State<unknown>> = new Set();

/**
 * DEV-only: builds the row a SECOND time and reports what came out different — RMD020, for the one
 * position its double render cannot reach.
 *
 * `list()` is lazy on purpose: the second render rebuilds the descriptor, and the builder is called
 * from here instead. So an inline handler or a rebuilt object inside a row was silent, while the
 * same thing written outside a list was reported. This is the same check, in the only place that has
 * two builds of a row to compare.
 *
 * ## Why HERE and not in `render()`
 *
 * Two reasons, and the second is the expensive one. A row built during `render()` would be built
 * outside its item scope, so its signal reads would register against whatever tracker the render
 * has — changing which dependencies exist, in development only. And it would build every row on
 * every render, including the ones the engine was about to REUSE. Here, only a row that is actually
 * being built is built twice, so a list whose rows are all reused pays nothing at all.
 *
 * ## The tracker is detached for the second build
 *
 * `null` — not the item scope, and not the enclosing one. The second vnode is thrown away, so its reads
 * must not add dependencies that would invalidate rows nothing read, and must not land in an enclosing
 * `@compute` either.
 */
function checkRow<T>(
  host: ListHost,
  item: T,
  render: ItemRender<T>,
  matched: boolean,
  first: VNode | null | undefined,
): void {
  if (!isStrictRender() || first === null || first === undefined) return;

  const previous = trackerContainer.current;
  trackerContainer.current = null;
  let second: VNode | null | undefined;
  try {
    second = render(item, matched);
  } finally {
    trackerContainer.current = previous;
  }

  if (second === null || second === undefined) return;
  checkRowStability(host.name, "row", first, second);
}

/**
 * Names what came back instead of an element, in the words the writer would use.
 *
 * "an object" for a nested `list()` would send someone looking for a stray object
 * literal; the nested list is the mistake worth naming, because it is the one a
 * reasonable person makes.
 */
function describe(value: unknown): string {
  if (Array.isArray(value)) return "an array";
  if (isListNode(value)) return "a nested `list()`";
  return `a ${typeof value}`;
}

/**
 * One item's reactive scope: the vnode it produced, and the signals reading it
 * touched. While none of those changed and the item is the same object, the
 * mapper does not run again and the diff does not walk into its subtree.
 *
 * Ramonda re-renders a component body, so this cannot fall out of never running it
 * again — it has to be per item and explicit. The effect is what matters: work is
 * proportional to what changed, not to the list length.
 */
interface ItemScope<T> {
  /** The listener id the row subscribes under. */
  id: number;
  item: T;
  /**
   * The position the vnode was built at.
   *
   * Not part of the item, and not a signal — it is where the item sat in `each`
   * last pass. A reorder changes it while changing nothing else the skip looks
   * at, so it is checked separately, and only for a mapper that can see it.
   */
  index: number;
  vnode: VNode;
  /** The signals the row's last run read, each subscribed with the scope itself. */
  deps: Set<State<unknown>>;
  /**
   * An empty set the next run records into, swapped with `deps` each run — see `buildItem`. Made when
   * the row runs a second time: most rows never do, and an empty `Set` made for each of 1,000 rows
   * measured 120 B a row.
   */
  spare: Set<State<unknown>> | undefined;
  /** Called by a signal the row read when it changes — the scope is its own listener, see `newScope`. */
  onChange: () => void;
  /** The host the row's last run was built for, which `onChange` asks to render again. */
  host: ListHost;
  /**
   * True while the row's callback runs. Last run's subscriptions stay on through the run, so a write the
   * callback makes to a signal it read last time reaches this row's own listener — which answers nothing
   * then, as when the row was detached from everything while it ran. Measured without it: one extra
   * render of the host for a row that bumps a counter it reads.
   */
  building: boolean;
  dirty: boolean;
  /**
   * The callback produced nothing for this row last time. The scope stays — its subscriptions are what bring
   * the row back when what it read changes — and is used again, never replaced by a new one.
   */
  empty: boolean;
  /**
   * Something INSIDE this row changed while the row itself did not: a list in it has a row that is
   * dirty. The callback need not run again — its vnode is still right — but the diff must open the
   * row, because opening it is the only way to reach the list that changed. See `markRowsAbove`.
   */
  dirtyBelow: boolean;
  /** The engine this row belongs to, so a list inside it can climb from row to row. */
  engine: ListEngine<unknown>;
  /** The id the row is keyed by in this engine — what `scopes` holds it under. */
  key?: string;
  /** The `key` the row's element carried last run, its own — what `matchKey` is compared with. */
  ownKey: unknown;
  /** Whether the row was last built as matching the list's `matchKey`. */
  matched: boolean;
  addDep(state: State<unknown>): void;
}

export type RowScope = ItemScope<unknown>;

/**
 * The list row the diff is inside right now, or `undefined` outside every list and inside a component.
 *
 * Set by `reconcileEntries` and `hydrateLevel` while they walk a list's rows, and read by `build`: a
 * list built there is INSIDE that row, and is told so. A component resets it, because a component's
 * lists report to the component, which re-renders itself — nothing above it has to be opened.
 */
export const enclosingRow: { current: RowScope | undefined } = { current: undefined };

/**
 * Where a list reports when the level that holds it was given a host of its own — a `ChildrenRegion`'s,
 * whose children came from a hook's props factory rather than a render.
 *
 * `reconcileEntries` and `hydrateLevel` take that host as a parameter, and an element's children are
 * reconciled by a call that is not handed it: `children: <ul>{list(…)}</ul>` gave the list the
 * owner's host, the owner re-rendered with the factory's cache still clean, and nothing reconciled the
 * region. This carries it down through elements; a component resets it, because a component's lists
 * report to the component.
 */
export const enclosingHost: { current: ListHost | undefined } = { current: undefined };

/**
 * Runs `run` with `row` and `host` as the list context, and puts what was there back after — however
 * `run` ends. The one place that saves and restores the two, so no entry into the diff can restore
 * one and forget the other. A walk over a list's rows moves `enclosingRow` from row to row inside
 * `run`; that is restored here too.
 */
export function inListContext<T>(row: RowScope | undefined, host: ListHost | undefined, run: () => T): T {
  const outerRow = enclosingRow.current;
  const outerHost = enclosingHost.current;
  enclosingRow.current = row;
  enclosingHost.current = host;
  try {
    return run();
  } finally {
    enclosingRow.current = outerRow;
    enclosingHost.current = outerHost;
  }
}

/**
 * Runs one level of a reconcile or a hydration in the list context it sets: `rows` when its children
 * are a list's rows, `host` when they are a region's. Only such a level saves and restores the
 * context; every other level — nearly all of them — leaves it as it found it, and runs as it is.
 */
export function inLevel<T>(rows: readonly unknown[] | undefined, host: ListHost | undefined, run: () => T): T {
  if (rows === undefined && host === undefined) return run();
  return inListContext(enclosingRow.current, host ?? enclosingHost.current, run);
}

/**
 * Runs a reconcile or a hydration that starts a level of its own — a root, a component's own render,
 * a hook's block — outside any row and any region's host, and in `block`: the portal block a region
 * reconciles, and no block for every other entry. A component built inside a block's render takes
 * the block from its parent instead (`ComponentRuntime.block`), so a ROOT started from inside one —
 * which has no parent — belongs to nothing.
 *
 * Every one of these entries runs from a drain today, where both are already empty; this makes that
 * a property of the entry rather than of the order things happen to run in. A root mounted, or a
 * component re-rendered, synchronously inside a row walk would otherwise give its lists that row as
 * their parent and that region's host.
 */
/**
 * Whether the list context is already what `atTopLevel` would set — no row, no region's host, and
 * `block` — so a caller can run its reconcile directly, without handing it over as a callback. A
 * callback is a closure, and a closure keeps its function's variables in a context made on every call.
 */
export function isAtTopLevel(block?: EnclosingBlock): boolean {
  return enclosingRow.current === undefined && enclosingHost.current === undefined && enclosingBlock.current === block;
}

export function atTopLevel<T>(run: () => T, block?: EnclosingBlock): T {
  // From a drain — every entry today — all three are already empty, and there is nothing to restore.
  if (isAtTopLevel(block)) return run();
  const outerBlock = enclosingBlock.current;
  enclosingBlock.current = block;
  try {
    return inListContext(undefined, undefined, run);
  } finally {
    enclosingBlock.current = outerBlock;
  }
}

/** What the engine needs from whoever owns the list. */
export interface ListHost {
  /**
   * Schedules a re-render of the component the list belongs to.
   *
   * A signal an item read usually re-renders that component by itself, but not
   * when it belongs to something else. Asking explicitly makes an item's
   * staleness impossible to sit on; the queue de-duplicates.
   */
  reBuild(): void;
  /** Names the owner in a diagnostic. */
  name: string;
}

/**
 * The whole list algorithm: minted identity, per-item reactive scopes, and the
 * whole-list skip.
 *
 * Extracted when the `For` hook and `list()` briefly coexisted, so the subtlety
 * lived in one place. `For` is gone; the split is kept because the engine holds
 * only STATE, and the diff owning where that state lives is what makes a region
 * per parent and per position for free.
 */
/** The ids of one item's occurrences: one id for the item a list holds once, an array past that. */
type Ids = string | string[];

function countOf(ids: Ids | undefined): number {
  return ids === undefined ? 0 : typeof ids === "string" ? 1 : ids.length;
}

function idAt(ids: Ids | undefined, occurrence: number): string | undefined {
  if (ids === undefined) return undefined;
  if (typeof ids === "string") return occurrence === 0 ? ids : undefined;
  return ids[occurrence];
}

export class ListEngine<T> {
  /**
   * item → the ids minted for it, one per occurrence.
   *
   * An array when the list holds the same item twice (`[tag, tag]`): the 2nd occurrence
   * gets its own id and both rows stay stable. Reference identity cannot tell two
   * occurrences apart, and neither could a hand-written key. One id, not an array, for an
   * item the list holds once — nearly every item — so a pass over 1000 rows does not build
   * 1000 arrays to say so.
   */
  private ids = new Map<T, Ids>();
  /** key → the scope that produced its vnode last render. */
  private scopes = new Map<string, ItemScope<T>>();
  /**
   * The row of an outer list this list sits in, or `undefined` when it sits in a render of its own.
   *
   * Taken from `enclosingRow` on every build, so it follows the list if the diff ever builds it from
   * somewhere else.
   */
  parent: RowScope | undefined;

  /** The array and the result of the last full pass, for the whole-list skip. */
  private lastEach: readonly T[] | undefined;
  /**
   * The row callback from last pass, and the whole of how a stale capture is refused.
   *
   * ## What it decides
   *
   * A row is reused when nothing it READ has moved. That is exact for what the callback reads inside
   * itself — the tracker records every such read, at any call depth, in any module. It is blind to a
   * value read OUTSIDE and closed over:
   *
   * ```tsx
   * const label = this.label;                                  // read here
   * list(rows, () => <li>{label}</li>)                          // row tracks nothing
   * ```
   *
   * The row then depends on nothing, is never invalidated, and serves the first `label` for the life
   * of the list. Measured before this existed: `"old"` where the same field outside the list read
   * `"new"`.
   *
   * ## Why the reference answers it
   *
   * Nothing can look inside a closure and enumerate what it captured. But a closure that could have
   * captured a render's locals is, by construction, CREATED in that render — so its reference is new.
   * A callback that cannot capture is written where a render cannot reach it, and its reference is
   * stable. Measured over three renders: a class method gives 1 distinct reference, a module-level
   * function 1, an inline arrow 3.
   *
   * So one identity check classifies every form correctly, with no form detection and nothing static:
   * a method or a module-level function keeps the fast path, and a fresh closure rebuilds.
   *
   * ## What rebuilding costs, measured
   *
   * 10 000 rows, five re-renders from an unrelated signal: the stable form does 0 row builds, the
   * inline form does 50 000 — and **both do 5 DOM writes.** The diff finds the rows equal and touches
   * nothing. So the cost is JS only, closures and small objects, and the expensive half of a render is
   * untouched. That is what a framework without this cache does for every list, every render.
   *
   * Wall clock cannot measure it here — jsdom swings wider than the effect, and one attempt was
   * outright invalid — so the operation counts above are the claim.
   */
  private lastBuilder: ItemRender<T> | undefined;
  private lastNode: ListNode | undefined;
  /** Set by any scope's invalidation; cleared when a full pass runs. */
  private anyDirty = false;
  /** Set by `buildItem` so the caller can store the scope it just refreshed. */
  private lastScope: ItemScope<T> | undefined;

  /** Last pass's scope at each position of `each`, `undefined` where the position produced no row. */
  private byIndex: (ItemScope<T> | undefined)[] | undefined;
  /** Whether last pass's rows carried keys of their own. See `keyed`. */
  private wasKeyed = false;

  /** Whether the list was given a `matchKey` last pass, and which — see `ListOptions`. */
  private matching = false;
  private matchKey: unknown = undefined;
  /** The keys, when `matchKey` is an array. */
  private matchSet: Set<unknown> | undefined = undefined;

  build(descriptor: ListDescriptor<T>, host: ListHost, owner: unknown): ListNode {
    const each = descriptor.each;
    const render = descriptor.builder;
    this.parent = enclosingRow.current;

    /**
     * No array at all — `undefined` while data is loading, or a conditional that has gone away.
     *
     * The remembered pass has to be FORGOTTEN here, and not remembering it was a bug that predates
     * `lastBuilder`: `wrap` below sets `lastNode` to this empty node while `lastEach` still holds the
     * array from before, so handing the SAME array back later matched the whole-list skip against an
     * empty node and rendered nothing, for ever. Measured on `main` as well as here —
     * `rows → undefined → the same rows` gave 2 rows, then 0, then 0.
     */
    if (!each) {
      this.lastEach = undefined;
      this.lastBuilder = undefined;
      return this.wrap(owner, []);
    }

    // A callback this pass did not have last pass may have closed over anything, so neither skip
    // below is safe for it. See `lastBuilder`.
    const builderChanged = render !== this.lastBuilder;
    this.lastBuilder = render;

    // A new `matchKey` changes the answer of the rows it reaches and of no other: the whole list is not
    // skipped, and below, a row is built again only when its answer moved. See `ListOptions`.
    const matchChanged = this.takeMatch(descriptor);

    // Whole-list skip. The array is replaced on every change (mutating it in
    // place is reported as RMD005), so the SAME reference plus no invalidated
    // scope — its own rows', or those of a list inside one (see `markRowsAbove`) —
    // means nothing about this list can differ from last render: not one item, not
    // the order, not the length. Handing back the identical ListNode runs no
    // callback and rebuilds no row.
    //
    // Measured 30ms → 0.06ms on 10000 items.
    //
    // `builderChanged` belongs HERE as much as on the per-row check, and forgetting it here is the
    // subtle half: this returns the cached node without calling the callback at all, so a fresh
    // closure would never run and the stale capture would survive every render.
    if (each === this.lastEach && !this.anyDirty && !builderChanged && !matchChanged && this.lastNode !== undefined) {
      return this.lastNode;
    }

    this.anyDirty = false;
    const before = this.lastEach;
    this.lastEach = each;

    /**
     * Whether identity has already been carried from last pass's array to this
     * one, done ONCE and only when something needs it.
     *
     * The trigger is a reference that missed, which is precisely the signal that
     * an array came from outside — a refetch, a deserialize. An update that kept
     * its references never misses, so it never runs this: measured at 10 000 rows,
     * 1.02 ms for an untouched array and 2.12 ms for a local edit, against 14.94 ms
     * for a refetch that replaced every object. The list only pays where the
     * alternative was destroying and rebuilding every row.
     */
    let aligned = false;

    /**
     * How many rows carried a key of their own, out of how many there were.
     *
     * Remembered for the NEXT pass, where it decides whether aligning the two
     * arrays is worth starting: a list whose every row answers "which row is
     * this" from a key would never read the result.
     *
     * **Every row, not any row.** Counting "any" made a list where only some rows
     * are keyed WORSE than one with none: the alignment was skipped for all of
     * them, so the unkeyed rows had nothing left to be recognised by. Measured on
     * three rows with a key on the first — one row survived a refetch instead of
     * three, and the marked row was lost. A list that is only partly keyed is
     * unusual and is exactly the shape a half-finished migration leaves behind,
     * which is when it must not silently get worse.
     */
    let rows = 0;
    let keyedRows = 0;
    /** The keys rows wrote for themselves this pass, for the collision check. */
    let yours: Set<unknown> | undefined;

    /**
     * The same array as last pass, every position holding a scope — an empty row keeps one: a row of it was invalidated
     * — every row of a list reading the one signal that moved, a select — or a list inside one was. Each
     * id and each scope is then where last pass left it, so they are taken by position, and the maps
     * that find them by item and by id are neither read nor rebuilt.
     */
    const byIndex = this.byIndex;
    let same = each === before && !builderChanged && byIndex !== undefined && byIndex.length === each.length;
    if (same) {
      for (let i = 0; i < each.length; i++) {
        // A position holding another item — the array replaced, sorted or reversed in place (RMD005) —
        // has to find its row by the item, so a row's state goes where its item went. Every position holds
        // a scope, an empty row's included; one with none is a pass that threw part-way.
        const scope = (byIndex as (ItemScope<T> | undefined)[])[i];
        if (scope === undefined || scope.item !== each[i]) {
          same = false;
          break;
        }
      }
    }

    const next = same ? this.ids : new Map<T, Ids>();
    const out: VNode[] = [];
    const clean: boolean[] = [];
    const rowScopes: RowScope[] = [];
    const nextScopes = same ? this.scopes : new Map<string, ItemScope<T>>();
    const nextByIndex: (ItemScope<T> | undefined)[] = same
      ? (byIndex as (ItemScope<T> | undefined)[])
      : new Array(each.length);

    for (let i = 0; i < each.length; i++) {
      const item = each[i];

      let key: string;
      let existing: ItemScope<T> | undefined;
      if (same) {
        existing = (byIndex as ItemScope<T>[])[i];
        key = existing.key as string;
      } else {
        // The key is settled BEFORE anything is built — it is what finds the
        // item's scope, and the whole point is to decide without calling the
        // mapper at all.
        //
        // Which occurrence of this exact item is this? As many as it has ids already.
        const carried = next.get(item);
        const occurrence = countOf(carried);

        // Reuse the id this occurrence had last render, or mint a new one.
        // Dropping the rest of `this.ids` is the pruning: an item that left the
        // list is simply not carried over, so the map cannot grow forever.
        let id: string | undefined = idAt(this.ids.get(item), occurrence);

        // The reference missed, so this object is new HERE — but it may be a row
        // that already exists, handed over as a fresh object by a refetch. Align
        // the two arrays once, and then the identity is on the item to be read.
        // Only the first occurrence: a second one is a second row and mints its own.
        if (id === undefined && occurrence === 0 && !this.wasKeyed) {
          if (!aligned && before !== undefined) {
            carryIdentity(before, each, host.name);
            aligned = true;
          }
          id = identityOf(item);
        }

        if (id === undefined) {
          // From the process-wide counter, not a per-list one. A per-list counter
          // was right while identity lived in the region: two lists both starting
          // at `f0` could not see each other, because neither id ever left. It
          // travels with the ITEM now, so the same object shown in a second list
          // carries `f0` into a list that has already minted `f0` for a different
          // row — one key on two rows, and the diff hands one row's node to the
          // other. A global id cannot collide with one carried in from anywhere.
          id = `f${createId()}`;
          // Written onto the item, so the array that replaces this one can carry
          // it across — see `carryIdentity`.
          stampIdentity(item, id);
        }
        if (carried === undefined) next.set(item, id);
        else if (typeof carried === "string") next.set(item, [carried, id]);
        else carried.push(id);
        key = id;

        existing = this.scopes.get(key);
      }
      const scopeKey = key;

      // Nothing this item's output depends on has changed, it is still the same
      // object, it has not moved out from under a mapper that reads the position,
      // and the callback is one that cannot have captured anything new: reuse last
      // render's vnode untouched. `clean` tells the diff it may skip the subtree
      // entirely.
      if (
        existing &&
        existing.item === item &&
        !existing.dirty &&
        !builderChanged &&
        (!matchChanged || existing.matched === this.matches(existing.ownKey))
      ) {
        // Still nothing: nothing the callback read has moved since it produced none.
        if (existing.empty) {
          nextByIndex[i] = existing;
          if (!same) this.claimScope(nextScopes, scopeKey, existing);
          continue;
        }
        rows++;
        if (existing.vnode.attributes?.key != null) keyedRows++;
        out.push(existing.vnode);
        // Clean only when nothing inside it changed either: a row whose own callback read nothing new
        // can still hold a list that did, and claiming it unopened leaves that list as it was.
        clean.push(!existing.dirtyBelow);
        existing.dirtyBelow = false;
        rowScopes.push(existing as RowScope);
        nextByIndex[i] = existing;
        if (!same) this.claimScope(nextScopes, scopeKey, existing);
        continue;
      }

      // Built with the answer its key gave last time — the key is the element's, so a row is first built
      // before it is known — and built once more in the rare pass where the key it came out with answers
      // differently: a new row whose key is `matchKey`, or a row whose key changed.
      let matched = existing !== undefined && this.matches(existing.ownKey);
      let vnode = this.buildItem(item, i, existing, render, host, matched);
      if (this.matching && vnode !== null && vnode !== undefined && typeof vnode === "object") {
        const own = (vnode as { attributes?: { key?: unknown } }).attributes?.key;
        if (this.matches(own) !== matched) {
          matched = !matched;
          vnode = this.buildItem(item, i, this.lastScope, render, host, matched);
        }
      }
      this.lastScope!.matched = matched;

      // Guards production too: skipping a null keeps the list intact instead of
      // crashing on `.attributes` below.
      if (vnode === null || vnode === undefined) {
        if (__DEV__) {
          diagnose("RMD013", `${host.name}:empty`, `The render callback produced nothing for item ${i}.`);
        }
        this.keepEmpty(same, i, scopeKey, nextByIndex, nextScopes);
        continue;
      }

      // One item is one element, because the key is written onto it below and the
      // key is what the diff matches rows on. Anything else — a string, a number,
      // an array, a nested `list()` — has no `attributes`, and the assignment used
      // to throw "Cannot set properties of undefined", which named the line rather
      // than the mistake. Guards production too: skipping keeps the list rendering.
      if (typeof vnode !== "object" || (vnode as { attributes?: unknown }).attributes === undefined) {
        if (__DEV__) {
          diagnose(
            "RMD031",
            `${host.name}:not-an-element`,
            `The render callback returned ${describe(vnode)} for item ${i}.`,
          );
        }
        this.keepEmpty(same, i, scopeKey, nextByIndex, nextScopes);
        continue;
      }

      // YOUR key wins, and this only fills in when there is none.
      //
      // That order is the whole rule. While the row is the same OBJECT it is
      // recognised without either — the scope was found by the item itself, up
      // there. A key matters exactly when the object is new (a refetch, a `for`
      // and `push` in a `@compute`), and then it is the one thing that still
      // says which row this is. Overwriting it, which is what this used to do,
      // threw away the only reliable answer and left the guessing below to
      // reconstruct it.
      //
      // With no key the minted id goes on instead, so a list that declares
      // nothing behaves exactly as it did.
      rows++;
      this.lastScope!.ownKey = vnode.attributes.key;
      if (vnode.attributes.key == null) {
        vnode.attributes.key = key;
      } else {
        keyedRows++;
        if (__DEV__) {
          // Two rows answering the same key. Free to notice — the rows are being
          // walked anyway — and worth saying loudly, because the field you chose
          // is not unique and the DOM match it drives will hand one row's node to
          // another. The row itself is not lost: its scope was found by the OBJECT
          // above, and the fallback below still has something to say. See RMD002.
          const already = (yours ??= new Set()).size;
          yours.add(vnode.attributes.key);
          if (yours.size === already) {
            diagnose(
              "RMD002",
              `${host.name}:${String(vnode.attributes.key)}`,
              `Two rows rendered by ${host.name} carry the key "${String(vnode.attributes.key)}".`,
              { owner: host.name, key: String(vnode.attributes.key) },
            );
          }
        }
      }

      out.push(vnode);
      clean.push(false);
      this.lastScope!.empty = false;
      this.lastScope!.dirtyBelow = false;
      this.lastScope!.key = scopeKey;
      rowScopes.push(this.lastScope! as RowScope);
      nextByIndex[i] = this.lastScope;
      if (!same) this.claimScope(nextScopes, scopeKey, this.lastScope!);
    }

    // Every row, or none of it counts — see the note on `keyedRows`.
    this.wasKeyed = rows > 0 && keyedRows === rows;
    this.byIndex = nextByIndex;

    if (!same) {
      this.ids = next;
      // Scopes for items that left: unsubscribe, or their signals keep a live
      // reference to a list entry that no longer exists.
      for (const [scopeKey, scope] of this.scopes) {
        if (nextScopes.get(scopeKey) === scope) continue;
        this.releaseScope(scope);
      }
      this.scopes = nextScopes;
    }

    return this.wrap(owner, out, clean, rowScopes);
  }

  /**
   * A position whose callback produced no row this pass. Its scope — the one `buildItem` just ran, kept or
   * made — is kept as this position's and this key's, marked empty, so the next pass uses it again: its
   * subscriptions bring the row back when what it read changes, and it is let go when the item leaves, as
   * any row's is. Made afresh on every pass instead, the last one's was never let go and a signal the row
   * read gathered one more subscription per pass.
   */
  private keepEmpty(
    same: boolean,
    index: number,
    scopeKey: string,
    nextByIndex: (ItemScope<T> | undefined)[],
    nextScopes: Map<string, ItemScope<T>>,
  ): void {
    const scope = this.lastScope!;
    scope.empty = true;
    // What the row rendered before it went empty is no longer anybody's: nothing reads an empty scope's
    // vnode, and holding it kept the whole subtree — nested lists, their owners — alive while the row
    // stayed empty. A new scope starts without one too.
    scope.vnode = undefined as unknown as VNode;
    scope.key = scopeKey;
    nextByIndex[index] = scope;
    if (!same) this.claimScope(nextScopes, scopeKey, scope);
  }

  /**
   * Stores this pass's scope for a key, releasing whatever it displaces.
   *
   * Two items answering the same key is user error, reported in DEV as RMD002 twenty lines above,
   * but the map only holds one scope per key — so the first item's scope was
   * overwritten here after it had already subscribed to everything its mapper
   * read. It was then in neither map: gone from this pass's, never in the
   * previous pass's, so the cleanup loop that detaches the scopes which did not
   * carry over could not reach it. A live subscription with no owner, calling
   * `host.reBuild()` for an item that does not exist for the life of the page,
   * and marking the engine dirty each time, which defeats the whole-list skip.
   */
  private claimScope(nextScopes: Map<string, ItemScope<T>>, scopeKey: string, scope: ItemScope<T>): void {
    const shadowed = nextScopes.get(scopeKey);
    if (shadowed !== undefined && shadowed !== scope) this.releaseScope(shadowed);
    nextScopes.set(scopeKey, scope);
  }

  /** Unsubscribes a scope from every signal its mapper read. */
  private releaseScope(scope: ItemScope<T>): void {
    for (const dep of scope.deps) dep[detach](scope.id);
    scope.deps.clear();
  }

  /**
   * A row's scope, which is also what it subscribes to every signal it reads: a `State` takes a
   * listener as `{ id, onChange }`, and the scope has both, made once for the life of the row.
   */
  private newScope(item: T, index: number): ItemScope<T> {
    const scope: ItemScope<T> = {
      // From `createId()`, the counter every other listener draws from: a `State` keys its listeners
      // by id, so a number of this row's own would replace whichever compute or effect held it.
      id: createId(),
      onChange: undefined as unknown as () => void,
      host: undefined as unknown as ListHost,
      building: false,
      item,
      index,
      vnode: undefined as unknown as VNode,
      deps: NO_DEPS,
      spare: undefined,
      dirty: false,
      empty: false,
      dirtyBelow: false,
      ownKey: undefined,
      matched: false,
      engine: this as ListEngine<unknown>,
      addDep(state: State<unknown>) {
        this.deps.add(state);
      },
    };
    scope.onChange = () => {
      if (scope.building) return;
      scope.dirty = true;
      this.anyDirty = true;
      this.markRowsAbove();
      scope.host.reBuild();
    };
    return scope;
  }

  /**
   * Runs the mapper for one item inside its own tracker, so every signal it
   * reads is recorded against that item and nothing else.
   *
   * Reusing the scope object when the item is unchanged keeps the listener id
   * stable, which means the signals it is already attached to need no churn.
   */
  private buildItem(
    item: T,
    index: number,
    existing: ItemScope<T> | undefined,
    render: ItemRender<T>,
    host: ListHost,
    matched: boolean,
  ): VNode | null | undefined {
    const scope = existing ?? this.newScope(item, index);
    scope.host = host;

    // This run's reads go into the spare set, and last run's stay attached until they are compared:
    // a row that reads the same signals again — `this.selected === row.id`, on every select — is
    // subscribed to each of them once, for as long as it keeps reading it. Detaching everything and
    // attaching it again made a select of 1,000 rows do 2,000 subscription writes, and build 1,000
    // closures and 1,000 listener objects, to arrive where it started.
    const previous = scope.deps;
    const reading = scope.spare ?? new Set<State<unknown>>();
    scope.deps = reading;
    // A row's first run has no set of last run's reads to keep for the next one.
    scope.spare = previous === NO_DEPS ? undefined : previous;

    const previousTracker = trackerContainer.current;
    trackerContainer.current = scope;
    scope.building = true;

    let vnode: VNode | null | undefined;
    let done = false;
    try {
      vnode = render(item, matched);
      if (__DEV__) checkRow(host, item, render, matched, vnode);
      done = true;
    } finally {
      // Restored rather than nulled: a list may be built from inside a @compute,
      // and that tracker still has reads to collect after this returns.
      trackerContainer.current = previousTracker;
      scope.building = false;
      if (done) {
        // Subscribe what is read for the first time, and release what was not read again: a branch
        // taken last time may not be taken now, and a stale dep would keep invalidating.
        for (const dep of reading) if (!previous.has(dep)) dep[attach](scope);
        for (const dep of previous) if (!reading.has(dep)) dep[detach](scope.id);
      } else {
        // A run that threw leaves the row subscribed to nothing.
        for (const dep of previous) dep[detach](scope.id);
        reading.clear();
      }
      previous.clear();
    }

    scope.item = item;
    scope.index = index;
    scope.dirty = false;
    if (vnode !== null && vnode !== undefined) scope.vnode = vnode;
    this.lastScope = scope;

    return vnode;
  }

  /** Takes this pass's `matchKey`, and says whether it differs from last pass's. */
  private takeMatch(descriptor: ListDescriptor<T>): boolean {
    const matching = descriptor.matching === true;
    const next = descriptor.matchKey;
    if (matching === this.matching && (!matching || sameKeys(this.matchKey, next))) return false;
    this.matching = matching;
    this.matchKey = next;
    this.matchSet = matching && Array.isArray(next) ? new Set(next) : undefined;
    return true;
  }

  /** Whether a row's own key is this pass's `matchKey`, or among them. A row without a key never is. */
  private matches(own: unknown): boolean {
    if (!this.matching || own === undefined || own === null) return false;
    return this.matchSet !== undefined ? this.matchSet.has(own) : own === this.matchKey;
  }

  private wrap(owner: unknown, vnodes: VNode[], clean: boolean[] = [], rows: RowScope[] = []): ListNode {
    const node: ListNode = { [IS_LIST]: true, owner, vnodes, clean, rows };
    this.lastNode = node;
    return node;
  }

  /**
   * Tells every row above this list that something inside it changed.
   *
   * A row's own scope only hears the signals ITS callback read, and a list inside the row is built
   * later, by the diff, under scopes of its own. So when one of those changes, the outer row is still
   * clean by everything it knows, and the diff claims it without opening it: categories listing
   * products priced in `this.currency`, the categories array copied once, and a change of currency
   * left every price as it was. Marking the rows above makes the outer engine run its per-row pass and
   * hand those rows to the diff as not clean — opened, not rebuilt.
   *
   * Stops at the first row already marked whose engine already knows: everything above it was marked
   * by whoever marked it. A mark alone is not enough to stop at — a pass that threw part-way through
   * its rows has cleared the engine's flag and left later rows' marks standing.
   */
  private markRowsAbove(): void {
    for (
      let row = this.parent;
      row !== undefined && !(row.dirtyBelow && row.engine.anyDirty);
      row = row.engine.parent
    ) {
      row.dirtyBelow = true;
      row.engine.anyDirty = true;
    }
  }

  /**
   * Unsubscribes every scope. Without it, a signal an item read keeps a live
   * reference to a list entry that no longer exists — `For` called this from its own
   * `@destroyed`; a `list()` region is released by `disposeRegions` in
   * DiffAndMerge, which is the only thing that can reach it.
   */
  dispose(): void {
    for (const scope of this.scopes.values()) {
      for (const dep of scope.deps) dep[detach](scope.id);
      scope.deps.clear();
    }
    this.scopes.clear();
    this.byIndex = undefined;
    // The cached result would otherwise keep the last vnode tree alive too.
    this.lastNode = undefined;
    // And the row above: through it, the outer engine and its whole tree.
    this.parent = undefined;
    this.lastEach = undefined;
    this.lastBuilder = undefined;
  }
}

/** What `list()` puts on the descriptor: the items, the one way to build one, and its `matchKey`. */
export interface ListDescriptor<T> {
  readonly each: Each<T>;
  readonly builder: ItemRender<T>;
  /** Whether `matchKey` was given at all — `undefined` is a value it may be given. */
  readonly matching?: boolean;
  readonly matchKey?: unknown;
}

/**
 * Whether two `matchKey`s say the same: the same value, or two arrays holding the same keys. An array is
 * often built in the render that hands it over, so a new one with the same keys is no change.
 */
function sameKeys(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const keys = new Set<unknown>(a);
  for (const key of b) if (!keys.has(key)) return false;
  return true;
}

/** A descriptor `list()` produced, before its items have been built. */
export interface LazyListNode<T = unknown> extends ListDescriptor<T> {
  readonly [IS_LIST]: true;
  owner: unknown;
}

/**
 * Distinguishes a `list()` descriptor from a `ListNode` whose items are built.
 *
 * By the presence of `builder` and the absence of `vnodes`, because those are
 * exactly what differs: a built list arrives with its items, a descriptor
 * arrives with the instructions to build them.
 */
export function isLazyList(node: unknown): node is LazyListNode {
  return (
    node !== null &&
    typeof node === "object" &&
    (node as { [IS_LIST]?: true })[IS_LIST] === true &&
    (node as { builder?: unknown }).builder !== undefined &&
    (node as { vnodes?: unknown }).vnodes === undefined
  );
}

/**
 * Builds a descriptor's items, reusing the engine the region already had.
 *
 * Shared by the diff and by hydration, and it has to be: hydration reads
 * `vnodes` off the node, which a descriptor does not have until this runs. The
 * engine it returns must be stored on the region entry, or the FIRST render
 * after hydration finds no state and rebuilds the whole list — the same class of
 * bug as "hook options were never refreshed after a state restore".
 */
export function buildLazyList(
  descriptor: LazyListNode,
  engine: ListEngine<unknown> | undefined,
  host: ListHost,
): { node: ListNode; engine: ListEngine<unknown> } {
  const used = engine ?? new ListEngine<unknown>();
  return {
    node: used.build(descriptor, host, descriptor.owner),
    engine: used,
  };
}
