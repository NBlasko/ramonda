import type { MaybeComponent } from "../types/vdom";
import { COMPONENT_RUNTIME } from "./runtime";
import { allowMoreBuilds, reportHandlerPassedOver } from "../debug/updateRules";

/**
 * How many times in one update a `@catchError` may answer an error with another render. Far more than a handler that
 * gets somewhere needs, as one that takes out every broken row of a long list, one after another; and little enough
 * that one that gets nowhere is soon over.
 *
 * Of each catcher on its own: where one that goes round without end is made anew by another's answer, the counts
 * multiply, and what ends the two is the limit on the builds of an update — see `MAX_BUILDS_PER_DRAIN`.
 */
const ANSWERS_AT_MOST = 1_000;

/** How many times each catcher has, in the update that is running, and in which build the last time. */
let answers = new WeakMap<object, { times: number; build: number }>();
let queued = 0;
let build = 0;

/** Puts a page's counts in place, and answers with those that were — see `Page`. */
export function swapAnswers(
  next: { answers: typeof answers; queued: number; build: number } = { answers: new WeakMap(), queued: 0, build: 0 },
): { answers: typeof answers; queued: number; build: number } {
  const before = { answers, queued, build };
  ({ answers, queued, build } = next);
  return before;
}

/** A component is to render again, whether or not it waited for that already. */
export function noteQueued(): void {
  queued++;
}

/** A component is about to render again. */
export function noteBuild(): void {
  build++;
}

/** The update is over, and the next one counts from nothing. */
export function forgetTheAnswers(): void {
  answers = new WeakMap();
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
export function errorHandler(e: unknown, placeholderComponent: MaybeComponent, isMarked = false): MaybeComponent {
  try {
    return tellOf(e, placeholderComponent);
  } finally {
    if (isMarked && placeholderComponent) placeholderComponent[COMPONENT_RUNTIME].inBuildQueue = false;
  }
}

function tellOf(e: unknown, placeholderComponent: MaybeComponent): MaybeComponent {
  let errorCatcherComponent = placeholderComponent;
  let isErrorHandled = false;

  while (errorCatcherComponent) {
    const catchError = errorCatcherComponent[COMPONENT_RUNTIME].catchError;
    if (catchError && (answers.get(errorCatcherComponent)?.times ?? 0) >= ANSWERS_AT_MOST) {
      if (__DEV__) reportHandlerPassedOver(errorCatcherComponent, placeholderComponent, ANSWERS_AT_MOST);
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
      const before = queued;
      const isMine = catchError(e) !== false;
      // What it wrote has something render again, which may throw again, without end: `render` handing the error to
      // what threw is one way. Counted by that and by nothing else — one that writes nothing can go round nothing,
      // and thirty errors of one render are answered with one more.
      const last = answers.get(errorCatcherComponent);
      if (queued !== before && last?.build !== build) {
        const times = (last?.times ?? 0) + 1;
        answers.set(errorCatcherComponent, { times, build });
        // Not for the first: a loop of another kind may have a boundary made in each round, which answers once.
        if (__DEV__ && times > 1) allowMoreBuilds(errorCatcherComponent);
      }
      if (isMine) {
        isErrorHandled = true;
        break;
      }
    }

    errorCatcherComponent = errorCatcherComponent[COMPONENT_RUNTIME].parent;
  }

  if (!isErrorHandled) throw e;
  return errorCatcherComponent;
}
