import { Hook } from "./Hook";
import { destroyed } from "./decorators";
import { State } from "../reactivity/State";
import { computeScope, reactivityScope, trackerContainer } from "../reactivity/tracker";
import { attach, detach, OWNS_ITS_PROPS, PROPS_SOURCE } from "../helpers/constants";
import { createId } from "../helpers/createId";
import { ownerRuntime } from "../core/renderEnv";

/** What `Active` is given: the one value the rows compare their keys with. */
export interface ActiveProps {
  value: unknown;
}

/**
 * The signal one key is read through: `true` while the value is that key.
 *
 * When nothing listens to it any more it is handed to its `Active` to look at again once the current
 * work is over — a reader that took it and has not attached yet attaches before then.
 */
class KeySignal extends State<boolean> {
  constructor(
    value: boolean,
    readonly key: unknown,
    private readonly quiet: (signal: KeySignal) => void,
  ) {
    super(value);
  }

  override [detach](id: number | string): void {
    super[detach](id);
    if (!this.heard) this.quiet(this);
  }
}

/**
 * Which row is the active one, answered so that a change runs only the rows whose answer changed.
 *
 * ```tsx
 * class Table extends Component {
 *   @state rows: Row[] = [];
 *   @state selected = 0;
 *   private active = this.use(Active, () => ({ value: this.selected }));
 *
 *   row(row: Row) {
 *     return <tr key={row.id} className={this.active.is(row.id) ? "danger" : ""}>…</tr>;
 *   }
 *
 *   render() {
 *     return <tbody>{list(this.rows, this.row)}</tbody>;
 *   }
 * }
 * ```
 *
 * `this.active.is(row.id)` is `this.selected === row.id`, and differs in what a row is subscribed
 * to. A row comparing `this.selected` itself reads `selected`, so every row runs again when it moves.
 * A row calling `is` reads one signal of its own key, and a move from `a` to `b` changes two of
 * them: the row of `a` and the row of `b` run, and the rest stay as they are.
 *
 * `value` is whatever the props callback returns — a `@state` field, a `@compute`, a prop, a hook's
 * state, a field of an object (`this.selected?.id`) — and the comparison is `===`, so `is(NaN)` is
 * `false`.
 *
 * ## The hook reads the callback itself
 *
 * It listens to the signals the callback reads, and the moment one of them is written it reads the
 * callback again and moves the two keys — in the write itself, before anything else runs. So a
 * handler that writes `selected` and then asks `is` gets the new answer, and so does every
 * `@watchProp`, hook and row after it.
 *
 * Writing `selected` renders its component, as any write of a component's `@state` does. A row
 * callback written as a method keeps its rows through that render; an inline one is a new function
 * on every render, so every row is built again.
 *
 * `is` is read where something records it: a row, a `@compute`, an effect, another hook's props.
 * A child component asking `is` in its own `render()` is not run again when the answer changes, so
 * a child takes the answer as a prop (`on={this.active.is(row.id)}`), not the hook.
 *
 * A read nothing records — an event handler, a server render — compares with the value as it is
 * now, and keeps nothing.
 */
export class Active extends Hook<ActiveProps> {
  /** See `OWNS_ITS_PROPS`: `use()` hands this hook its callback and builds no props for it. */
  static readonly [OWNS_ITS_PROPS] = true;
  declare readonly [PROPS_SOURCE]: () => ActiveProps;

  private readonly keys = new Map<unknown, KeySignal>();
  /** The value the keys are set for, while `sources` is listened to. */
  private current: unknown = undefined;
  /** The signals the callback read last time — listened to from the first tracked `is` on. */
  private sources: Set<State<unknown>> | undefined = undefined;
  private readonly listener = { id: createId(), onChange: () => this.moved() };
  /** Keys nothing listened to, looked at again after the current work — see `KeySignal`. */
  private quiet: Set<KeySignal> | undefined = undefined;

  /** Whether the value is `key`, read so that only a change of this answer runs the reader again. */
  is(key: unknown): boolean {
    // NaN equals nothing, itself included.
    if (key !== key) return false;
    const tracked = trackerContainer.current !== null || reactivityScope.currentEffect !== null;
    if (!tracked || ownerRuntime(this).env === "server") return this.value() === key;

    if (this.sources === undefined) this.listen();
    let signal = this.keys.get(key);
    if (signal === undefined) {
      signal = new KeySignal(this.current === key, key, this.unheard);
      this.keys.set(key, signal);
      // A reader that never attaches — one that throws before it is done — leaves it unheard.
      this.unheard(signal);
    }
    return signal.get();
  }

  /** The value now: the one the keys are set for, or the callback read afresh. */
  private value(): unknown {
    return this.sources !== undefined ? this.current : this.read(undefined);
  }

  /**
   * Reads the callback with nothing recording the read but `into`, when given.
   *
   * Listening, it is read from inside a write's notification, where a `@compute` on the way may not
   * have heard the write yet — so every compute is read as it is now (`computeScope`).
   */
  private read(into: Set<State<unknown>> | undefined): unknown {
    const tracker = trackerContainer.current;
    const effect = reactivityScope.currentEffect;
    const fresh = computeScope.fresh;
    trackerContainer.current = into === undefined ? null : { addDep: (signal) => into.add(signal) };
    reactivityScope.currentEffect = null;
    computeScope.fresh = into !== undefined;
    try {
      return this[PROPS_SOURCE]().value;
    } finally {
      trackerContainer.current = tracker;
      reactivityScope.currentEffect = effect;
      computeScope.fresh = fresh;
    }
  }

  /** Reads the callback and listens to what it read, in place of what it read before. */
  private listen(): void {
    const sources = new Set<State<unknown>>();
    const value = this.read(sources);
    if (this.sources !== undefined) {
      for (const signal of this.sources) if (!sources.has(signal)) signal[detach](this.listener.id);
    }
    for (const signal of sources) signal[attach](this.listener);
    this.sources = sources;
    this.current = value;
  }

  /** A signal the callback read was written: read it again, and move the two keys. */
  private moved(): void {
    const before = this.current;
    this.listen();
    const next = this.current;
    if (next === before) return;
    this.keys.get(before)?.set(false);
    this.keys.get(next)?.set(true);
  }

  /** A key nothing listens to: dropped after the current work, unless a reader has attached by then. */
  private unheard(signal: KeySignal): void {
    if (this.quiet === undefined) {
      this.quiet = new Set();
      queueMicrotask(() => this.sweep());
    }
    this.quiet.add(signal);
  }

  private sweep(): void {
    const quiet = this.quiet;
    this.quiet = undefined;
    if (quiet === undefined) return;
    for (const signal of quiet) {
      if (!signal.heard && this.keys.get(signal.key) === signal) this.keys.delete(signal.key);
    }
  }

  @destroyed
  protected stop(): void {
    if (this.sources !== undefined) for (const signal of this.sources) signal[detach](this.listener.id);
    this.sources = undefined;
  }
}
