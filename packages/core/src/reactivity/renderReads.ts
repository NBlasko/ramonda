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
  if (rendering.failed === runtime) rendering.isFailedAsked = true;
  else runtime.reBuild();
}

/** Those rendered again after an error in this drain — see `whileItIsTold`. */
const triedAgain = new Set<Runtime>();

/**
 * Tells a `@catchError` of an error that came from this component, and renders the component again if it reads what
 * was written then: `this.error ? <p>failed</p> : this.table()`. Once in a drain, for it may throw again, and be
 * told of again.
 *
 * `isMarked` is for one that threw before its render and is marked as queued still. It stays so while its own
 * `@catchError` is told, or what that writes would run what threw again, without end. And not after: a component
 * that stays marked is never queued again.
 */
export function whileItIsTold<T>(runtime: ComponentRuntime, isMarked: boolean, tell: () => T): T {
  const { failed, isFailedAsked } = rendering;
  rendering.failed = runtime;
  rendering.isFailedAsked = false;
  try {
    return tell();
  } finally {
    const isAsked = rendering.isFailedAsked;
    rendering.failed = failed;
    rendering.isFailedAsked = isFailedAsked;
    if (isMarked) runtime.inBuildQueue = false;
    if (isAsked && !triedAgain.has(runtime)) {
      triedAgain.add(runtime);
      runtime.reBuild();
    }
  }
}

/** The drain is over, and the next error is a new one. */
export function forgetTriedAgain(): void {
  triedAgain.clear();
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
