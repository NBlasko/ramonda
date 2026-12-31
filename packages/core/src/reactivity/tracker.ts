import type { Effect } from "../reactivity/effect";
import type { ComponentRuntime } from "../core/runtime";
import { isHeardBy } from "../helpers/constants";
import type { State } from "./State";

export const reactivityScope: {
  currentEffect: Effect | null;
} = {
  currentEffect: null,
};

/**
 * The component whose `render()` runs now, and the signals it read that are not its own.
 *
 * Its own tell it already: `@state` and the props of its hooks are made with it as their listener. What is left is
 * read through a function it was given, `this.props.row(item)`, whose `this` is another component. A method is the
 * same function on every render, so a change there reaches this component only if it listens to what it read.
 */
export const rendering: {
  by: ComponentRuntime | null;
  /** The one an error came from, while a `@catchError` is told of it, and whether what that wrote is read by it. */
  failed: ComponentRuntime | null;
  isFailedAsked: boolean;
  reads: Set<State<unknown>> | undefined;
} = {
  by: null,
  failed: null,
  isFailedAsked: false,
  reads: undefined,
};

export const trackerContainer: {
  current: { addDep: (s: State<unknown>) => void } | null;
} = {
  current: null,
};

/**
 * Records one signal against whatever is reading right now.
 *
 * There are THREE scopes and a reader can be in any — an effect
 * (`currentEffect`), a tracker (`trackerContainer`: another `@compute`, a list
 * item, a hook's props cache) or a render (`rendering`) — so "who depends on this" is
 * this function, and nowhere else.
 *
 * It exists as a function because it has a second caller. `State.get` is the
 * obvious one, but a `@compute` on a cache HIT touches no signal at all: it hands
 * back a value and forwards its own deps to the reader instead. That forwarding
 * fed only the tracker, so an effect reading a fresh compute subscribed to
 * nothing and never re-ran — the ordering that produces it is the ordinary one,
 * since render fills the cache and effects flush after the commit. Both callers
 * now go through here, so the two scopes cannot be served unevenly again.
 */
export function trackDependency(signal: State<unknown>): void {
  // Not recorded if the effect WROTE this signal during this run: an effect that
  // depended on what it just set would re-trigger itself forever.
  const currentEffect = reactivityScope.currentEffect;
  if (currentEffect && !currentEffect.mutated.has(signal)) {
    currentEffect.deps.add(signal);
  }

  const tracker = trackerContainer.current;
  if (tracker !== null) {
    // It hands on what it read, to this function, once it is done — or listens itself, as a list row does.
    tracker.addDep(signal);
    return;
  }

  const reader = rendering.by;
  if (reader !== null && !signal[isHeardBy](reader.id)) (rendering.reads ??= new Set()).add(signal);
}
