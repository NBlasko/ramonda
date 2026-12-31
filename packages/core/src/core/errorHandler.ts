import type { BaseComponent, MaybeComponent } from "../types/vdom";
import { COMPONENT_RUNTIME } from "./runtime";
import { reportHandlerPassedOver } from "../debug/updateRules";

/** How many times one `@catchError` is told, in one update, of an error from the same component. */
const TOLD_AT_MOST = 10;

/**
 * The same for what is made anew after each error. These may be different ones, and the handler may be going through
 * them: the next source, once one has failed. Under the fifty rebuilds at which a development build stops a
 * component, so that both builds end in the same way.
 */
const TOLD_OF_NEW_AT_MOST = 40;

/** How many builds of the update a catcher was told of a component's errors in, and the last of them. */
type Count = { times: number; build: number };

/** Those of one class that threw: which are on the page still, and the builds the others threw in. */
type OfAClass = { here: { from: BaseComponent; build: number }[]; gone: Set<number> };

/** What one catcher was told in the update that is running. */
class Told {
  /** By the component that threw. */
  readonly itself = new Map<unknown, Count>();
  /** By the component that was rendering what threw as it was made. */
  readonly making = new Map<unknown, Count>();
  readonly classes = new Map<unknown, OfAClass>();
  /**
   * The error it was passed over for last, and in which build. Thrown on from there, it comes by again as an error of
   * each component it leaves, and is the same one still.
   */
  passed: { e: unknown; build: number; times: number } | undefined;
}

/** By catcher, while an update runs. What throws in a first render is not counted: nothing goes round there. */
let told: WeakMap<object, Told> | undefined;
let build = 0;

/** A component is about to be rebuilt: what throws from here on is another answer to what the handler wrote. */
export function startBuild(): void {
  build++;
  told ??= new WeakMap();
}

/** The update is over, and the next one counts from nothing. */
export function forgetWhatWasTold(): void {
  told = undefined;
}

/**
 * How many times a catcher was told of errors like this one, where that has not helped, and 0 where it is to be told.
 * Its handler writes what went wrong, what threw is rendered with it and throws again, without end — so past a number
 * of times the error goes to the next handler above, or out.
 *
 * Counted by the build and not by the error: thirty children of one parent that throw in one build are thirty errors
 * and no loop. And by the component, so that as many as there are may throw — with those of its class that threw and
 * are gone, as a handler that has another made in its place goes round as well.
 */
function toldInVain(e: unknown, catcher: object, from: MaybeComponent, isAsItWasMade: boolean): number {
  if (!from || told === undefined) return 0;
  let of = told.get(catcher);
  if (of === undefined) told.set(catcher, (of = new Told()));
  const { passed } = of;
  if (passed !== undefined && passed.e === e && passed.build === build) return passed.times;

  const counts = isAsItWasMade ? of.making : of.itself;
  let count = counts.get(from);
  const isFirst = count === undefined;
  if (count === undefined) counts.set(from, (count = { times: 0, build: -1 }));
  if (count.build !== build) {
    count.times++;
    count.build = build;
  }

  const atMost = isAsItWasMade ? TOLD_OF_NEW_AT_MOST : TOLD_AT_MOST;
  let times = count.times > atMost ? atMost : 0;
  if (isFirst && replaced(of, from) > TOLD_OF_NEW_AT_MOST) times = TOLD_OF_NEW_AT_MOST;
  if (times > 0) of.passed = { e, build, times };
  return times;
}

/** In how many builds one of this component's class threw that is gone from the page by now. Notes this one too. */
function replaced({ classes }: Told, from: BaseComponent): number {
  let those = classes.get(from.constructor);
  if (those === undefined) classes.set(from.constructor, (those = { here: [], gone: new Set() }));
  const { gone } = those;
  those.here = those.here.filter((one) => {
    if (one.from[COMPONENT_RUNTIME].isDestroyed) gone.add(one.build);
    return !one.from[COMPONENT_RUNTIME].isDestroyed;
  });
  those.here.push({ from, build });
  return gone.size;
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
 *
 * `isAsItWasMade` is for one that threw as it was made: what is given is then the component that renders it.
 */
export function errorHandler(
  e: unknown,
  placeholderComponent: MaybeComponent,
  isMarked = false,
  isAsItWasMade = false,
): MaybeComponent {
  try {
    return tellOf(e, placeholderComponent, isAsItWasMade);
  } finally {
    if (isMarked && placeholderComponent) placeholderComponent[COMPONENT_RUNTIME].inBuildQueue = false;
  }
}

function tellOf(e: unknown, placeholderComponent: MaybeComponent, isAsItWasMade: boolean): MaybeComponent {
  let errorCatcherComponent = placeholderComponent;
  let isErrorHandled = false;

  while (errorCatcherComponent) {
    const catchError = errorCatcherComponent[COMPONENT_RUNTIME].catchError;
    const inVain = catchError ? toldInVain(e, errorCatcherComponent, placeholderComponent, isAsItWasMade) : 0;
    if (inVain > 0) {
      if (__DEV__) reportHandlerPassedOver(errorCatcherComponent, placeholderComponent, inVain);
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
