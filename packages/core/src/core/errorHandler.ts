import type { MaybeComponent } from "../types/vdom";
import { COMPONENT_RUNTIME } from "./runtime";
import { reportHandlerPassedOver } from "../debug/updateRules";

/** How many times one `@catchError` is told, in one update, of an error from the same component. */
const TOLD_AT_MOST = 10;

/**
 * The same for one that threw as it was made. It is told of with the component that renders it, so these may be
 * different ones, and the handler may be going through them: the next source, once one has failed. Under the fifty
 * rebuilds at which a development build stops a component, so that both builds end in the same way.
 */
export const MADE_ANEW_AT_MOST = 40;

/** One catcher's count for one component: how many builds of the update it was told of one in, and the last of them. */
type Told = { times: number; build: number };

/** What each catcher was told in the update that is running, by what threw. */
let told = new WeakMap<object, Map<object, Told>>();
let build = 0;

/** A component is about to be rebuilt: what throws from here on is another answer to what the handler wrote. */
export function startBuild(): void {
  build++;
}

/** The update is over, and the next one counts from nothing. */
export function forgetWhatWasTold(): void {
  told = new WeakMap();
}

/**
 * Whether what a catcher does about this component's errors has not helped: it was told of one in so many builds of this
 * update. Its handler writes what went wrong, what threw is rendered with it and throws again, without end — so the
 * error goes to the next handler above, or out.
 *
 * Counted by the build and not by the error: thirty children of one parent that throw in one build are thirty errors
 * and no loop. One that has not rendered yet is counted by its class, as each build makes another instance of it.
 * One that threw as it was made is told of with the component that renders it, and counted so.
 */
function isPastHelping(catcher: object, from: MaybeComponent, atMost: number): boolean {
  if (!from) return false;
  let counts = told.get(catcher);
  if (counts === undefined) told.set(catcher, (counts = new Map()));
  const what = from[COMPONENT_RUNTIME].isInitialized ? from : from.constructor;
  const count = counts.get(what);
  if (count === undefined) counts.set(what, { times: 1, build });
  else if (count.build !== build) {
    count.times++;
    count.build = build;
  }
  return count !== undefined && count.times > atMost;
}

/**
 * Walks up for a boundary that will take this error, and answers with the one that did.
 *
 * The answer is for a caller that has to do something ABOUT the handling — hydration does: a
 * boundary caught mid-adoption is not initialized yet, so the state its handler writes schedules
 * nothing, and it has to be queued once the walk that is adopting it has finished. The build path
 * ignores the answer, because there the boundary is live and its own state write is the whole of it.
 *
 * `isMarked` is for one that threw before its render and is marked as queued still. It stays so while its own
 * `@catchError` is told, or what that writes would run what threw again, without end. And not after: a component
 * that stays marked is never queued again.
 */
export function errorHandler(
  e: unknown,
  placeholderComponent: MaybeComponent,
  isMarked = false,
  atMost = TOLD_AT_MOST,
): MaybeComponent {
  try {
    return tellOf(e, placeholderComponent, atMost);
  } finally {
    if (isMarked && placeholderComponent) placeholderComponent[COMPONENT_RUNTIME].inBuildQueue = false;
  }
}

function tellOf(e: unknown, placeholderComponent: MaybeComponent, atMost: number): MaybeComponent {
  let errorCatcherComponent = placeholderComponent;
  let isErrorHandled = false;

  while (errorCatcherComponent) {
    const catchError = errorCatcherComponent[COMPONENT_RUNTIME].catchError;
    if (catchError && isPastHelping(errorCatcherComponent, placeholderComponent, atMost)) {
      if (__DEV__) reportHandlerPassedOver(errorCatcherComponent, placeholderComponent, atMost);
    } else if (catchError) {
      // Before it writes anything — see `renderForAnother`.
      if (placeholderComponent) placeholderComponent[COMPONENT_RUNTIME].isErrorTold = true;
      /**
       * `false` means "not mine" and the walk goes on, which is what lets a
       * boundary DECLINE the error it cannot do anything about.
       *
       * A fallback renders inside its own boundary, so when the fallback is what
       * threw, the first ancestor found here is the boundary already showing it.
       * It would set the same `hasError` it set before — no change, so no
       * re-render — and the walk would stop and call the error handled, leaving
       * the page on the DOM from before the throw while the boundary above,
       * whose whole job is this, never heard about it.
       *
       * Anything else, `undefined` included, means handled — so a handler that
       * just sets state and returns nothing is the ordinary case, and declining
       * has to be written on purpose.
       */
      if (catchError(e) !== false) {
        isErrorHandled = true;
        break;
      }
    }

    errorCatcherComponent = errorCatcherComponent[COMPONENT_RUNTIME].parent;
  }

  if (!isErrorHandled) throw e;
  return errorCatcherComponent;
}
