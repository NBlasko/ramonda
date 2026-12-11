import { Hook } from "./Hook";
import { hear, type Heard, type State } from "../reactivity/State";
import { trackerContainer } from "../reactivity/tracker";
import { attach, detach, PROPS_SOURCE, PROPS_WALK } from "../helpers/constants";
import { createId } from "../helpers/createId";
import { ownerRuntime } from "../core/renderEnv";
import { queueAfterCommit } from "../core/commit";
import { GLOBAL_RUNTIME, HOOK_RUNTIME, addTo, type ComponentRuntime } from "../core/runtime";
import { diagnose } from "../debug/diagnostics";
import { className } from "../helpers/utils";
import { buildingRow } from "../helpers/listEngine";

/** What `Active` is given: the one value rows ask about. Its type is the type of every key a row asks with. */
export interface ActiveProps<T = unknown> {
  value: T;
}

/**
 * Whether the owner waits in `@deferHydration`: it takes no update, and renders nothing, until the deferral ends,
 * so no walk would read a write made meanwhile. Rows compare where they read while it waits. It waits from its
 * construction, so no row has registered a key by then, and the first row that asks after the resume reads the
 * value afresh.
 */
function waits(owner: ComponentRuntime): boolean {
  return owner.hydrationPending === true;
}

/**
 * The rows that asked about one key — listeners only, with no value of their own. A row subscribes to it
 * as to any signal it reads, and `notify` marks those rows to be built again.
 *
 * Kept while a row listens; one nothing listens to is dropped once the commit is over.
 */
class KeyRows {
  private readonly listeners = new Map<number | string, Heard>();

  constructor(
    readonly key: unknown,
    private readonly quiet: (rows: KeyRows) => void,
  ) {}

  get heard(): boolean {
    return this.listeners.size > 0;
  }

  [attach](listener: { id: number | string; onChange: Heard }): void {
    this.listeners.set(listener.id, listener.onChange);
  }

  [detach](id: number | string): void {
    this.listeners.delete(id);
    if (this.listeners.size === 0) this.quiet(this);
  }

  notify(): void {
    for (const onChange of Array.from(this.listeners.values())) hear(onChange);
  }
}

/**
 * Which row is the active one, so that a change builds again only the rows whose answer changed — Solid's
 * `createSelector`.
 *
 * ```tsx
 * class Table extends Component {
 *   @state rows: Row[] = [];
 *   @state selectedId = 0;
 *   private selection = this.use(Active, () => ({ value: this.selectedId }));
 *
 *   renderRow(item: Row) {
 *     return <tr key={item.id} className={this.selection.is(item.id) ? "danger" : ""}>…</tr>;
 *   }
 *
 *   render() {
 *     return <tbody>{list(this.rows, this.renderRow)}</tbody>;
 *   }
 * }
 * ```
 *
 * `is(key)` answers `value === key`. The key is whatever the row asks with — `item.id`, the item itself,
 * a key made of several fields — and its type is the value's: `Active<T>` takes `T` from the callback, so a
 * key that could never equal the value is a compile error, as `===` between them is. When the key can hold what
 * the value's type cannot, name a type that holds both: `this.use(Active<string>, () => ({ value: this.mode }))`
 * for a tab's `string` id against a `"list" | "grid"` mode, `Active<number | undefined>` for an optional id
 * against a `number`.
 *
 * ## In a list row
 *
 * A row asking `is(5)` while it is built listens to key 5 alone, not to the value. When the value moves
 * from 3 to 5, the rows that asked about 3 and about 5 are built again, and no other.
 *
 * The value is read once in its owner's update — after the owner's `@watchProp`s, before the render — and
 * at the end of the owner's hydration; the two keys' rows are marked there, as a component is handed new
 * props, and they are built in the render that follows.
 *
 * So a write of the value renders the owner, whether or not its `render()` reads it: hold the hook in the
 * component whose `list()` builds the rows, which renders on that write anyway.
 *
 * The callback reads state, as every hook's props callback does: a write to a plain field reaches no row,
 * since nothing marks the owner. `@ramonda/check` reports it (`cached-read-of-a-plain-field`).
 *
 * ## Anywhere else
 *
 * In `render()`, a handler, an effect, a `@compute`, another hook's props, a server render — and in a row while
 * the owner waits in `@deferHydration`, while the value throws when the owner's update reads it, or once the
 * owner is gone: `is(key)` is exactly `value === key`, read where the caller reads it — the caller follows the
 * value as it follows `this.selectedId === key`. A row that compared while the owner waited, or while the value
 * threw, is built again on the first move after, as with `===`; from then on it listens to its key.
 *
 * Used as it is: a class that extends it throws, in every build (RMD065).
 */
export class Active<T = unknown> extends Hook<ActiveProps<T>> {
  /** See `PROPS_SOURCE`: `use()` hands this hook its callback and builds no props for it. */
  declare readonly [PROPS_SOURCE]: () => ActiveProps<T>;

  private readonly keys = new Map<unknown, KeyRows>();
  /** The value the rows were last answered for. */
  private current: unknown = undefined;
  /**
   * The signals the callback read last time — with, after a read that threw, what it read before the throw —
   * listened to from the first row that asks.
   */
  private sources: Set<State<unknown>> | undefined = undefined;
  /** Set when the owner is torn down: nothing it listened to reaches it again. */
  private gone = false;
  /**
   * Set while the value cannot be read in the owner's update — it threw there. Rows then read it where they
   * are built, as `===` does: a render that builds no row reads nothing, and a row that is built throws in
   * itself. Cleared by the owner's first walk whose read succeeds.
   */
  private unreadable = false;
  /** Set when a source of the value is written, cleared by the owner's next walk. */
  private wrote = false;
  private readonly listener = { id: createId(), onChange: () => this.written() };
  /** Keys nothing listened to, looked at again once the commit is over. */
  private quiet: Set<KeyRows> | undefined = undefined;
  /** What devtools shows as this hook's props: the value as this hook last read it. */
  private readonly shownProps: { value: unknown } = { value: undefined };

  constructor(...args: ConstructorParameters<typeof Hook<ActiveProps<T>>>) {
    super(...args);
    // Used as it is (RMD065): it reads its value itself and builds no props, so `this.props` in a subclass would
    // hold its first value and nothing after.
    if (new.target !== Active) {
      if (__DEV__) diagnose("RMD065", className(new.target));
      throw new Error(
        `[RMD065] ${className(new.target)} extends Active. Active is used as it is: \`private selection = this.use(Active, () => ({ value: … }))\`, then \`this.selection.is(key)\` in a row; what a subclass would add belongs in the owner, as a @compute or a method.`,
      );
    }
    // Torn down with its owner's reactive state, as a hook's props cache is.
    addTo(this[GLOBAL_RUNTIME], "clearReactives", this.stop);
    this[HOOK_RUNTIME].rawProps = this.shownProps;
  }

  /** Whether the value is `key`. */
  is(key: T): boolean {
    const row = buildingRow.current;
    const tracker = trackerContainer.current;
    const owner = ownerRuntime(this);
    if (
      row === undefined ||
      (tracker !== row && tracker !== null) ||
      this.gone ||
      this.unreadable ||
      owner.env === "server" ||
      waits(owner)
    ) {
      // Not a list row being built, its owner is gone, the value threw in the owner's update, or its owner waits
      // in `@deferHydration`: exactly `value === key`, read where the caller reads it.
      const value = this[PROPS_SOURCE]().value;
      this.shownProps.value = value;
      return value === key;
    }
    // The row built a second time with nothing recording it — development's strict check of a row: the same
    // answer as the first build, and nothing to register.
    if (tracker === null) return this.current === key;
    if (this.sources === undefined) this.listen();
    let rows = this.keys.get(key);
    if (rows === undefined) {
      rows = new KeyRows(key, this.unheard);
      this.keys.set(key, rows);
      // A row that never attaches — one that throws before it is done — leaves it unheard.
      this.unheard(rows);
    }
    row.addDep(rows as unknown as State<unknown>);
    // Answered for the value the owner's update last read. A row built before that update — a list in another
    // component — is marked again there if the value has moved, and built again in the same drain.
    return this.current === key;
  }

  /**
   * In the owner's update, before its render, and at the end of its hydration: read the value, and mark the
   * rows whose answer moved.
   */
  [PROPS_WALK](): void {
    if (this.gone || this.sources === undefined) return;
    const before = this.current;
    const wrote = this.wrote;
    this.wrote = false;
    try {
      this.listen();
    } catch {
      // Read where the rows read it until it can be read here again — see `unreadable`. Every row that asked is
      // built again when a source was written, as a row comparing with `===` is, and only then.
      this.unreadable = true;
      if (wrote) this.notifyAll();
      return;
    }
    if (this.unreadable) {
      // Readable again, after a source was written: every row still listening to its key is built again and
      // answers for the value as it is now, as a row comparing with `===` is on that write.
      this.unreadable = false;
      if (wrote) this.notifyAll();
      return;
    }
    const next = this.current;
    // NaN stays NaN: no answer moved, since `is` answers `===`.
    if (next === before || (next !== next && before !== before)) return;
    this.keys.get(before)?.notify();
    this.keys.get(next)?.notify();
  }

  /** Reads the callback with nothing but this hook recording the read, and listens to what it read. */
  private listen(): void {
    const sources = new Set<State<unknown>>();
    const tracker = trackerContainer.current;
    trackerContainer.current = { addDep: (signal) => sources.add(signal) };
    let value: unknown;
    try {
      value = this[PROPS_SOURCE]().value;
    } catch (error) {
      // In the owner's update, what it read before it threw is listened to as well, beside what it read last
      // time, so a write there reaches the owner's update as it would reach a row comparing with `===`. A first
      // ask that throws throws in its row, and listens to nothing.
      const listened = this.sources;
      if (listened !== undefined) {
        for (const signal of sources) {
          signal[attach](this.listener);
          listened.add(signal);
        }
      }
      throw error;
    } finally {
      trackerContainer.current = tracker;
    }
    if (this.sources !== undefined) {
      for (const signal of this.sources) if (!sources.has(signal)) signal[detach](this.listener.id);
    }
    for (const signal of sources) signal[attach](this.listener);
    this.sources = sources;
    this.current = value;
    this.shownProps.value = value;
  }

  private notifyAll(): void {
    for (const rows of Array.from(this.keys.values())) rows.notify();
  }

  /** A source was written: the owner's update reads the value again — see `PROPS_WALK`. */
  private written(): void {
    this.wrote = true;
    ownerRuntime(this).reBuild();
  }

  /** Keys nothing listens to: dropped once the commit is over, unless a row has attached by then. */
  private unheard(rows: KeyRows): void {
    if (this.quiet === undefined) {
      this.quiet = new Set();
      queueAfterCommit(this.sweep);
    }
    this.quiet.add(rows);
  }

  private sweep(): void {
    const quiet = this.quiet;
    this.quiet = undefined;
    if (quiet === undefined) return;
    for (const rows of quiet) {
      if (!rows.heard && this.keys.get(rows.key) === rows) this.keys.delete(rows.key);
    }
  }

  private stop(): void {
    this.gone = true;
    if (this.sources !== undefined) for (const signal of this.sources) signal[detach](this.listener.id);
    this.sources = undefined;
    // Rows of another component that asked this hook would wait on keys nothing moves any more: they are built
    // again, and from then on compare where they read.
    this.notifyAll();
  }
}
