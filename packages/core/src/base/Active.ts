import { Hook } from "./Hook";
import { State } from "../reactivity/State";
import { reactivityScope, trackerContainer } from "../reactivity/tracker";
import type { Effect } from "../reactivity/effect";
import { attach, detach, PROPS_CHECK, PROPS_SOURCE, PROPS_WALK } from "../helpers/constants";
import { createId } from "../helpers/createId";
import { ownerRuntime } from "../core/renderEnv";
import { queueAfterCommit } from "../core/commit";
import { GLOBAL_RUNTIME, HOOK_RUNTIME, addTo } from "../core/runtime";
import { computePhase } from "../debug/renderPhase";
import { diagnose } from "../debug/diagnostics";
import { isStrictRender } from "../debug/renderStability";
import { displayName } from "../helpers/utils";

/**
 * While an `Active` moves its keys for a move one effect's write caused: that effect. An `Active` over
 * this one, written by the move, takes it as its writer — see `written`.
 */
let settlingFor: Effect | undefined;

/** What `Active` is given: the one value the rows compare their keys with. */
export interface ActiveProps {
  value: unknown;
}

/**
 * The signal one key is read through: `true` while the value is that key.
 *
 * When nothing listens to it any more it is looked at again once the commit is over — a reader
 * that took it and has not attached yet has attached by then.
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
 * ## When the answer moves
 *
 * A write to anything the callback read marks the value stale and asks for the owner's update, as a
 * write of the owner's own `@state` does. The callback is read again at the start of that update —
 * where another hook's props are rebuilt, before the owner's rows — once more after the owner's
 * `@watchProp`s, for a write one of them made, and once the commit is over, for a write made after
 * the renders (`@mounted`, an effect) or one whose update was not taken; the two keys move at the
 * first of these.
 * Nothing is read inside the write itself, so a handler that writes several fields one after another
 * is never asked for a value halfway through, and every `@compute` and `@memoized` on the way has
 * heard the write by the time it is read.
 *
 * Every `is` sees the value as its sources say now. One that something records, asked while it is stale,
 * reads the callback and moves the keys first; one that nothing records — an event handler, a server
 * render — reads the callback and compares, and keeps nothing. A `@compute` that has already asked
 * answers from its cache until the keys move, at the owner's update — the same moment a hook's props
 * take a write. A callback that reads something no signal backs is reported in development (RMD027),
 * as a hook's props callback is: nothing tells the hook such a value moved.
 *
 * Writing `selected` renders its component, as any write of a component's `@state` does. A row
 * callback written as a method keeps its rows through that render; an inline one is a new function
 * on every render, so every row is built again.
 *
 * `is` is read where something records it: a row, a `@compute`, an effect, another hook's props.
 * A child component asking `is` in its own `render()` is not run again when the answer changes, so
 * a child takes the answer as a prop (`on={this.active.is(row.id)}`), not the hook.
 */
export class Active extends Hook<ActiveProps> {
  /** See `PROPS_SOURCE`: `use()` hands this hook its callback and builds no props for it. */
  declare readonly [PROPS_SOURCE]: () => ActiveProps;

  private readonly keys = new Map<unknown, KeySignal>();
  /** The value the keys are set for. */
  private current: unknown = undefined;
  /** The signals the callback read last time, listened to from the first recorded `is` on. */
  private sources: Set<State<unknown>> | undefined = undefined;
  /** Whether one of `sources` was written since the callback was last read. */
  private stale = false;
  /** Set when the owner is torn down: from then on `is` only compares. */
  private gone = false;
  private readonly listener = { id: createId(), onChange: () => this.written() };
  /** Keys nothing listened to, looked at again once the commit is over — see `KeySignal`. */
  private quiet: Set<KeySignal> | undefined = undefined;
  /** The effects that wrote a source since the value was last read — see `written`. */
  private writers: Set<Effect> | undefined = undefined;
  /** Whether something other than an effect wrote a source since the value was last read. */
  private othersWrote = false;

  /** Whether the value is `key`, read so that only a change of this answer runs the reader again. */
  is(key: unknown): boolean {
    // NaN equals nothing, itself included.
    if (key !== key) return false;
    const recorded = trackerContainer.current !== null || reactivityScope.currentEffect !== null;
    if (!recorded || this.gone || ownerRuntime(this).env === "server") return this.read(undefined) === key;

    if (this.sources === undefined) this.listen();
    else if (this.stale) this.settle();
    let signal = this.keys.get(key);
    if (signal === undefined) {
      signal = new KeySignal(this.current === key, key, this.unheard);
      this.keys.set(key, signal);
      // A reader that never attaches — one that throws before it is done — leaves it unheard.
      this.unheard(signal);
    }
    // An effect that has already written what the value is made of, in this run, does not depend on
    // the answer that write gives — as it does not depend on a signal it wrote itself.
    const effect = reactivityScope.currentEffect;
    if (effect !== null && effect.mutated.size > 0) {
      for (const source of this.sources ?? []) {
        if (effect.mutated.has(source)) {
          effect.mutated.add(signal);
          break;
        }
      }
    }
    return signal.get();
  }

  /**
   * On the owner's update: bring the keys up to date before the owner's rows run. Called on the walk
   * where another hook's props are rebuilt, and after the owner's `@watchProp`s until none is stale.
   * Returns whether it moved anything, which may have made an `Active` over this one stale.
   */
  [PROPS_WALK](): boolean {
    if (this.gone || this.sources === undefined || !this.stale) return false;
    this.settle();
    return true;
  }

  /**
   * RMD027, as for any hook's props, once every `Active` of the owner has settled: nothing the callback
   * reads moved, so a different answer now means it reads something no signal backs, and the keys hold
   * a value the app has moved past. Compared as `is` compares — an equal object is a different key.
   */
  [PROPS_CHECK](): void {
    // The whole body inside `if (__DEV__)`, not an early return: esbuild keeps what follows a return as
    // reachable, and `diagnose` with every diagnostic's text would ship in production — see `buildProps`.
    if (__DEV__) {
      if (this.gone || this.sources === undefined || !isStrictRender()) return;
      const fresh = this.read(undefined);
      if (fresh === this.current || (fresh !== fresh && this.current !== this.current)) return;
      const owner = `${displayName(this[GLOBAL_RUNTIME].owner)} → Active`;
      diagnose(
        "RMD027",
        `${owner}:value`,
        `\`${owner}\` has a props callback whose \`value\` came out different when nothing it reads had changed.\n` +
          "The keys are set for the value the callback gave when one of the signals it reads last moved, so the rows are showing a value the app has already moved past. Something feeding `value` is not reactive, so nothing told the hook it changed.",
        { cached: this.current, fresh },
      );
    }
  }

  /** Reads the callback with nothing recording the read but `into`, when given. */
  private read(into: Set<State<unknown>> | undefined): unknown {
    const tracker = trackerContainer.current;
    const effect = reactivityScope.currentEffect;
    trackerContainer.current = into === undefined ? null : { addDep: (signal) => into.add(signal) };
    reactivityScope.currentEffect = null;
    try {
      return this[PROPS_SOURCE]().value;
    } finally {
      trackerContainer.current = tracker;
      reactivityScope.currentEffect = effect;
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
    this.stale = false;
    // What devtools shows as this hook's props.
    this[HOOK_RUNTIME].rawProps = { value };
  }

  /**
   * A source was written: the value is stale until the owner's update, or the next `is`, reads it.
   *
   * Once the commit is over the value is brought up to date whatever happened to the update — the
   * scheduler drops one asked for while the owner is still being hydrated — so a write always reaches
   * the rows, and the next write finds the value settled and asks again.
   */
  private written(): void {
    // Who made the write: an effect, an effect an `Active` below this one heard, or anything else.
    const by = reactivityScope.currentEffect ?? null;
    const inherited = settlingFor;
    if (by !== null) (this.writers ??= new Set()).add(by);
    else if (inherited !== undefined) (this.writers ??= new Set()).add(inherited);
    else this.othersWrote = true;
    if (this.stale || this.gone) return;
    this.stale = true;
    queueAfterCommit(this.late);
    ownerRuntime(this).reBuild();
  }

  /** Once the commit is over: a value still stale is read now. */
  private late(): void {
    if (this.stale && !this.gone && this.sources !== undefined) this.settle();
  }

  /** Reads the callback again and moves the two keys whose answer changed. */
  private settle(): void {
    // The one effect this move answers, when one effect's write is the whole of it.
    const writers = this.writers;
    const sole = !this.othersWrote && writers?.size === 1 ? writers.values().next().value : undefined;
    this.writers = undefined;
    this.othersWrote = false;

    const before = this.current;
    this.listen();
    const next = this.current;
    if (next === before) return;
    // Moving a key is the framework deriving an answer, not the reader writing state: an effect or a
    // `@compute` that asked a stale `is` did not write these, and goes on following them.
    const effect = reactivityScope.currentEffect;
    const computing = __DEV__ ? computePhase.label : undefined;
    const outer = settlingFor;
    // An effect does not run again for what its own write moved, as it does not for a signal it wrote
    // — here, and in any `Active` over this one that the move reaches.
    const waiting = sole?.shouldRebuild;
    reactivityScope.currentEffect = null;
    settlingFor = sole;
    if (__DEV__) computePhase.label = undefined;
    try {
      this.keys.get(before)?.set(false);
      this.keys.get(next)?.set(true);
    } finally {
      reactivityScope.currentEffect = effect;
      settlingFor = outer;
      if (__DEV__) computePhase.label = computing;
      if (sole !== undefined && waiting === false) sole.shouldRebuild = sole.alwaysRebuild;
    }
  }

  /** A key nothing listens to: dropped once the commit is over, unless a reader has attached by then. */
  private unheard(signal: KeySignal): void {
    if (this.quiet === undefined) {
      this.quiet = new Set();
      queueAfterCommit(this.sweep);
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

  constructor(...args: ConstructorParameters<typeof Hook<ActiveProps>>) {
    super(...args);
    // Torn down with its owner's reactive state, as a hook's props cache is. Registered here rather than
    // with `@destroyed`, so a bundle that never uses `Active` leaves the class out.
    addTo(this[GLOBAL_RUNTIME], "clearReactives", this.stop);
  }

  private stop(): void {
    this.gone = true;
    if (this.sources !== undefined) for (const signal of this.sources) signal[detach](this.listener.id);
    this.sources = undefined;
  }
}
