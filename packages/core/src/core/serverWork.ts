import type { PostCommitWork } from "./commit";
import type { BaseComponent } from "../types/vdom";
import type { Page } from "./page";
import { COMPONENT_RUNTIME } from "./runtime";

/**
 * Async work a server render must wait for before serializing.
 *
 * `@mounted` is where an app fetches — that is what the lifecycle is for, and it
 * runs on the server precisely so the data is in the HTML. But `renderToString`
 * used to await only microtasks (`flushTaskQueue`), so anything taking a real
 * round trip — an `import()`, a `fetch` — was still in flight when the markup was
 * serialized. Measured: an `AsyncLoad` whose lazy resolved on a macrotask
 * produced the loading fallback in the HTML, not the content.
 *
 * ## The collector, and why it is not a module-level array
 *
 * A module-level list would be shared by every concurrent request, so one render
 * would wait on — or serialize — another's work. Instead each render gets its own
 * `ServerWork` object, and every component records the one it belongs to.
 *
 * How a component finds it is exactly how it finds its `env` (see renderEnv.ts),
 * and for the same reasons:
 *
 * 1. A component **inherits** the collector from its parent.
 * 2. Only a ROOT mount reads the module-level `current`, and a root mount is
 *    fully synchronous — `renderToString` sets it, mounts, and clears it before
 *    its first `await`. No other render can run inside that window.
 *
 * That second point is what makes this safe for several top-level components in
 * one render, and for components created *later*, during the drain: they inherit
 * from a parent that already has the collector, long after the flag is clear.
 */
export interface ServerWork {
  /** The page this render is, when it has one of its own — see {@link Page}. */
  page?: Page;
  pending: { of: BaseComponent; result: Promise<unknown> }[];
  /**
   * Set once the render that owns this collector has finished — serialized, or
   * given up.
   *
   * Without it, work already in flight when the render ended kept going, and
   * every promise that landed wrote state and scheduled another render into a
   * tree nobody would ever serialize. Measured on the waterfall case, which
   * throws after 10 rounds: **48 mounts started and 74 renders happened after
   * the throw**, and they only stopped because the process did. On a server that
   * is one runaway tree per failed request — CPU, memory and outbound calls,
   * unbounded.
   */
  done: boolean;
  /**
   * Set when something in the tree asked, during this server render, to redirect
   * the request elsewhere — a route guard sending an unauthenticated visitor to
   * `/login`, say. `renderToString` turns a set value into a thrown `ServerRedirect`
   * instead of returning markup, so the Node layer can answer with a 302 and the
   * browser actually navigates (rather than being handed a page for the wrong URL,
   * which would then snap back on hydration). First writer wins — see
   * `captureServerRedirect`. `undefined` means "render the page normally".
   */
  redirect?: string;
  /**
   * What may be missing from the page: one question for each component that can show its own failure, and for each
   * that rejected. Asked once the page is final, and of the components still on it.
   */
  questions: { of: BaseComponent; ask: () => unknown }[];
}

let current: ServerWork | undefined;
/** The component whose mount is running, on the server. */
let mounting: BaseComponent | undefined;

export function getServerWorkCollector(): ServerWork | undefined {
  return current;
}

export function setServerWorkCollector(collector: ServerWork | undefined): void {
  current = collector;
}

export function createServerWork(): ServerWork {
  return { pending: [], done: false, questions: [] };
}

/**
 * Closes the collector. Everything still in flight is abandoned rather than
 * awaited: its result cannot reach the HTML, which has already been produced.
 */
export function finishServerWork(collector: ServerWork | undefined): void {
  if (collector) collector.done = true;
}

/** Records a promise on the collector this component belongs to, if any. */
export function addServerWork(collector: ServerWork | undefined, of: BaseComponent, result: Promise<unknown>): void {
  if (!collector) return;
  // Over already, so only a promise that is running is listened to. A query builder's `then` would send the query.
  if (collector.done && !(result instanceof Promise)) return;
  // Made a promise ONCE: each `then` of a query builder sends its query again.
  const heard = Promise.resolve(result);
  // A render that fails or redirects never looks at the rest of its work, and a rejection nobody hears ends the
  // process. What the render does wait for is heard there.
  heard.catch(() => {});
  if (!collector.done) collector.pending.push({ of, result: heard });
}

/**
 * Everything registered since the last call, and empties the list.
 *
 * Draining rather than reading, because the loop awaits a batch and then looks
 * again: work started BY that batch has to be a new round, not a re-await of
 * promises that already settled.
 */
export function takeServerWork(collector: ServerWork | undefined): ServerWork["pending"] {
  if (!collector || collector.pending.length === 0) return [];
  return collector.pending.splice(0, collector.pending.length);
}

/** A value that can be awaited — anything with a `then`. */
export function isThenable(value: unknown): value is Promise<unknown> {
  return typeof value === "object" && value !== null && typeof (value as Promise<unknown>).then === "function";
}

/** Runs a mount with its render's collector in reach, for what the mount registers. */
export function withServerWork(collector: ServerWork, of: BaseComponent, mount: PostCommitWork): unknown {
  const previous = current;
  const previousMount = mounting;
  current = collector;
  mounting = of;
  try {
    return mount(of[COMPONENT_RUNTIME].env, of);
  } finally {
    current = previous;
    mounting = previousMount;
  }
}

/** Registers a question of the component whose mount is running. */
export function askOfTheMounting(ask: () => unknown): void {
  if (mounting) current?.questions.push({ of: mounting, ask });
}

/** What the page lacks, as an `Error`, or `undefined` for a page that has all its data. */
export function failureOf(collector: ServerWork): Error | undefined {
  for (const { of, ask } of collector.questions) {
    if (of[COMPONENT_RUNTIME].isDestroyed) continue;
    const failure = ask();
    // `false` is what `this.failed && "…"` answers when all is well.
    if (failure === undefined || failure === null || failure === false) continue;
    return failure instanceof Error ? failure : new Error(String(failure), { cause: failure });
  }
  return undefined;
}
