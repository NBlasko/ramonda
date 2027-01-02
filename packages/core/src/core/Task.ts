import type { BaseComponent } from "../types/vdom";
import { displayName } from "../helpers/utils";
import { refreshComponentRegion } from "./DiffAndMerge";
import { errorHandler, forgetTheAnswers, noteBuild, noteQueued } from "./errorHandler";
import { enterOrFail, isOutside, later, type Page } from "./page";
import { COMPONENT_RUNTIME, GLOBAL_RUNTIME, INTERNAL_HOOKS } from "./runtime";
import { queueComponentEffects } from "../reactivity/effect";
import { runWatchProps } from "../helpers/watchProps";
import { OWNED_PROPS_WALKS, PROPS_WALK, type OwnsItsProps } from "../helpers/constants";
import { notifyComponentUpdate } from "../debug/devtoolsBridge";
import {
  flushPostCommit,
  flushUpdated,
  hasPendingPostCommit,
  hasPendingUpdated,
  inACommit,
  queueUpdated,
} from "./commit";
import { reportWriteAfterUnmount, reportOrphanedUpdate, isRunawayUpdate, startDrain } from "../debug/updateRules";
import { beginCommit, endCommit, isRecording, recordBuild } from "../debug/profiler";

let taskQueue: BaseComponent<unknown>[] = [];

export function addTaskToQueue(component: BaseComponent<unknown>): void {
  const componentRuntime = component[COMPONENT_RUNTIME];
  if (!componentRuntime.isInitialized) return;

  // A torn-down component must never be queued: its DOM is detached, so the
  // render would diff against nodes nobody can see and keep the whole subtree
  // alive. This is not only a dev check — the drop ships in production too.
  if (componentRuntime.isDestroyed) {
    if (__DEV__) reportWriteAfterUnmount(component);
    return;
  }

  // The server render this component belongs to has already been serialized, or
  // gave up. Its markup is produced; another render cannot reach it, and the
  // work that scheduled this one was abandoned with the request. Same reasoning
  // as `isDestroyed` above, and the drop likewise ships in production — a server
  // that keeps rendering abandoned trees leaks a request's worth of work each
  // time. See `serverWork.ts`.
  const serverWork = componentRuntime.serverWork;
  if (serverWork?.done) return;
  // Written from outside the page, as after an `await`: it waits in the page's own queue.
  const page = serverWork?.page;
  if (isOutside(page)) return queueOnItsPage(page, component);

  // Hydration of this subtree has not happened yet: its children are server
  // nodes the diff knows nothing about, so rendering now would destroy them.
  // Resuming renders from current state, so nothing here is lost by waiting.
  if (componentRuntime.hydrationPending) return;

  noteQueued();
  if (componentRuntime.inBuildQueue) return;
  componentRuntime.inBuildQueue = true;

  const oldLength = insertTaskInQueue(component);

  if (oldLength) return;

  later(processTask);
}

/** In a function of its own: written in `addTaskToQueue`, the closure costs every write in a browser, which has no pages. */
function queueOnItsPage(page: Page, component: BaseComponent<unknown>): void {
  enterOrFail(page, () => addTaskToQueue(component));
}

/**
 * Drains the microtask-batched update queue until quiet (bounded). Used by the
 * server renderer to let mount-time (and cascading) state changes settle before
 * serializing. Does not await external async (data fetches) — the app must
 * orchestrate those itself.
 */
export async function flushTaskQueue(page?: Page, maxTicks = 50): Promise<void> {
  const isEmpty = () => taskQueue.length === 0;
  for (let ticks = 0; ticks < maxTicks; ticks++) {
    await Promise.resolve();
    if (page ? page.enter(isEmpty) : isEmpty()) return;
  }
}

/**
 * Runs every pending update and every pending mount NOW, without waiting for the
 * microtask that normally batches them. The seam a test harness sits on — see
 * `src/testing.ts`.
 *
 * Updates are batched through `queueMicrotask`, so after a state write the DOM
 * is a microtask behind. That is right for an app and wrong for a test, where it
 * forced a guess: the old harness offered `settle: () => Promise.resolve()` and
 * tests called it once, twice, sometimes three times depending on how deep the
 * cascade went. One `await` too few and the assertion read stale DOM; the fix
 * was to add another and hope.
 *
 * "Settled" is both queues empty, not one. A render can queue @mounts, and an
 * @mounted can write state that queues another render, so this alternates until
 * neither has anything left.
 *
 * Bounded for the same reason every loop here is bounded: an update cycle must
 * fail with a message rather than hang the run. The limit is on ROUNDS, not
 * builds — `processTask` has its own budget inside a single drain.
 */
export function drainSync(maxRounds = 50): void {
  for (let round = 0; round < maxRounds; round++) {
    if (taskQueue.length === 0 && !hasPendingPostCommit() && !hasPendingUpdated()) {
      // Settled: what waited for a drain — one that had nothing to render — runs now.
      if (!processing) runAfterTheDrain();
      return;
    }
    processTask();
  }

  throw new Error(
    `[Ramonda] flushSync gave up after ${maxRounds} rounds: rendering kept scheduling more work without settling. ` +
      `Usually a @mounted, an @updated or a subscription (@onWindow, @interval, …) writing state ` +
      `that its own render reads back. ` +
      `In a development build the cause is reported by name (RMD009).`,
  );
}

/**
 * Inserts into the depth-DESCENDING queue, which `drainBuilds` pops from the
 * end — so the shallowest component builds first, and a parent gets to remove or
 * replace a child before the child's own queued build runs.
 *
 * The position is found by BINARY search, and that is the only thing that has
 * changed about it. A linear scan from the front made the common case the worst
 * one: a parent handing new props to N children queues N components at the SAME
 * depth, and each of them walked the entire queue before landing at the end —
 * O(n²) before a single component had rendered.
 *
 * Measured, inserting N same-depth components: 1000 → 1.5 ms, 5000 → 13.4 ms,
 * 10000 → 54.4 ms, 20000 → 216 ms. With the search below: 0.3, 0.3, 0.4, 0.7 ms.
 * On a mixed-depth batch of 20000 (where the splice's own memmove is the rest of
 * the cost) 132.8 ms → 12.0 ms.
 *
 * `>=` keeps the insert AFTER every entry of the same depth, exactly as walking
 * past them did — so the queue is built in the same order it always was, and
 * nothing about the drain changes.
 */
function insertTaskInQueue(component: BaseComponent<unknown>) {
  const oldLength = taskQueue.length;
  const depth = component[COMPONENT_RUNTIME].depth;

  // The first index whose depth is SMALLER than this one.
  let low = 0;
  let high = oldLength;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (taskQueue[mid][COMPONENT_RUNTIME].depth >= depth) low = mid + 1;
    else high = mid;
  }

  taskQueue.splice(low, 0, component);
  return oldLength;
}

/**
 * Every hook of the component that reads its own props takes its value — see `PROPS_SOURCE`. Called where the
 * component has rendered from what its state says: its update, and the end of its hydration.
 */
export function walkOwnedProps(component: BaseComponent<unknown>): void {
  const owned = (component as { [OWNED_PROPS_WALKS]?: OwnsItsProps[] })[OWNED_PROPS_WALKS];
  if (owned !== undefined) for (const hook of owned) hook[PROPS_WALK]();
}

/** What runs before a component's render on an update: its hooks' props, and what watches its own. */
function prepareBuild(component: BaseComponent<unknown>) {
  if (component[INTERNAL_HOOKS]) {
    for (const use of component[INTERNAL_HOOKS]) {
      use.update();
    }
  }
  // Before inBuildQueue is cleared: that keeps a state write inside a watchProp
  // callback from scheduling a second pass, and lets its new value land in the
  // render below.
  runWatchProps(component);
  // A hook that reads its own props takes its value here, after every write a `@watchProp` makes and before
  // the render — see `PROPS_SOURCE`.
  walkOwnedProps(component);
  component[COMPONENT_RUNTIME].inBuildQueue = false;
}

function updateBuild(component: BaseComponent<unknown>) {
  // Renders and reconciles its own block. The render lives in there rather than here because a
  // component owns a RANGE: what comes back is a list of children, and only the region knows which
  // parent they belong in and which nodes it held last time.
  refreshComponentRegion(component);

  // `@updated` — the post-commit door, and only on this path: the first commit
  // belongs to @mounted, so neither the build path nor hydration queues these.
  //
  // Queued only when the component has any, so a component without `@updated`
  // pays one length check rather than an entry in the flush (measured at ~267 ns
  // per queued callback, which is not free when every component in a tree pays it).
  //
  // Collected, not queued into `pending`: `@updated` runs in a phase of its own,
  // AFTER the mounts and effects of this drain and deepest-component-first. See
  // `flushUpdated` — an update does not reach children through the parent's diff
  // the way a first mount does, so FIFO would run a parent before its children,
  // which is backwards for anything that measures a subtree.
  if (component[GLOBAL_RUNTIME].lifecycles.updates.length > 0) {
    queueUpdated(component);
  }

  // Queued, not inline — the third place this had to be fixed, after the build
  // path and hydration. The reconcile above can create components, and a new
  // one defers its own effects to the post-commit flush. Running this component's
  // effects here would put them BEFORE its freshly built children's, inverting
  // the rule that holds everywhere else: a component's effects run after its
  // children's.
  //
  // Measured on a docs demo that unmounts and remounts a subscriber: the parent
  // counted the store's listeners as 0 immediately after remounting, because its
  // own effect ran before the child had subscribed. `flushPostCommit` at the end
  // of the drain still runs everything within the same microtask, so nothing
  // moved except the order relative to children.
  queueComponentEffects(component);
}

/**
 * The production stop, and the only job it has is to not freeze the machine.
 *
 * This drain is synchronous, so a component that re-queues itself from its own
 * rebuild spins it forever: the tab stops responding, and a frozen tab can take
 * the whole browser — sometimes the machine — with it. A thrown error is a bad
 * outcome; a frozen tab is a worse one, and it leaves no trace to debug.
 *
 * The DEV guard (RMD009) names the component and stops it at 50 rebuilds, but it
 * is stripped from production — so a loop that only appears with real data (an
 * effect that writes only when `items.length > 100`, say) would never have been
 * seen in development, and would freeze in front of a user.
 *
 * Deliberately blunt and deliberately huge: one integer for the whole drain, no
 * attribution, no allocation — an increment next to a render and a diff costs
 * nothing. The number has to sit beyond any legitimate drain: a real one is
 * bounded by how many components have pending state, which for a big app under a
 * global change can be tens of thousands. Attribution stays a DEV job.
 *
 * **Measured** on the two-effect ping-pong: the loop is stopped after **1.4s**,
 * against hanging until the OS killed it at 25s before this existed. A stall is
 * survivable; a frozen tab is not. Lower numbers stop it sooner but move toward
 * false-firing on a legitimate drain, and a wrong throw in production is worse
 * than 1.4s of jank.
 *
 * The default test run cannot cover this: `__DEV__` compiles to
 * `process.env.NODE_ENV !== "production"` and vite bakes NODE_ENV in at
 * transform, so flipping it inside a test does nothing (it silently keeps
 * testing the DEV path). It has to be a whole process:
 *
 *   NODE_ENV=production npx vitest run <file>
 */
const MAX_BUILDS_PER_DRAIN = 100_000;

/** Leaves no component stuck with inBuildQueue set, which would silently block every future update to it. */
function abandonQueue(): void {
  for (const queued of taskQueue) {
    queued[COMPONENT_RUNTIME].inBuildQueue = false;
  }
  taskQueue.length = 0;
}

/**
 * Restores the one invariant the scheduler is built on: **a non-empty queue means
 * a drain is already pending.**
 *
 * `addTaskToQueue` relies on it twice, and both are silent when it does not hold.
 * A component already in the queue keeps `inBuildQueue` set, so its next update
 * returns early. A component that is not gets inserted — and then
 * `if (oldLength) return;` skips the `queueMicrotask`, because a queue that is
 * not empty is supposed to already have a drain coming.
 *
 * The drain leaving through a throw broke exactly that. `errorHandler` rethrows
 * when no `ErrorBoundary` is above the component, and it rethrows through here,
 * so anything still queued stayed queued with nothing left to drain it. Not just
 * the failing subtree: **every component in the app stopped re-rendering**, with
 * no error, no warning and nothing in the DOM to suggest why. Measured on three
 * siblings where one throws — the other two never rendered again, including one
 * that was not part of that drain at all and only went dirty afterwards.
 *
 * So: if anything is left, schedule another drain. Nothing is cleared and nothing
 * is abandoned — the components still hold real pending state, and they get built
 * on the next microtask. The error keeps propagating either way, which is what
 * puts it in front of a developer.
 *
 * It terminates: each drain pops before it builds, so the component that threw is
 * already out of the queue by the time this runs. A tree where every component
 * throws costs one microtask each and then the queue is empty.
 */
function resumeIfWorkRemains(): void {
  if (hasWork()) later(processTask);
}

function hasWork(): boolean {
  return taskQueue.length > 0 || hasPendingPostCommit() || hasPendingUpdated();
}

/** A drain is running: its builds, its post-commit work, or something they called. */
let processing = false;

/** What waits for the drain running now to return — see `afterTheDrain`. */
let afterDrain: (() => void)[] = [];

/**
 * Runs `callback` once a synchronous drain — `drainSync`, a `flushSync` — has nothing left to render:
 * a field whose answer waited for the renders is settled there, before the caller's next line, not a
 * microtask later. Its caller keeps a microtask of its own for a drain that never comes.
 *
 * Nothing waits here past its field's settle. When the microtask settles first, it settles through
 * `runRenders` — a `drainSync` — which finds nothing left and runs this list; the field's own callback
 * finds it is no longer the field's and returns. Measured on the paths that queue one — a field edited
 * from `@mounted` in a microtask drain and from a bootstrap, its handler taking the edit and refusing
 * it: the list is empty once the microtask has run.
 */
export function afterTheDrain(callback: () => void): void {
  afterDrain.push(callback);
}

function runAfterTheDrain(): void {
  if (afterDrain.length > 0) for (const callback of afterDrain.splice(0)) callback();
}

/**
 * Whether rendering work is running now: a drain, or a commit's own work flushed without one —
 * `bootstrap` and a hydration run their `@mounted`s directly. A field answering an event fired from
 * inside it — a blur from a `focus()` in `@mounted`, a field a reconcile removes — must not drain
 * again: that one runs what the event scheduled before it returns, and a second one nested in it
 * would find the commit mid-flush and spin.
 */
export function drainingNow(): boolean {
  return processing || inACommit();
}

/**
 * Whether the drain before left through a throw with work still waiting, which the next one goes on with. It is the
 * same update, so what is counted in it is not begun again: a loop that throws in each round would never be stopped.
 */
let isUnfinished = false;

/** The builds of the update that is running. */
let builds = 0;

const newTasks = () => ({
  taskQueue: [] as BaseComponent<unknown>[],
  afterDrain: [] as (() => void)[],
  processing: false,
  isUnfinished: false,
  builds: 0,
});

/** Puts a page's queue in place, and answers with the one that was — see `Page`. */
export function swapTasks(next = newTasks()): ReturnType<typeof newTasks> {
  const before = { taskQueue, afterDrain, processing, isUnfinished, builds };
  ({ taskQueue, afterDrain, processing, isUnfinished, builds } = next);
  return before;
}

function processTask() {
  const outer = !processing;
  // One drain covers builds AND the post-commit work they queue, alternating
  // until neither has anything left.
  //
  // It has to, for two reasons. Effects are queued rather than run inline (see
  // updateBuild), so an effect that writes state schedules another build — and
  // if that landed in a LATER drain, the whole loop-detection story would come
  // apart: `startDrain` resets RMD009's per-component counter, and
  // MAX_BUILDS_PER_DRAIN counts within one drain. A ping-pong between two
  // effects would then reset both counters on every bounce and never be caught,
  // which is exactly what happened when effects first moved to the queue — the
  // RMD009 test was the only thing that noticed.
  try {
    // Inside the `try`, so the `finally` that clears it runs whatever throws — a DEV hook included —
    // and a drain that failed to start does not leave every field believing one is running.
    processing = true;
    if (!isUnfinished) {
      if (outer) builds = 0;
      if (__DEV__) startDrain();
    }
    // One drain is one commit: what the app actually waited for. Timing builds alone would leave out
    // the diff, the DOM and the post-commit flush, which is the part that hurts.
    if (__DEV__) beginCommit();
    do {
      drainBuilds();
      flushPostCommit();
      // After the mounts and effects this commit queued, and in its own phase — see
      // `flushUpdated` for why the order has to be the opposite of theirs. A body
      // that writes state schedules another build, which the `while` picks up.
      flushUpdated();
    } while (taskQueue.length > 0 || hasPendingUpdated());
  } finally {
    // A `finally`, because the drain can leave through a throw: a render with no
    // `ErrorBoundary` above it rethrows out of `errorHandler`, straight through
    // this function. See `resumeIfWorkRemains` for what that used to cost, and
    // `endCommit` because a profiler left mid-commit reports nonsense forever
    // after. `processing` first: a DEV hook that throws below must not leave every
    // field believing a drain is running.
    if (outer) {
      processing = false;
      isUnfinished = hasWork();
      if (!isUnfinished) forgetTheAnswers();
    }
    if (__DEV__) {
      endCommit();
      // Cheap, gated ping — no-op unless the devtools is actively watching.
      notifyComponentUpdate();
    }

    resumeIfWorkRemains();
  }

  function drainBuilds() {
    let component = taskQueue.pop();
    while (component) {
      if (component[COMPONENT_RUNTIME].inBuildQueue) {
        // A component that keeps re-queueing itself from its own rebuild spins
        // this loop synchronously and freezes the tab, so the diagnostic has to
        // stop it rather than just describe it. Skipping the build is what breaks
        // the cycle: the render is what writes the state that re-queues it.
        // Before the rebuild, so the report names a component that is about to
        // render into a subtree nobody can see.
        if (__DEV__) reportOrphanedUpdate(component);

        if (__DEV__ && isRunawayUpdate(component)) {
          component[COMPONENT_RUNTIME].inBuildQueue = false;
          component = taskQueue.pop();
          continue;
        }

        if (++builds > MAX_BUILDS_PER_DRAIN) {
          const name = displayName(component);
          abandonQueue();
          // The loop is gone with the queue, and what waits besides is not a part of it.
          builds = 0;
          throw new Error(
            `[Ramonda] Update loop: one update rebuilt components ${MAX_BUILDS_PER_DRAIN} times without settling, ` +
              `so Ramonda stopped it rather than let the tab freeze. The last component in the loop was <${name} />, ` +
              `though the cause may be any component it updates. Rendering wrote state that scheduled another render, ` +
              `forever — usually two subscriptions or @updated methods writing what the other reads, ` +
              `or a write inside render(). ` +
              `Run this path in a development build: it reports the exact component (RMD009).`,
          );
        }

        noteBuild();
        let isPrepared = false;
        try {
          /**
           * Timed only while the profiler is recording, and the bracket is the one the catch already
           * needs — so when it is off this costs a boolean test, and when it is on it costs the two
           * timestamps it reports.
           */
          if (__DEV__ && isRecording()) {
            const name = displayName(component);
            const started = performance.now();
            prepareBuild(component);
            isPrepared = true;
            updateBuild(component);
            recordBuild(name, performance.now() - started);
          } else {
            prepareBuild(component);
            isPrepared = true;
            updateBuild(component);
          }
        } catch (e) {
          errorHandler(e, component, !isPrepared);
        }
      }

      component = taskQueue.pop();
    }
  }
}
