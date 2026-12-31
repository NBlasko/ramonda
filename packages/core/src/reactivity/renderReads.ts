import type { ComponentRuntime, Runtime } from "../core/runtime";
import { createId } from "../helpers/createId";
import { attach, detach, isHeardBy } from "../helpers/constants";
import type { State } from "./State";
import { rendering } from "./tracker";

/**
 * The signals of other components that a component's last render read, and what listens to them for it.
 *
 * Under an id of its own and not the component's, under which its own signals tell it: a signal is asked for that one
 * when it is read, and what is listened to here has to be found among the reads again on the next render.
 */
export class RenderReads {
  readonly id = createId();
  signals = new Set<State<unknown>>();
  constructor(readonly runtime: ComponentRuntime) {}

  reBuild(): void {
    renderForAnother(this.runtime);
  }
}

/**
 * Renders a component for a change of a signal that is not its own.
 *
 * Not for a write that a render makes, which is a mistake reported as RMD001. Through a function that writes what it
 * reads, given to two components, each render would have the other one render, without end.
 */
export function renderForAnother(runtime: Runtime): void {
  if (rendering.by !== null) return;
  if (rendering.failed === null) runtime.reBuild();
  else if (rendering.failed === runtime) rendering.isFailedAsked = true;
  else if (mayTryAgain(runtime)) runtime.reBuild();
}

/** How often an error came from each component since the queue was last empty. */
let failures: WeakMap<Runtime, number> | undefined;

export function countFailure(runtime: Runtime): void {
  failures ??= new WeakMap();
  failures.set(runtime, (failures.get(runtime) ?? 0) + 1);
}

/**
 * Whether what a `@catchError` wrote may render this component. One that reads it may show what it shows instead,
 * `this.error ? <p>failed</p> : this.table()`, or throw again and be told of again, so one that keeps throwing is
 * left as it is until something else changes. Twice, for a render and an `@updated` of one component may both throw.
 */
export function mayTryAgain(runtime: Runtime): boolean {
  return (failures?.get(runtime) ?? 0) <= 2;
}

/** Nothing is left to render, and the next error is a new one. */
export function forgetFailures(): void {
  failures = undefined;
}

/**
 * Runs a component's `render()` and has the component listen to what it read that is not its own — see `rendering`.
 *
 * On a server too: it renders again what changed while it waited for the app's data.
 */
export function readingWhatItRenders<T>(runtime: ComponentRuntime, render: () => T): T {
  const { by, reads } = rendering;
  rendering.by = runtime;
  rendering.reads = undefined;
  let isDone = false;
  try {
    const output = render();
    isDone = true;
    return output;
  } finally {
    const read = rendering.reads;
    rendering.by = by;
    rendering.reads = reads;
    if (read !== undefined || runtime.reads !== undefined) listenTo(runtime, read ?? new Set(), isDone);
  }
}

function listenTo(runtime: ComponentRuntime, read: Set<State<unknown>>, isDone: boolean): void {
  const listener = runtime.reads ?? new RenderReads(runtime);
  const before = listener.signals;
  for (const signal of read) {
    // A context is subscribed to where it is first read, which is after that read.
    if (signal[isHeardBy](runtime.id)) read.delete(signal);
    else if (!before.has(signal)) signal[attach]({ id: listener.id, onChange: listener });
  }
  for (const signal of before) {
    if (read.has(signal)) continue;
    // One that threw did not get to all it reads: what the last one read may still be what has to change.
    if (isDone) signal[detach](listener.id);
    else read.add(signal);
  }
  listener.signals = read;
  runtime.reads = read.size === 0 ? undefined : listener;
}

/** Lets go of everything a component that is gone listened to. */
export function stopListening(runtime: ComponentRuntime): void {
  const listener = runtime.reads;
  if (listener === undefined) return;
  for (const signal of listener.signals) signal[detach](listener.id);
  runtime.reads = undefined;
}
