import { enclosingBlock, type EnclosingBlock } from "../core/enclosingBlock";
import type { VNode, ListNode } from "../types/vdom";
import { IS_LIST, attach, detach } from "../helpers/constants";
import { isListNode } from "../vdom/guards";
import { trackerContainer } from "../reactivity/tracker";
import type { Heard, State } from "../reactivity/State";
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
/** What a list built again inside its own build throws, in every build — RMD066. */
export const LIST_BUILT_INSIDE_ITSELF =
  "[RMD066] A list was built again while it was being built: a row's callback ran the renders, which build it. Run them after the render: in a test, after the call that rendered; in an app, from a handler or `@mounted`.";

/** The array a list with no array at all is built from. */
const NO_ITEMS: readonly never[] = Object.freeze([]);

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
function checkRow<T>(host: ListHost, item: T, render: ItemRender<T>, first: VNode | null | undefined): void {
  if (!isStrictRender() || first === null || first === undefined) return;

  const previous = trackerContainer.current;
  trackerContainer.current = null;
  let second: VNode | null | undefined;
  try {
    second = render(item);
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
  /** Heard by a signal the row read when it changes — the scope itself, through `reBuild`; see `Scope`. */
  onChange: Heard;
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
  /** The pass of `build` that last took this row, by its position or through the maps. */
  taken: number;
  /**
   * The row's item was held ONCE in the last pass that finished, and `scopes` finds the row under its key.
   * Only such a row is taken by its position — see `build`. Set by `settle`, at the end of a pass that
   * finished; cleared by `releaseScope`, whenever the row is let go.
   */
  alone: boolean;
  addDep(state: State<unknown>): void;
}

export type RowScope = ItemScope<unknown>;

/**
 * A row's scope, which is also what it subscribes to every signal it reads: a `State` takes a listener as
 * `{ id, onChange }`, and the scope is both — its `onChange` is itself, heard through `reBuild`. A class, so a
 * row carries no function of its own: written as an object literal with an arrow for `onChange` and a method
 * for `addDep`, each row made two closures. Made once for the life of the row.
 */
class Scope implements ItemScope<unknown> {
  // From `createId()`, the counter every other listener draws from: a `State` keys its listeners by id, so a
  // number of this row's own would replace whichever compute or effect held it.
  readonly id = createId();
  readonly onChange: Heard = this;
  host = undefined as unknown as ListHost;
  building = false;
  vnode = undefined as unknown as VNode;
  deps: Set<State<unknown>> = NO_DEPS;
  spare: Set<State<unknown>> | undefined = undefined;
  dirty = false;
  empty = false;
  dirtyBelow = false;
  key?: string = undefined;
  taken = 0;
  alone = false;

  constructor(
    public item: unknown,
    public index: number,
    readonly engine: ListEngine<unknown>,
  ) {}

  addDep(state: State<unknown>): void {
    this.deps.add(state);
  }

  reBuild(): void {
    this.engine.rowChanged(this);
  }
}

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
 * The row whose callback is running right now, `undefined` outside every row callback. A `@compute` the
 * callback calls runs under a tracker of its own while this still names the row, so a reader that wants to
 * answer for the row alone checks that the current tracker IS this row — or is none at all, which is
 * development's strict second build of the row: see `Active`.
 */
export const buildingRow: { current: RowScope | undefined } = { current: undefined };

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
  /** Set by `buildItem` when a row's callback threw: the row it threw in. See the catch in `buildPass`. */
  private thrown: ItemScope<T> | undefined;
  /**
   * The array and the callback of a pass over a new array that threw, since the last pass that finished. Handed
   * them again with nothing moved, the list shows the rows it had: the pass would throw where it threw.
   */
  private failedEach: readonly T[] | undefined;
  private failedBuilder: ItemRender<T> | undefined;
  /** The row such a pass made for the item it threw on. It listens to what it read: that moving brings a pass. */
  private waiting: ItemScope<T> | undefined;
  /** A row the page shows is dirty after such a pass: what it read moved before the pass, or the pass ran it. */
  private stale = false;

  /** Last pass's scope at each position of `each`, `undefined` where the position produced no row. */
  private byIndex: (ItemScope<T> | undefined)[] | undefined;
  /** Whether last pass's rows carried keys of their own. See `keyed`. */
  private wasKeyed = false;
  /** How many passes `build` has made: the number a row is taken under. See `ItemScope.taken`. */
  private passes = 0;
  /**
   * Whether a pass over a new array threw part-way since the last pass finished. Its lookups had already
   * handed rows to other items, and `alone` says what the last pass that finished held, so the next pass
   * over a new array takes nothing by position: it looks every row up through the maps. Nor is the whole-list
   * skip taken: the rows may hold that pass's items now, and listen for them.
   */
  private unfinished = false;
  /** A pass of this list is running. */
  private running = false;
  /** `dispose` ran while a pass of this list was running — a row callback unmounted the list; see `build`. */
  private disposed = false;

  build(descriptor: ListDescriptor<T>, host: ListHost, owner: unknown): ListNode {
    // One pass at a time (RMD066): a pass of this list inside one of its own, from a row callback that
    // flushed the queue, would hand rows the running pass holds to items of its own.
    if (this.running) {
      if (__DEV__) diagnose("RMD066", host.name);
      throw new Error(LIST_BUILT_INSIDE_ITSELF);
    }
    this.running = true;
    try {
      return this.buildPass(descriptor, host, owner);
    } finally {
      this.running = false;
      // Disposed while the pass ran: see `dispose`.
      if (this.disposed) {
        this.disposed = false;
        this.dispose();
      }
    }
  }

  private buildPass(descriptor: ListDescriptor<T>, host: ListHost, owner: unknown): ListNode {
    // No array at all — `undefined` while data is loading, or a conditional that has gone away, `false` from
    // `cond && rows` included — is a list of no items, built as any other array: its rows are let go, and
    // `ids` holds nothing.
    const each = descriptor.each || NO_ITEMS;
    const render = descriptor.builder;
    this.parent = enclosingRow.current;

    // A callback the last pass that finished did not have may have closed over anything, so neither skip
    // below is safe for it. See `lastBuilder`.
    const builderChanged = render !== this.lastBuilder;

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
    //
    // Not after a pass over a new array threw: its rows may hold its items now, and listen for them. Handed THAT
    // array again with nothing moved, the list shows the rows it had — see the catch — and draws them again while
    // one of them is dirty.
    if (this.lastNode !== undefined && !this.anyDirty) {
      if (each === this.lastEach && !builderChanged && !this.unfinished) return this.lastNode;
      if (each === this.failedEach && render === this.failedBuilder) {
        return this.stale ? this.redraw(host, owner) : this.lastNode;
      }
    }

    this.anyDirty = false;
    this.stale = false;
    this.lastScope = undefined;
    this.thrown = undefined;
    // This pass builds that item's row again if its array holds it.
    if (this.waiting !== undefined) {
      this.releaseScope(this.waiting);
      this.waiting = undefined;
    }
    const before = this.lastEach;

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
    /** The items of `each`, made only when an identity carried onto an object names another object's row. */
    let present: Set<T> | undefined;
    /**
     * The rows this pass builds for another object than the one they show — an identity a refetch carried onto
     * it — each with that object and what its callback read. A pass that throws hands them back; see the catch.
     */
    let lent: { scope: ItemScope<T>; item: T; deps: Set<State<unknown>> }[] | undefined;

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
        // a scope, an empty row's included: `byIndex` is a finished pass's.
        const scope = (byIndex as ItemScope<T>[])[i];
        if (scope.item !== each[i]) {
          same = false;
          break;
        }
      }
    }

    /**
     * A NEW array — and still, nearly always, most of it holds what it held last pass where it held it: an
     * edit of a few rows hands over a copy of the array with every other item in its place. Such a row is
     * taken by its POSITION: last pass's scope there holds this very item under the one id the item had,
     * so it goes into this pass's maps as it is, without reading last pass's maps to find it. Only the
     * rest is looked up. Measured on js-framework-benchmark's update of every 10th of 1,000 rows: the
     * engine's pass went from about 0.8 to 0.6 ms (headless Chrome, Ryzen 5 2500U).
     *
     * A row is taken by its position only when that gives what the lookup would give: its item was held
     * once (`alone`), so its one id is this row's, and no earlier position took the row this pass — an
     * item copied to an earlier place is found there through the maps, and here it is a second occurrence.
     * An item held twice keeps going through the maps, where which occurrence it is decides which row it
     * gets. After a pass over a new array threw part-way, nothing is taken by its position (`unfinished`).
     */
    const pass = ++this.passes;
    const whole = !same && this.unfinished;
    const next = same ? this.ids : new Map<T, Ids>();
    const out: VNode[] = [];
    const clean: boolean[] = [];
    const rowScopes: RowScope[] = [];
    const nextScopes = same ? this.scopes : new Map<string, ItemScope<T>>();
    const nextByIndex: (ItemScope<T> | undefined)[] = same
      ? (byIndex as (ItemScope<T> | undefined)[])
      : new Array(each.length);

    /** A row's callback threw in this pass over the array the list had — see the per-row catch. */
    let failed = false;
    let failure: unknown;
    let i = 0;
    try {
      for (; i < each.length; i++) {
        const item = each[i];

        let key: string;
        let existing: ItemScope<T> | undefined;
        const held = same || whole ? undefined : byIndex?.[i];
        if (same) {
          existing = (byIndex as ItemScope<T>[])[i];
          key = existing.key as string;
        } else if (held !== undefined && held.alone && held.item === item && held.taken !== pass) {
          existing = held;
          key = held.key as string;
          held.taken = pass;
          next.set(item, key);
        } else {
          // The key is settled BEFORE anything is built — it is what finds the
          // item's scope, and the whole point is to decide without calling the
          // mapper at all.
          //
          // Which occurrence of this exact item is this? As many as it has ids already.
          const carried = next.get(item);
          const had = this.ids.get(item);
          const occurrence = countOf(carried);

          // Reuse the id this occurrence had last render, or mint a new one.
          let id: string | undefined = idAt(had, occurrence);
          /** The identity the item carries — `read` once it was looked at. */
          let worn: string | undefined;
          let read = false;

          // The reference missed, so this object is new HERE — but it may be a row
          // that already exists, handed over as a fresh object by a refetch. Align
          // the two arrays once, and then the identity is on the item to be read.
          // Only the first occurrence: a second one is a second row and mints its own.
          if (id === undefined && occurrence === 0 && !this.wasKeyed) {
            if (!aligned && before !== undefined) {
              // The id the list gave the row of each object of the last array: an object can carry a row's identity
              // from another list, and have a row of its own in this one. The row at its position, which says which
              // occurrence it is — unless the array was changed in place since (RMD005): then its first row.
              carryIdentity(
                before,
                each,
                (from) => {
                  const row = (byIndex as (ItemScope<T> | undefined)[])[from];
                  return row !== undefined && row.item === before[from] ? row.key : idAt(this.ids.get(before[from]), 0);
                },
                host.name,
              );
              aligned = true;
            }
            id = worn = identityOf(item);
            read = true;
            // The row that identity names was built for another object, and that object is in this array too:
            // the row is that object's, found by the object itself, and this one gets an id of its own.
            if (id !== undefined) {
              const named = this.scopes.get(id)?.item;
              if (named !== undefined && named !== item && (present ??= new Set(each)).has(named)) id = undefined;
            }
          }

          // One row per id in a pass. An id a row of this pass already holds — carried by a refetch onto two
          // objects, or onto an object shown beside the item it was taken from — would hand the one row to two
          // items, so the second gets an id of its own.
          if (id === undefined || nextScopes.has(id)) {
            // From the process-wide counter, not a per-list one. A per-list counter
            // was right while identity lived in the region: two lists both starting
            // at `f0` could not see each other, because neither id ever left. It
            // travels with the ITEM now, so the same object shown in a second list
            // carries `f0` into a list that has already minted `f0` for a different
            // row — one key on two rows, and the diff hands one row's node to the
            // other. A global id cannot collide with one carried in from anywhere.
            id = `f${createId()}`;
            // Written onto an item that carries none, so the array that replaces this one can carry it
            // across — see `carryIdentity`, which writes by the same rule. One it carries is its row in
            // another list, which a refetch there finds by it.
            if (!read) worn = identityOf(item);
            if (worn === undefined) stampIdentity(item, id);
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
        if (existing && existing.item === item && !existing.dirty && !builderChanged) {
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

        if (existing !== undefined && existing.item !== item) {
          (lent ??= []).push({ scope: existing, item: existing.item, deps: new Set(existing.deps) });
        }
        let vnode: VNode | null | undefined;
        if (same) {
          try {
            vnode = this.buildItem(item, i, existing, render, host);
          } catch (error) {
            // Over the array the list had, the row that threw shows what it showed, and runs again once what it
            // read moves: run on the next pass, it would throw again, and an owner rendering the list from its
            // `@catchError` would render for ever. The pass goes on, and throws the first error once it ends.
            (existing as ItemScope<T>).dirty = false;
            if (!failed) {
              failed = true;
              failure = error;
            }
            continue;
          }
        } else {
          vnode = this.buildItem(item, i, existing, render, host);
        }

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
    } catch (error) {
      // As `buildItem` left them: TypeScript holds both at the `undefined` the pass started with.
      const thrown = this.thrown as ItemScope<T> | undefined;
      const last = this.lastScope as ItemScope<T> | undefined;
      this.withhold(rowScopes, clean);
      if (same) this.anyDirty = true;
      // And the row whose callback finished last, which the throw may have left before its position was
      // written: a diagnostic or the key written onto its element threw after the callback.
      if (last !== undefined) last.dirty = true;
      // The row that threw shows what it showed, and runs again once what it read moves, as over the array the
      // list had: run on the next pass, it would throw again.
      if (thrown !== undefined) thrown.dirty = false;
      if (!same) {
        // A row it built for another object goes back to the object the page shows in it, and listens to what
        // that object's callback read as well as what this pass's did: either moving brings the next pass. The
        // next pass that holds that object runs it again, for what that object's callback reads alone.
        if (lent !== undefined) {
          for (const { scope, item, deps } of lent) {
            scope.item = item;
            scope.dirty = true;
            for (const dep of deps) {
              if (!scope.deps.has(dep)) {
                dep[attach](scope);
                scope.deps.add(dep);
              }
            }
          }
        }
        // The rows it made are let go, the last one too when what followed its callback threw before the pass
        // held it: the list keeps the maps it had.
        const kept = new Set(this.scopes.values());
        for (const scope of nextScopes.values()) if (!kept.has(scope)) this.releaseScope(scope);
        if (last !== undefined && !kept.has(last)) this.releaseScope(last);
        // Its lookups had handed rows to other items.
        this.unfinished = true;
        // Handed this array again, the pass would throw where it threw: the list shows the rows it had until
        // something it holds moves — the row made for the item it threw on among them — or another array comes.
        this.failedEach = each;
        this.failedBuilder = render;
        // A list that has finished no pass has no rows to show meanwhile, and its caller drops it: the row is let
        // go now.
        if (thrown !== undefined && !kept.has(thrown)) {
          if (this.lastNode !== undefined) this.waiting = thrown;
          else this.releaseScope(thrown);
        }
        // A row the page shows that is dirty is drawn on the next render — see `redraw`.
        for (const scope of kept) {
          if (scope.dirty) {
            this.stale = true;
            break;
          }
        }
      }
      // The first error of the pass: a row's callback threw before this, over the array the list had.
      throw same && failed ? failure : error;
    }
    if (failed) {
      this.withhold(rowScopes, clean);
      this.anyDirty = true;
      throw failure;
    }

    // Every row, or none of it counts — see the note on `keyedRows`.
    this.wasKeyed = rows > 0 && keyedRows === rows;
    this.byIndex = nextByIndex;

    if (!same) this.settle(next, nextScopes);
    this.lastEach = each;
    this.lastBuilder = render;
    // Every row of this pass is where the array says, over a new array or the one it had.
    this.unfinished = false;
    this.failedEach = undefined;
    this.failedBuilder = undefined;

    return this.wrap(owner, out, clean, rowScopes);
  }

  /**
   * A pass threw. What it built never reaches the page, and neither does a list inside a row it opened: each such
   * row runs again on the next pass. Handed over as unchanged, it would stay as the page shows it. Over the array
   * the list had, that pass is the next render's, which draws every row but the ones that threw.
   */
  private withhold(rowScopes: RowScope[], clean: boolean[]): void {
    for (let k = 0; k < rowScopes.length; k++) if (!clean[k]) rowScopes[k].dirty = true;
  }

  /**
   * The rows the list had, drawn again over the array of the last pass that finished, for a row of them that is
   * dirty. The pass over the array that threw stays to be tried — see the catch in `buildPass`.
   */
  private redraw(host: ListHost, owner: unknown): ListNode {
    const failedEach = this.failedEach;
    const failedBuilder = this.failedBuilder;
    // The row made for the item that pass threw on goes on listening: what it read moving brings that pass.
    const waiting = this.waiting;
    this.waiting = undefined;
    try {
      return this.buildPass(
        { each: this.lastEach as readonly T[], builder: this.lastBuilder as ItemRender<T> },
        host,
        owner,
      );
    } finally {
      this.failedEach = failedEach;
      this.failedBuilder = failedBuilder;
      this.waiting = waiting;
    }
  }

  /**
   * Makes this pass's maps the list's, after a pass over a new array: they hold every row it took, by its
   * position or through the maps, and every item. A row the old maps held and the new ones do not is
   * unsubscribed, or its signals keep a live reference to a list entry that no longer exists.
   */
  private settle(next: Map<T, Ids>, nextScopes: Map<string, ItemScope<T>>): void {
    for (const [scopeKey, scope] of this.scopes) {
      if (nextScopes.get(scopeKey) !== scope) this.releaseScope(scope);
    }
    this.ids = next;
    this.scopes = nextScopes;
    for (const scope of nextScopes.values()) scope.alone = true;
    for (const ids of next.values()) {
      // Held more than once: which occurrence it is decides its row, so none of its rows is taken by position.
      if (typeof ids !== "string") for (const id of ids) (nextScopes.get(id) as ItemScope<T>).alone = false;
    }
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
   * Stores this pass's scope for a key. No other row of the pass holds the key: a row is taken by its
   * position only when no row of the pass took it, and a row looked up whose id a row of the pass already
   * holds gets an id of its own.
   */
  private claimScope(nextScopes: Map<string, ItemScope<T>>, scopeKey: string, scope: ItemScope<T>): void {
    nextScopes.set(scopeKey, scope);
    scope.taken = this.passes;
  }

  /**
   * Unsubscribes a scope from every signal its mapper read. A row let go is taken by its position no more.
   */
  private releaseScope(scope: ItemScope<T>): void {
    for (const dep of scope.deps) dep[detach](scope.id);
    scope.deps.clear();
    scope.alone = false;
  }

  /**
   * A row's scope, which is also what it subscribes to every signal it reads: a `State` takes a
   * listener as `{ id, onChange }`, and the scope has both, made once for the life of the row.
   */
  private newScope(item: T, index: number): ItemScope<T> {
    return new Scope(item, index, this as ListEngine<unknown>) as ItemScope<T>;
  }

  /** A signal a row read changed: the row is built again on its host's next render — see `Scope.reBuild`. */
  rowChanged(scope: RowScope): void {
    if (scope.building) return;
    scope.dirty = true;
    this.anyDirty = true;
    this.markRowsAbove();
    scope.host.reBuild();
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
  ): VNode | null | undefined {
    // Set again when the callback finishes: a pass that throws marks the row it names — see `build`.
    this.lastScope = undefined;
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
    const previousRow = buildingRow.current;
    trackerContainer.current = scope;
    buildingRow.current = scope as RowScope;
    scope.building = true;

    let vnode: VNode | null | undefined;
    let done = false;
    try {
      vnode = render(item);
      if (__DEV__) checkRow(host, item, render, vnode);
      done = true;
    } finally {
      // Restored rather than nulled: a list may be built from inside a @compute,
      // and that tracker still has reads to collect after this returns.
      trackerContainer.current = previousTracker;
      buildingRow.current = previousRow;
      scope.building = false;
      if (done) {
        // Subscribe what is read for the first time, and release what was not read again: a branch
        // taken last time may not be taken now, and a stale dep would keep invalidating.
        for (const dep of reading) if (!previous.has(dep)) dep[attach](scope);
        for (const dep of previous) if (!reading.has(dep)) dep[detach](scope.id);
      } else {
        // The row that threw listens to what it read last time and this time, so a change to either brings the
        // next pass — a row made for this run too, which the list holds while it waits or lets go: see the catch
        // in `buildPass`.
        for (const dep of reading) if (!previous.has(dep)) dep[attach](scope);
        for (const dep of previous) reading.add(dep);
        this.thrown = scope;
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
    // Disposed once the pass ends, with what it holds then: rows it builds after this listen until it does.
    if (this.running) {
      this.disposed = true;
      return;
    }
    for (const scope of this.scopes.values()) {
      for (const dep of scope.deps) dep[detach](scope.id);
      scope.deps.clear();
    }
    this.scopes.clear();
    if (this.waiting !== undefined) this.releaseScope(this.waiting);
    this.waiting = undefined;
    this.thrown = undefined;
    this.failedEach = undefined;
    this.failedBuilder = undefined;
    this.byIndex = undefined;
    this.unfinished = false;
    // The cached result would otherwise keep the last vnode tree alive too.
    this.lastNode = undefined;
    // And the row above: through it, the outer engine and its whole tree.
    this.parent = undefined;
    this.lastEach = undefined;
    this.lastBuilder = undefined;
    // The last row built and every item, which would keep their subtrees alive as `lastNode` would.
    this.lastScope = undefined;
    this.ids.clear();
  }
}

/** What `list()` puts on the descriptor: the items, and the one way to build one. */
export interface ListDescriptor<T> {
  readonly each: Each<T>;
  readonly builder: ItemRender<T>;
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
