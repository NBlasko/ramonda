import "@testing-library/jest-dom";
import type { TestingLibraryMatchers } from "@testing-library/jest-dom/matchers";
import { afterAll, afterEach, beforeAll, vi } from "vitest";
import userEvent from "@testing-library/user-event";

import { bootstrap } from "../";
import type { ComponentChild, ComponentRegion } from "../types/vdom";
import { COMPONENT_RUNTIME } from "../core/runtime";
import { componentAt, componentsIn, unmountChildrenNodes } from "../core/DiffAndMerge";
import { markComponents, resetComponentMarkers } from "../hydration/ssr";
import { setRenderEnv } from "../core/renderEnv";
import { rendersForVisitors } from "../hydration/requestContext";
import { resetHeadRegistry } from "../base/Head";
import { __resetLazyCache } from "../base/AsyncLoad";
import { resetPortalTargets } from "../base/portalTarget";
import { resetDiagnostics } from "../debug/diagnostics";
import { resetFaults } from "../debug/fault";
import { resetTimerGuard } from "../debug/timerGuard";
import { flushSync } from "../testing";
import { configureDev } from "../";

/**
 * The DOM matchers' TYPES, which `@testing-library/jest-dom` 7 adds to `jest.Matchers` and to vitest's
 * `Assertion<T>`. Vitest 5 reads neither: its `Assertion` takes `<R, T>` now, so that augmentation no
 * longer merges, and the extension point it names for a matcher is `Matchers<R, T>`. The matchers
 * themselves are registered by the import above; only what `tsc` sees was lost.
 */
declare module "vitest" {
  interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown>
    extends TestingLibraryMatchers<unknown, R> {}
}

const originalWindow = { ...window };

/**
 * Containers mounted by getDOM that are still in the document.
 *
 * They used to leak: getDOM appended to document.body and nothing ever removed
 * them, so every mount in a run piled up. That is not only memory — a leaked
 * container keeps a LIVE component tree, so its timers, effects and window
 * listeners stay armed and can report into a later test. It also broke scoped
 * `container.querySelector("#id")`: with the same id present in several leaked
 * containers, jsdom resolves even a scoped lookup through a document-wide id
 * index and returns the first match, which belongs to an earlier test. That
 * failure is invisible in isolation — the tests pass one at a time and fail
 * together.
 */
const liveContainers = new Set<HTMLElement>();

/**
 * Unique per mount, so two containers alive at once can never share an id —
 * which is what made the duplicate-id lookup above possible.
 *
 * Reset per test, not per run: the id ends up in at least one snapshot, and a
 * counter that kept climbing would make that snapshot depend on how many mounts
 * happened before it in the same worker.
 */
let containerSeq = 0;

function teardown(container: HTMLElement): void {
  // Unmount first: removing the node alone leaves the components mounted, so
  // @destroyed never runs and their subscriptions outlive the test.
  unmountChildrenNodes([container]);
  container.remove();
  liveContainers.delete(container);
}

// setup.ts is a vitest setupFile, so this runs after EVERY test in every file —
// a test does not have to remember to clean up, which is the only way a harness
// rule like this actually holds.
afterEach(() => {
  for (const container of [...liveContainers]) teardown(container);
  containerSeq = 0;
});

/**
 * What a fresh test FILE used to get for free, and no longer does.
 *
 * The suite runs with `isolate: false`: a worker keeps one `jsdom` and one copy of every module
 * across the files it is given. Measured, building those per file was ~94% of the run — 269 files,
 * ~20 s of tests inside ~340 s of CPU, twice over (plain and compiled). The price is that whatever a
 * file leaves behind, the next file in that worker meets. So this puts back, after every file, what a
 * new environment and a new module graph used to put back:
 *
 * - the document: a tree mounted outside `getDOM`, or a node a test wrote by hand, stays in `body`,
 *   and a later `getElementById("before")` finds the earlier file's element;
 * - the marker numbering, which only a page render starts over;
 * - the registries the core keeps per module — diagnostics and faults reported once, portal targets,
 *   timer owners, the `AsyncLoad` module cache — and the diagnostics sink a file replaced;
 * - the devtools panel, which the core appends once per worker — removed from every file instead;
 * - the `Head` registry, which is per document — and a tree mounted outside `body` outlives the
 *   cleanup above, so its tags reached a later file's hydrated head;
 * - spies, fake timers and stubbed globals a file did not undo.
 *
 * Each item is here because a file failed without it, found by running with the files in a shuffled
 * order, or by a review that planted two files in one worker.
 */
/**
 * The diagnostics sink this file found, put back when it ends.
 *
 * Not cleared: a fresh environment HAS one — in development the core loads `@ramonda/devtools`, which
 * installs its hub — and only the first file in a worker would ever get it, because the module that
 * installs it is not loaded twice. Files install collectors of their own and some end by writing
 * `undefined`; either way the next file met that instead of the hub.
 */
let sinkAtStart: typeof globalThis.__RAMONDA_DIAGNOSTICS__;
beforeAll(async () => {
  /**
   * Awaited first, so what is read is the hub and not the moment before it. The core starts this
   * import when it loads and does not wait for it. Measured locally the hub was always there by now —
   * 266 files of 266, three runs — but a cold runner is slower, and the first file to read too early
   * would put back `undefined` over it for every file after it in that worker. Already loaded, it is
   * a cache hit. Only where the core loads it: a production run has no hub, and must not be given one.
   */
  if (__DEV__) await import("@ramonda/devtools");
  sinkAtStart = globalThis.__RAMONDA_DIAGNOSTICS__;

  /**
   * No devtools panel in any file. The core appends one once per worker, when it loads, so after the
   * rebuild in `afterAll` only the first file in a worker had it — two environments, chosen by
   * scheduling. Putting it back for every file is what a fresh environment did, and measured, it
   * costs ~23 s of CPU per run, half the run, for a panel no test here reads: the files that test the
   * panel are in the isolated project. So every file goes without, including the first; the core's
   * append runs on `whenDefined`, which settled before the import above did. Only in the shared
   * project: an isolated file has a fresh environment, and the panel's own tests are there.
   */
  if (__DEV__ && process.env.RAMONDA_SHARED_ENVIRONMENT === "1") {
    await customElements.whenDefined("ramonda-devtools");
    for (const panel of document.querySelectorAll("ramonda-devtools")) panel.remove();
  }
});

afterAll(() => {
  // Globals first: a file may have stubbed `document` itself, and the cleanup below is for the real one.
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  // A file may also have removed `body`, or the whole `<html>`, so the tree is rebuilt rather than emptied.
  // What is IN the body — handing over `body` itself removes it, and a panel being disconnected reads it.
  // In a `try`: the core catches a throwing `@destroyed`, but if anything here ever throws, the resets
  // below must still run, or the next file inherits all of it. The throw still fails this file.
  try {
    if (document.body) unmountChildrenNodes([...document.body.childNodes]);
  } finally {
    resetEverythingElse();
  }
});

function resetEverythingElse(): void {
  // A registry keyed by the document, which is the same document now. Dropping it stops what is already
  // registered from writing into the next file's page; it does not stop the tree. Before the `<html>`
  // attributes go: dropping it puts back the `lang` a `Head` replaced.
  //
  // NOT covered, and known: a tree mounted into a container that was never put in `body` is still
  // alive, and a timer it armed can fire during a later file and commit there. So can an `AsyncLoad`
  // import still in flight, which fills the module cache after `__resetLazyCache` emptied it. Nothing lists such
  // trees, and catching every timer would mean wrapping the globals the code under test uses. Not
  // seen in 90 shuffled runs; if a file ever fails only after another, look here first.
  resetHeadRegistry();

  const html = document.documentElement ?? document.appendChild(document.createElement("html"));
  for (const name of html.getAttributeNames()) html.removeAttribute(name);
  html.replaceChildren(document.createElement("head"), document.createElement("body"));

  // What a fresh module graph started empty: "reported once" is per file again.
  resetComponentMarkers();
  resetDiagnostics();
  resetFaults();
  resetPortalTargets();
  rendersForVisitors(false);
  resetTimerGuard();
  __resetLazyCache();
  globalThis.__RAMONDA_DIAGNOSTICS__ = sinkAtStart;
}

/**
 * The component whose markup this node is part of, typed.
 *
 * A component owns a RANGE of nodes, so there is no node to hang a back-reference off: the answer
 * comes from the child record — see `componentAt`.
 * It THROWS rather than returning `undefined`, because a test asking this has already decided a
 * component is there and a `!` on the answer would only move the failure somewhere less useful.
 */
export function instanceOf<T>(node: Node | null | undefined): T {
  if (!node) throw new Error("[test] instanceOf was given no node");
  const found = componentAt(node);
  if (!found) throw new Error("[test] no component owns this node");
  return found as unknown as T;
}

/**
 * A class with no name, built through a factory so `name` is genuinely `""`.
 *
 * An inline `const X = class {}` INFERS a name from the variable, so the case has to be built
 * behind a call. Two more things a caller would otherwise rediscover:
 *
 * - the constraint is a CLASS rather than `typeof Component` or `typeof Hook`. An anonymous
 *   subclass's constructor takes its props concretely while those are generic in them, and the two
 *   construct signatures are not assignable — `TS2419`. It is generic so the CONCRETE class comes
 *   back, which is what JSX will accept as a tag.
 * - a class expression with a DECORATED member is named by the transpiler: esbuild lowers it into a
 *   temporary and the temporary's name (`_b`) becomes the class's. So this cannot build a nameless
 *   class that uses `@state` or `@mounted`; only decorator-free ones stay empty.
 *
 * What it is for is in `__tests__/AComponentWithNoName.test.tsx`.
 */
export function unnamed<T extends abstract new (...args: never[]) => unknown>(make: () => T): T {
  return make();
}

/**
 * The components of a given class name under `root`, outermost first.
 *
 * What `[data-ramonda="Child"]` used to find. That attribute was a DEV marker on the host element,
 * and there is no host element — so the question moves to the record, which is where the answer
 * always really was. It also finds a component that renders NOTHING, which a selector never could.
 */
export function findAll<T>(root: Node, name: string): T[] {
  return componentsIn(root).filter((c) => c.constructor.name === name) as unknown as T[];
}

/**
 * A component's own record entry: the nodes it owns and the entries inside it.
 *
 * The internals, deliberately — a test that asks this is asking about the reconciler's bookkeeping
 * rather than about a page, and there is no public way to see a region because nothing outside the
 * diff has any business with one.
 */
export function regionOf(instance: object): ComponentRegion | undefined {
  return (instance as unknown as { [COMPONENT_RUNTIME]: { region?: ComponentRegion } })[COMPONENT_RUNTIME].region;
}

/** The one component of that name, and a failure when there is not exactly one. */
export function findOne<T>(root: Node, name: string): T {
  const found = findAll<T>(root, name);
  if (found.length !== 1) throw new Error(`[test] expected one <${name} />, found ${found.length}`);
  return found[0];
}

/**
 * What the SERVER would have served for a tree rendered on the client.
 *
 * `getDOM` renders on the client, and a client render writes no markers: a component's range is
 * known from the record there, so there is nothing to say in the markup. `markComponents` is the one
 * pass that adds what a hydrating client reads — the comment pair around each component's nodes,
 * with its state blob on the opening one.
 *
 * `state: false` writes the pair WITHOUT the blob, and it is not a convenience. A test about node
 * ADOPTION wants the server's nodes and the client's own initial state: a list's identity is the item
 * OBJECT, and a blob is a JSON round trip, so restoring it hands the client copies and every row
 * looks new. Those tests were written before any blob existed and they still ask the same question;
 * the ones about state transfer say so by leaving this alone.
 */
export function servedMarkup(container: HTMLElement, options?: { state?: boolean }): string {
  markComponents(container);
  if (options?.state === false) {
    const walk = (node: Node): void => {
      if (node.nodeType === 8) {
        const comment = node as Comment;
        const at = comment.data.indexOf(" ");
        if (comment.data.startsWith("c") && at !== -1) comment.data = comment.data.slice(0, at);
      }
      node.childNodes.forEach(walk);
    };
    walk(container);
  }
  return container.innerHTML;
}

/**
 * Mounted as `renderToString` mounts: on the server, where the serializer runs — and where alone the record of
 * what each serialized field held as constructed is taken. The root mount reads the side synchronously, inside
 * `getDOM` before its first await, so the side is put back right after.
 */
export async function getDOMOnServer<T = any>(component: ComponentChild) {
  setRenderEnv("server");
  try {
    return getDOM<T>(component);
  } finally {
    setRenderEnv("client");
  }
}

export async function getDOM<T = any>(component: ComponentChild) {
  const user = userEvent.setup();
  const div = document.createElement("div");
  div.setAttribute("id", `app-${++containerSeq}`);
  document.body.appendChild(div);
  liveContainers.add(div);

  bootstrap(component, div);
  await Promise.resolve();

  /**
   * The outermost component in this container — the root the test just mounted.
   *
   * Asked of the container's own record rather than by walking the DOM for a back-reference: a
   * component owns a RANGE of nodes and has none of its own to park a pointer on. `componentAt`
   * answers "which component is this node in", so the container's first node is what to ask about,
   * and the root is the only component whose range covers it from here.
   */
  const findInstance = (node: Node): unknown => componentAt(node) ?? null;

  const instance = findInstance(div) as T;

  return {
    container: div,
    user,
    instance,
    /**
     * Commits every pending render, @mounted and effect.
     *
     * It used to be `() => Promise.resolve()` — one microtask turn — and that
     * left the COUNT to the caller. Measured: a plain state write needs one
     * `await settle()`, but a cascade (an @updated writing state that its own
     * render reads) needs two, and a deeper one needs three. Nothing said which
     * you were in, so tests were written with an extra await "to be safe" and
     * the ones with too few read stale DOM.
     *
     * Now it drains until both queues are empty, so one call is always enough
     * and the number is never a question. Still a promise, because every caller
     * awaits it and there is no reason to make them stop.
     */
    settle: () => {
      flushSync();
      return Promise.resolve();
    },
    // Idempotent: teardown deregisters, so calling this and then letting
    // afterEach run does not unmount twice.
    unmount: () => {
      teardown(div);
    },

    [Symbol.dispose]() {
      this.unmount();
    },
  };
}

export function changeInitialUrlPath(pathname: string) {
  Object.defineProperty(window, "location", {
    value: { pathname: pathname },
    writable: true,
  });
}

export function restoreWindowObjectChanges() {
  Object.keys(window).forEach((key) => {
    if (!(key in originalWindow)) {
      Reflect.deleteProperty(window, key);
    }
  });

  Object.assign(window, originalWindow);
}

/**
 * This file is the framework's OWN harness. The one for applications is
 * `@ramonda/testing-library` — `render`, `renderHook`, `act`, `fireEvent`,
 * automatic cleanup, and every query re-exported from `@testing-library/dom`.
 *
 * **Why they are not the same file.** That package depends on `@ramonda/core`.
 * Core's tests depending on it back would be a dependency cycle: pnpm would
 * resolve it, and `turbo run build` — whose `^build` follows devDependencies too
 * — would refuse it. A framework whose own tests ran on its published testing
 * library would have the same cycle to answer for.
 *
 * So this stays, deliberately small, and the two share what actually matters:
 * `flushSync` from `src/testing.ts`, which is the seam the package sits on. The
 * commit semantics a test sees are therefore the same on both sides, and the
 * part most likely to drift cannot.
 */

// RMD020 renders every component twice in a development build to catch values built
// in place. These suites deliberately log from `render()` to observe render ORDER —
// which is exactly the impurity the check reports — so a doubled render would double
// those logs and break assertions that count them. Off here; the RMD020 tests turn
// it back on for themselves.
configureDev({ strictRender: false });
