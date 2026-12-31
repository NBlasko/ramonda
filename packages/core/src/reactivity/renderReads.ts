import type { ComponentRuntime } from "../core/runtime";
import { attach, detach, isHeardBy } from "../helpers/constants";
import type { State } from "./State";
import { rendering } from "./tracker";

/**
 * Runs a component's `render()` and has the component listen to what it read that is not its own — see `rendering`.
 *
 * A server render is done once, and nothing read in it is listened to.
 */
export function readingWhatItRenders<T>(runtime: ComponentRuntime, render: () => T): T {
  const { by, reads } = rendering;
  rendering.by = runtime.env === "server" ? null : runtime;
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
    if (read !== undefined || runtime.reads !== undefined) listenTo(runtime, read, isDone);
  }
}

function listenTo(runtime: ComponentRuntime, read: Set<State<unknown>> | undefined, isDone: boolean): void {
  const before = runtime.reads;
  const id = listenerIdOf(runtime);
  if (read !== undefined) {
    for (const signal of read) {
      // A context is subscribed to where it is first read, which is after that read.
      if (signal[isHeardBy](runtime.id)) read.delete(signal);
      else if (!before?.has(signal)) signal[attach]({ id, onChange: runtime });
    }
  }
  if (before !== undefined) {
    for (const signal of before) {
      if (read?.has(signal)) continue;
      // One that threw did not get to all it reads: what the last one read may still be what has to change.
      if (isDone) signal[detach](id);
      else (read ??= new Set()).add(signal);
    }
  }
  runtime.reads = read === undefined || read.size === 0 ? undefined : read;
}

/** Lets go of everything a component that is gone listened to. */
export function stopListening(runtime: ComponentRuntime): void {
  if (runtime.reads === undefined) return;
  for (const signal of runtime.reads) signal[detach](listenerIdOf(runtime));
  runtime.reads = undefined;
}

/**
 * Not the component's own id, under which its own signals tell it: a signal is asked for that one when it is read,
 * and what is listened to here has to be found among the reads again on the next render. Ids count up from one.
 */
function listenerIdOf(runtime: ComponentRuntime): number {
  return -runtime.id;
}
