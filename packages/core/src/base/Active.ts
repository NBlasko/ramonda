import { Hook } from "./Hook";
import type { State } from "../reactivity/State";
import { trackerContainer } from "../reactivity/tracker";
import { attach, detach, PROPS_SOURCE, PROPS_WALK } from "../helpers/constants";
import { createId } from "../helpers/createId";
import { ownerRuntime } from "../core/renderEnv";
import { queueAfterCommit } from "../core/commit";
import { GLOBAL_RUNTIME, HOOK_RUNTIME, addTo } from "../core/runtime";
import { buildingRow } from "../helpers/listEngine";

/** What `Active` is given: the one value rows ask about. */
export interface ActiveProps {
  value: unknown;
}

/**
 * The rows that asked about one key — listeners only, with no value of their own. A row subscribes to it
 * as to any signal it reads, and `notify` marks those rows to be built again.
 *
 * Kept while a row listens; one nothing listens to is dropped once the commit is over.
 */
class KeyRows {
  private readonly listeners = new Map<number | string, () => void>();

  constructor(
    readonly key: unknown,
    private readonly quiet: (rows: KeyRows) => void,
  ) {}

  get heard(): boolean {
    return this.listeners.size > 0;
  }

  [attach](listener: { id: number | string; onChange: () => void }): void {
    this.listeners.set(listener.id, listener.onChange);
  }

  [detach](id: number | string): void {
    this.listeners.delete(id);
    if (this.listeners.size === 0) this.quiet(this);
  }

  notify(): void {
    for (const onChange of Array.from(this.listeners.values())) onChange();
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
 *     return <tr className={this.selection.is(item.id) ? "danger" : ""}>…</tr>;
 *   }
 *
 *   render() {
 *     return <tbody>{list(this.rows, this.renderRow)}</tbody>;
 *   }
 * }
 * ```
 *
 * `is(key)` answers `value === key`. The key is whatever the row asks with — `item.id`, the item itself,
 * a key made of several fields.
 *
 * ## In a list row
 *
 * A row asking `is(5)` while it is built listens to key 5 alone, not to the value. When the value moves
 * from 3 to 5, the rows that asked about 3 and about 5 are built again, and no other.
 *
 * Nothing is written for it. The value is read once in its owner's update — after the owner's
 * `@watchProp`s, before the render — and the two keys' rows are marked there, as a component is handed
 * new props; they are built in the render that follows.
 *
 * So a write of the value renders the owner, whether or not its `render()` reads it: hold the hook in the
 * component whose `list()` builds the rows, which renders on that write anyway.
 *
 * The callback reads state, as every hook's props callback does: a write to a plain field reaches no row,
 * since nothing marks the owner. `@ramonda/check` reports it (`cached-read-of-a-plain-field`).
 *
 * ## Anywhere else
 *
 * In `render()`, a handler, an effect, a `@compute`, another hook's props, a server render: `is(key)` is
 * exactly `value === key`, read where the caller reads it — the caller follows the value as it would
 * following `this.selectedId === key`.
 */
export class Active extends Hook<ActiveProps> {
  /** See `PROPS_SOURCE`: `use()` hands this hook its callback and builds no props for it. */
  declare readonly [PROPS_SOURCE]: () => ActiveProps;

  private readonly keys = new Map<unknown, KeyRows>();
  /** The value the rows were last answered for. */
  private current: unknown = undefined;
  /** The signals the callback read last time, listened to from the first row that asks. */
  private sources: Set<State<unknown>> | undefined = undefined;
  /** Set when the owner is torn down: nothing it listened to reaches it again. */
  private gone = false;
  private readonly listener = { id: createId(), onChange: () => this.written() };
  /** Keys nothing listened to, looked at again once the commit is over. */
  private quiet: Set<KeyRows> | undefined = undefined;

  constructor(...args: ConstructorParameters<typeof Hook<ActiveProps>>) {
    super(...args);
    // Torn down with its owner's reactive state, as a hook's props cache is.
    addTo(this[GLOBAL_RUNTIME], "clearReactives", this.stop);
    // What devtools shows as this hook's props: the value as it is now, read with nothing recording the read —
    // a row may never have asked, and outside a row nothing keeps a value of its own.
    this[HOOK_RUNTIME].rawProps = Object.defineProperty({}, "value", { get: this.shown, enumerable: true });
  }

  /** Whether the value is `key`. */
  is(key: unknown): boolean {
    const row = buildingRow.current;
    const tracker = trackerContainer.current;
    if (
      row === undefined ||
      (tracker !== row && tracker !== null) ||
      this.gone ||
      ownerRuntime(this).env === "server"
    ) {
      // Not a list row being built, or its owner is gone: exactly `value === key`, read where the caller reads it.
      return this[PROPS_SOURCE]().value === key;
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

  /** In the owner's update, before its render: read the value, and mark the rows whose answer moved. */
  [PROPS_WALK](): void {
    if (this.gone || this.sources === undefined) return;
    const before = this.current;
    this.listen();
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
    } finally {
      trackerContainer.current = tracker;
    }
    if (this.sources !== undefined) {
      for (const signal of this.sources) if (!sources.has(signal)) signal[detach](this.listener.id);
    }
    for (const signal of sources) signal[attach](this.listener);
    this.sources = sources;
    this.current = value;
  }

  /** A source was written: the owner's update reads the value again — see `PROPS_WALK`. */
  private written(): void {
    const owner = ownerRuntime(this);
    // An owner waiting in `@deferHydration` takes no update until it resumes, and rows of a component already
    // hydrated would keep the old answer that long: the value is read now. The owner has no rows of its own yet.
    if (owner.hydrationPending) this[PROPS_WALK]();
    else owner.reBuild();
  }

  /** The value as it is now, for devtools: read with nothing recording the read. */
  private shown(): unknown {
    const tracker = trackerContainer.current;
    trackerContainer.current = null;
    try {
      return this[PROPS_SOURCE]().value;
    } finally {
      trackerContainer.current = tracker;
    }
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
    for (const rows of Array.from(this.keys.values())) rows.notify();
  }
}
