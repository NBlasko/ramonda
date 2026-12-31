import type { MaybeComponent } from "../types/vdom";
import { countFailure, mayTryAgain } from "../reactivity/renderReads";
import { rendering } from "../reactivity/tracker";
import { queuePostCommit } from "./commit";
import { COMPONENT_RUNTIME } from "./runtime";

/**
 * Walks up for a boundary that will take this error, and answers with the one that did.
 *
 * The answer is for a caller that has to do something ABOUT the handling — hydration does: a
 * boundary caught mid-adoption is not initialized yet, so the state its handler writes schedules
 * nothing, and it has to be queued once the walk that is adopting it has finished. The build path
 * ignores the answer, because there the boundary is live and its own state write is the whole of it.
 *
 * The component the error came from renders again if it reads what the handler wrote — see `mayTryAgain`.
 *
 * `isMarked` is for one that threw before its render and is marked as queued still. It stays so while its own
 * `@catchError` is told, or what that writes would run what threw again, without end. And not after: a component
 * that stays marked is never queued again.
 */
export function errorHandler(e: unknown, placeholderComponent: MaybeComponent, isMarked = false): MaybeComponent {
  if (!placeholderComponent) throw e;
  const runtime = placeholderComponent[COMPONENT_RUNTIME];
  const { failed, isFailedAsked } = rendering;
  countFailure(runtime);
  rendering.failed = runtime;
  rendering.isFailedAsked = false;
  let isAsked = false;
  let handler: MaybeComponent;
  try {
    handler = tellOf(e, placeholderComponent);
    isAsked = rendering.isFailedAsked;
  } finally {
    rendering.failed = failed;
    rendering.isFailedAsked = isFailedAsked;
    if (isMarked) runtime.inBuildQueue = false;
  }
  if (isAsked && mayTryAgain(runtime)) {
    if (runtime.isInitialized) runtime.reBuild();
    // One the page is being adopted for, or built for, takes a render once that is done.
    else queuePostCommit(placeholderComponent, () => runtime.reBuild());
  }
  return handler;
}

function tellOf(e: unknown, placeholderComponent: MaybeComponent): MaybeComponent {
  let errorCatcherComponent = placeholderComponent;
  let isErrorHandled = false;

  while (errorCatcherComponent) {
    const catchError = errorCatcherComponent[COMPONENT_RUNTIME].catchError;
    if (catchError) {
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
