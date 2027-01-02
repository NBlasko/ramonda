import type { ComponentRuntime } from "../core/runtime";
import type { BaseComponent, RamondaNode } from "../types/vdom";
import { createId } from "../helpers/createId";
import { attach, detach, isHeardBy } from "../helpers/constants";
import type { State } from "./State";
import { rendering, trackerContainer } from "./tracker";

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
 * Not for a write made in a render, a row of a list, a hook's props or anything else that only reads, which is a
 * mistake, reported as RMD001 in a render. Through a function that writes what it reads, given to two components,
 * each would have the other one render, without end.
 *
 * And not after an error came from it that a `@catchError` was told of, until it renders for a reason of its own: new
 * props, or its own state. The handler writes what went wrong, and one that reads that would throw again, be told of
 * again, and so on without end.
 */
export function renderForAnother(runtime: ComponentRuntime): void {
  if (rendering.by !== null || trackerContainer.current !== null || runtime.isErrorTold) return;
  runtime.reBuild();
}

/**
 * Runs a component's `render()` and has the component listen to what it read that is not its own — see `rendering`.
 *
 * On a server too: it renders again what changed while it waited for the app's data.
 */
export function readingWhatItRenders(runtime: ComponentRuntime, component: Required<BaseComponent>): RamondaNode {
  const { by, reads } = rendering;
  runtime.isErrorTold = false;
  rendering.by = runtime;
  rendering.reads = undefined;
  let isDone = false;
  try {
    const output = component.render();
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
