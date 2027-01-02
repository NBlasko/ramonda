import { mountRoot, isRegion, isComponentRegion, flattenEntries } from "../core/DiffAndMerge";
import type { ComponentRegion, EnhancedChildNode, RecordEntry } from "../types/vdom";
import { ServerRedirect } from "./serverRedirect";
import { escapeText } from "./escape";
import { swapAnswers } from "../core/errorHandler";
import { isOutside, type Page, setEnteredPage } from "../core/page";
import { getRenderEnv, setRenderEnv } from "../core/renderEnv";
import { flushTaskQueue, swapTasks } from "../core/Task";
import { serializeComponentToBlob } from "./serialize";
import { PORTAL_ATTR, REQUEST_ATTR, CHILD_RECORD } from "../helpers/constants";
import { blockCloseOf } from "../core/DiffAndMerge";
import { componentOpen, componentClose } from "../core/componentMarker";
import { anchorId, isCloseAnchor, isOpenAnchor } from "../core/childrenRegion";
import {
  collectPortalTargets,
  portalTargetContainers,
  resetPortalTargets,
  swapPortalTargets,
} from "../base/portalTarget";
import { flushPostCommit, swapCommitWork } from "../core/commit";
import { resetHeadRegistry, rootAttributes, swapDirtyHeads } from "../base/Head";
import {
  createServerWork,
  failureOf,
  finishServerWork,
  getServerWorkCollector,
  setServerWorkCollector,
  takeServerWork,
  type ServerWork,
} from "../core/serverWork";
import type { ComponentChild } from "../types/vdom";
import {
  collectExposedRequest,
  createRequestScope,
  getBuildRead,
  getUnclearRead,
  rendersForVisitors,
  RequestReadDuringBuild,
  setRequestScope,
  startBaking,
} from "./requestContext";
import type { RequestKey } from "./requestContext";

/** What `createRequestScope` hands back — opaque here; only requestContext.ts reads inside it. */
type RequestScopeHandle = ReturnType<typeof createRequestScope> | undefined;

/**
 * How many times a server render will wait for async work before giving up.
 *
 * Deliberately small, and much smaller than the render-loop bounds elsewhere in
 * the framework, because these are **network round trips** rather than renders.
 * A page needing ten sequential ones has a waterfall — one fetch whose result
 * decides the next — and that is a problem to surface, not one to absorb into a
 * response time nobody can explain.
 */
const MAX_SERVER_ROUNDS = 10;

/**
 * Waits for everything the render started, and for everything THAT starts.
 *
 * One pass is not enough: a resolved fetch writes state, which schedules a
 * render, which builds components, whose `@mounted`s fetch again. So it alternates
 * — settle the renders already scheduled, take whatever async work they queued,
 * await it, commit — until a round produces nothing new.
 *
 * `allSettled`, not `all`: a failed fetch is one component's problem to render,
 * and must not cost the page. The rejection still surfaces wherever the app
 * awaited it, and `errorFallback`-style UI renders on the next round.
 */
async function drainServerWork(work: ServerWork, page: RenderingPage | undefined): Promise<void> {
  for (let round = 0; round < MAX_SERVER_ROUNDS; round++) {
    // Renders scheduled by the last batch, and the mounts they queue — which is
    // where the next round's work gets registered.
    await flushTaskQueue(page);

    // A guard already decided this request is going elsewhere; the page about to
    // be built will be thrown away for a 302, so stop draining work for it.
    if (work.redirect !== undefined) return;
    page?.throwIfFailed();

    const pending = takeServerWork(work);
    if (pending.length === 0) return;

    const all = Promise.allSettled(pending.map(({ result }) => result));
    // A page that has failed has nothing to wait for, and one of these may never answer.
    const settled = page ? await Promise.race([all, page.hasFailed]) : await all;
    if (settled === undefined) continue;
    settled.forEach((outcome, at) => {
      if (outcome.status === "fulfilled") return;
      const failure = outcome.reason ?? new Error("An async lifecycle rejected without a reason");
      work.questions.push({ of: pending[at].of, ask: () => failure });
    });
    if (page) page.enter(flushPostCommit);
    else flushPostCommit();
  }

  throw new Error(
    `[Ramonda] renderToString gave up after ${MAX_SERVER_ROUNDS} rounds of async work: ` +
      `every time it waited, the result started more. That is a fetch waterfall — a request whose ` +
      `response decides the next — and it has to be flattened in the app, because the server cannot ` +
      `know how deep it goes. Load what a page needs in one place and pass it down, rather than ` +
      `letting each component fetch what the one above it just learned.`,
  );
}

/**
 * Wraps every component's nodes in the marker pair a hydrating client reads, blob included.
 *
 * Walks the CHILD RECORD, not the DOM, because the record is the only thing that knows a component
 * is here: it may own two nodes, or none, and neither is visible in the markup. A node with a record
 * of its own is recursed into, and one without cannot contain a component at all — that is what
 * `HAS_REGION` guarantees.
 *
 * Exported because a test that wants "what the server would have served" needs this exact pass
 * over a tree it built on the client — there is no way to fake it by hand any more, and a
 * hand-rolled version would be a second implementation of the one thing hydration reads.
 *
 * Backwards, carrying the node to insert before. That is the same shape the reorder pass has, and
 * for the same reason: the position of a block is known from what FOLLOWS it, and an empty
 * component — no nodes at all — has nothing of its own to be placed relative to. Its two markers
 * then land adjacent at exactly the right spot, which is what tells the client the component was
 * there and rendered nothing.
 */
export function markComponents(node: Node): void {
  /**
   * A `ChildrenRegion`'s block, found where it publishes itself: on its own opening anchor.
   *
   * Its record belongs to the region rather than to the element it writes into — a portal shares its
   * target with the shell and with every other portal — so the walk below cannot reach the components
   * inside it. Without this a portalled component has no marker, and a hydrating client builds a
   * second copy of the whole block beside the server's.
   *
   * Read off the anchor rather than from a registry of live regions. The registry was only emptied by
   * `dispose`, and nothing disposes a server render's tree, so it grew by one per portal per request
   * for the life of the process — and this pass rebuilt the whole of it once per DOM node.
   */
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType !== 8) continue;
    const block = (child as EnhancedChildNode)[CHILD_RECORD];
    if (block === undefined) continue;
    markEntries(block, node, blockCloseOf(child) ?? null);
  }

  const record = (node as EnhancedChildNode)[CHILD_RECORD];
  if (record === undefined) {
    for (const child of Array.from(node.childNodes)) markComponents(child);
    return;
  }
  markEntries(record, node, afterOwnNodes(node, record));
}

/**
 * Where this element's OWN markup ends — which is not the end of the element.
 *
 * The pass walks backwards, and a component whose nodes are last in the record had its closing
 * marker put at the end of the PARENT. That is the same node only while the element holds nothing
 * else, and it may host a block it does not own: a `Portal` aimed at a node in the owner's own
 * render, or the `Head` hook's tags in a head that also holds the shell's.
 *
 * Measured on a `<section>` that rendered one component and hosted an inline portal:
 * `<!--c1--><b id="own">own</b><!--rN--><!--c0-->…<!--/c0--><!--/rN--><!--/c1-->` — the component's
 * range swallowed the whole block, so a hydrating client would read the portal's content as that
 * component's own and take it apart.
 *
 * The record knows what this element's nodes are, so the node AFTER the last of them is the answer.
 * With no nodes at all, everything in the parent belongs to something else and the markers go in
 * front of all of it.
 */
function afterOwnNodes(parent: Node, record: RecordEntry[]): ChildNode | null {
  const own: ChildNode[] = [];
  flattenEntries(record, own);
  const last = own[own.length - 1];
  return last !== undefined ? last.nextSibling : parent.firstChild;
}

/**
 * Components already marked in this render, so the pass can be run more than once.
 *
 * It has to be: `renderToString` marks the body, `collectHead` marks the head, and a portal's block
 * may be reached from either — and a second visit would INSERT A SECOND PAIR, which reads to a
 * hydrating client as a component inside a component. Held per region object rather than per record,
 * because the record array is replaced on every reconcile while the region is the same thing
 * throughout.
 */
const markedRegions = new WeakSet<ComponentRegion>();

/**
 * The number on the next marker, counted PER PAGE rather than from a process-wide id.
 *
 * A build has to be repeatable: the same source and the same data must produce the same bytes, or
 * every deploy is a diff nobody can review. Minting these from `createId()` made the second build of
 * a page differ from the first in every marker — measured, and caught by the prerender loop's own
 * determinism test.
 *
 * Nothing matches on the number. It is for a person reading the served HTML, which is exactly why it
 * should read `c0`, `c1`, `c2` down the page instead of wherever the process counter happened to be.
 */
let nextMarker = 0;

function swapMarker(next = 0): number {
  const before = nextMarker;
  nextMarker = next;
  return before;
}

/** Starts the numbering over, once per page. Called beside the other per-render resets. */
export function resetComponentMarkers(): void {
  nextMarker = 0;
}

function markEntries(entries: RecordEntry[], parent: Node, before: ChildNode | null): ChildNode | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];

    if (!isRegion(entry)) {
      markComponents(entry);
      before = entry;
      continue;
    }

    if (!isComponentRegion(entry)) {
      // A list owns no marker of its own: its rows are components or plain nodes, and the client
      // rebuilds the list's own identity from `list()` rather than from the markup.
      const first = markEntries(entry.entries, parent, before);
      if (first !== null) before = first;
      continue;
    }

    if (markedRegions.has(entry)) {
      const first = markEntries(entry.entries, parent, before);
      if (first !== null) before = first;
      continue;
    }
    markedRegions.add(entry);

    // Nothing at all when nothing has moved off its initial value: an empty tree of shells is
    // around 90 bytes per component that the client would read and then do nothing with.
    const blob = serializeComponentToBlob(entry.instance);
    const id = nextMarker++;

    const close = document.createComment(componentClose(id));
    parent.insertBefore(close, before);

    const firstInside = markEntries(entry.entries, parent, close);

    const open = document.createComment(componentOpen(id, blob));
    parent.insertBefore(open, firstInside ?? close);
    before = open;
  }

  return before;
}

/**
 * Renders an app to an HTML string on the server (under a DOM shim). Runs
 * `server` + `shared` lifecycle (skips `client`), never runs effects, drains
 * pending updates, then stamps each carrier with its state blob so the client
 * can restore it via `hydrateRoot`.
 *
 * The returned markup has NO inter-node whitespace (built via createElement),
 * which is what keeps hydration's position matching aligned.
 *
 * It does NOT preserve text-node boundaries — `<span>Hello {name}!</span>` is
 * three text nodes here but serializes to one run of characters, and parsing it
 * back yields a single node. Rather than spend bytes on a separator comment per
 * boundary, hydration splits the run apart again; see hydrateText.
 */
/** Per-request data for a server render, so `requestContext()` returns real values. */
export interface ServerRequestInit {
  /** The request URL — also what the router reads as the current page. */
  url: URL;
  /** Request cookies. */
  cookies?: Map<string, string>;
  /** Request headers. */
  headers?: Headers;
  /**
   * Pre-resolved per-request values — e.g. the signed-in user — keyed by the `requestKey` ITSELF.
   *
   * Not by its label, and the difference is the whole point. A label is a string the server writes
   * and the app writes again, separately, with nothing relating the two: measured, seeding
   * `"currentUsr"` against a key declared `"currentUser"` renders `undefined` into the page on the
   * SERVER, with no diagnostic anywhere — the read is legitimately allowed to find nothing, because
   * an anonymous visitor has no user, so nothing can tell the two apart. Naming the key removes the
   * category.
   *
   * It is also what tells the serializer that a value may travel: `exposeToClient` is read from the
   * key handed in here, so a page exposes what it was given rather than what some module happened to
   * have declared by then.
   *
   * **An iterable of pairs rather than a `Map`, and that is not cosmetic.** A real request seeds
   * several keys of different types at once, and `new Map([[user, …], [seats, 3]])` does not
   * type-check: the constructor infers `K` and `V` from the first entry and then refuses the rest.
   * An array literal is contextually typed entry by entry, so the natural spelling works — and a
   * `Map` still assigns when it is annotated, since a `Map` is an iterable of its pairs.
   *
   * One limit, stated rather than worked around: the entries are heterogeneous, so TypeScript
   * checks that each one IS a key but cannot tie each value to its own key's type.
   * `seedRequest(key, value)` does, and is the door for anything resolved once the render is under
   * way.
   */
  values?: Iterable<readonly [RequestKey<unknown>, unknown]>;
}

export interface RenderPageOptions {
  /** When present, this render is per-request: `requestContext()` reads return these values. */
  request?: ServerRequestInit;
}

export async function renderToString(vnode: ComponentChild, opts?: RenderPageOptions): Promise<string> {
  return (await renderMarkup(vnode, opts)).html;
}

/** The markup, and the first piece of the page's async work that failed. */
async function renderMarkup(
  vnode: ComponentChild,
  opts?: RenderPageOptions,
  page?: RenderingPage,
): Promise<{ html: string; failed: Error | undefined }> {
  const inside = <T>(work: () => T): T => (page ? page.enter(work) : work());

  // One page, one numbering. Every render of a page goes through here, and the head and the portal
  // targets are marked afterwards from the same counter — so a marker's number is where it sits in
  // the page rather than where the process happened to be.
  inside(resetComponentMarkers);

  const container = inside(() => document.createElement("div"));

  // The module-level env is only live across this synchronous mount — no await
  // in between, so no other render can observe or clobber it. Every component
  // created here records "server" on its own runtime and passes it to its
  // children, so the updates drained below stay on the server side even though
  // the flag is already back to "client". See renderEnv.ts.
  // One collector per render, reached by every component in it through the same
  // inheritance `env` uses. Not a module-level list: two concurrent requests
  // must not wait on — or serialize — each other's work. See core/serverWork.ts.
  const work = createServerWork();
  work.page = page;
  if (page) page.work = work;

  // A per-request render (`opts.request`) makes `requestContext()` return real values. Set
  // ONLY for the synchronous section — the same window, and the same concurrency reasoning, as
  // `renderEnv`: two concurrent requests must not share it across an `await`. So the rule is
  // read `requestContext()` SYNCHRONOUSLY (in render / @created / before the first `await` in an
  // @mounted) — after a yield the scope is already cleared. `renderStatic` passes no `opts` and
  // manages its own build-mode scope (kept live across the sequential build), so this leaves it
  // untouched.
  const request = opts?.request;
  const requestScope = request
    ? createRequestScope({
        mode: "server",
        url: request.url,
        cookies: request.cookies,
        headers: request.headers,
        values: request.values,
      })
    : undefined;

  inside(() => {
    // Put back as they were: this may be a page asked for from inside another one's `@mounted`.
    const env = getRenderEnv();
    const collector = getServerWorkCollector();
    if (requestScope) setRequestScope(requestScope);
    setRenderEnv("server");
    setServerWorkCollector(work);
    try {
      mountRoot(vnode, container);
      // Inside the server env, and before the task drain: a server @mounted may
      // write state, and those updates must be drained before serializing — which
      // is exactly what flushTaskQueue below is for.
      flushPostCommit();
    } finally {
      setRenderEnv(env);
      setServerWorkCollector(collector);
      if (request) setRequestScope(undefined);
    }
  });

  try {
    await drainServerWork(work, page);
  } finally {
    // Whether it drained or gave up: this render is over, so anything still in
    // flight must not schedule renders into a tree that will never be served.
    finishServerWork(work);
  }

  // A guard asked to send the request elsewhere. The markup built above is for the
  // wrong URL, so it is discarded: throw instead of returning it, and let the
  // server boundary translate that into a redirect response. See serverRedirect.ts.
  if (work.redirect !== undefined) {
    throw new ServerRedirect(work.redirect);
  }

  return inside(() => {
    markComponents(container);
    stampExposedRequest(container, requestScope);
    return { html: container.innerHTML, failed: failureOf(work) };
  });
}

/**
 * Puts the values the server chose to EXPOSE on the root element, so the browser can read them
 * back through `requestContext()`. One blob per page — a request is one thing, not a per-component
 * one — and it carries only keys declared with `exposeToClient`. Nothing is written when nothing
 * opted in, which is the default.
 *
 * It rides an attribute for the same reason the state blob does: attribute serialization escapes
 * the value, so there is no way for the content to break out into markup.
 */
function stampExposedRequest(container: HTMLElement, scope: RequestScopeHandle): void {
  const exposed = collectExposedRequest(scope);
  if (!exposed) return;
  container.firstElementChild?.setAttribute(REQUEST_ATTR, JSON.stringify(exposed));
}

/** The outcome of a static (build-time) render: markup to bake, or the reason it can't be. */
export interface StaticRender {
  /** The baked HTML — present only when the route read nothing per-request. */
  html?: string;
  /**
   * The `<title>` and the serialized `<meta>` / `<link>` this route's `Head` set, the
   * same two `renderPage` returns — and absent for the same reason `html` is, because
   * a route that cannot be baked has nothing to bake.
   *
   * A static page is the one that needs them MOST. Nothing runs on a crawler that
   * does not execute JavaScript, so what is baked into the file is the whole of what
   * it sees — and a build that dropped the head shipped exactly the pages whose
   * titles and descriptions matter with none of either.
   */
  title?: string;
  head?: string;
  /** `<html lang>`, `<html dir>` and `<html data-*>`, as `renderPage` returns them. */
  lang?: string;
  dir?: string;
  data?: Record<string, string>;
  /**
   * Set when the render touched per-request data (a cookie, a header, a seeded value), naming
   * the field. The route CANNOT be prerendered — bake it and one visitor's data would be served
   * to everyone — so the build must fail or fall the route back to per-request rendering.
   */
  blockedBy?: string;
  /**
   * Set when data the page loads did not arrive: a `Query` that failed, a `@mounted` that rejected, an
   * `ErrorBoundary` that shows its fallback, or a component that said so with `reportServerFailure` — the first of them. `html` is there too and shows what the page shows then. It is right for the visitor who waits for
   * it and wrong to keep, so a build stops and the ISR cache does not store it.
   */
  failed?: Error;
  /**
   * What each named portal target collected, the same map `renderPage` returns — and absent for
   * the same reason `html` is.
   *
   * It was missing, and only a real static build could show it: a baked page dropped every named
   * portal block, so the file looked correct and the client built the modal a SECOND time on
   * hydration because there was no container to adopt.
   */
  portals?: Record<string, string>;
}

/**
 * Renders a route at BUILD time with the request context POISONED: any per-request read is
 * recorded (and throws), so the result reports `blockedBy` instead of markup. This is what
 * PROVES a baked page holds no per-request data.
 *
 * It keeps the poisoned scope live across the whole render — including the async drain — which is
 * safe because the scope is this page's own, see {@link RenderingPage}. Point `url` at the
 * path being baked (it stays readable — the URL is the page identity, not per-request data).
 */
export function renderStatic(vnode: ComponentChild, url: URL): Promise<StaticRender> {
  return asPage((page) => bake(vnode, url, page));
}

async function bake(vnode: ComponentChild, url: URL, page: RenderingPage): Promise<StaticRender> {
  const scope = createRequestScope({ mode: "build", url });
  const stopBaking = startBaking(scope);
  // In place for every piece of this page's work, and not for its mount alone: a part built after the data is baked too.
  page.enter(() => setRequestScope(scope));
  try {
    const { html, failed } = await renderMarkup(vnode, undefined, page);
    // A read inside an async @mounted throws into the drain's allSettled and is swallowed, so the
    // recorded field — not the throw — is the authority here.
    const blockedBy = getBuildRead(scope);
    if (blockedBy !== undefined) return { blockedBy };
    const missing = failed ?? getUnclearRead(scope);
    return page.enter(() => ({
      html,
      ...collectHead(),
      portals: collectPortals(),
      ...(missing && { failed: missing }),
    }));
  } catch (e) {
    // A synchronous read (render / @created / sync @mounted) throws straight out.
    if (e instanceof RequestReadDuringBuild) return { blockedBy: e.field };
    throw e; // a ServerRedirect or a genuine error is the caller's to handle.
  } finally {
    stopBaking();
  }
}

/** What one page's render produced: its body, and the head that goes with it. */
export interface RenderedPage {
  /** The app's markup, exactly what `renderToString` returns. */
  body: string;
  /** The `<title>` text. Empty when no `Head` hook set one. */
  title: string;
  /** Serialized `<meta>` / `<link>` tags, ready to drop into a `<head>`. */
  head: string;
  /**
   * `<html lang>`, when a `Head` in the tree set one. Absent when none did — the shell's own value
   * stands, which is why it is not a default here.
   */
  lang?: string;
  /** `<html dir>`, by the same rule. */
  dir?: string;
  /** `<html data-*>` by the same rule, keyed as `Head`'s `data` names them: `{ theme: "dark" }`. */
  data?: Record<string, string>;
  /**
   * What each NAMED portal target collected, by name — the blocks belonging in a
   * container outside the app's root.
   *
   * Separate from `head` because they land somewhere else and the document
   * builder has to know which is which. `renderDocument` emits a container per
   * entry; a hand-rolled shell places them itself.
   */
  portals: Record<string, string>;
  /** Set when data the page loads did not arrive, as in {@link StaticRender}: do not keep such a page. */
  failed?: Error;
}

/**
 * Renders one page: the body, plus whatever the tree's `Head` hooks put in the
 * document head.
 *
 * This is the entry point a static build wants. `renderToString` returns the app
 * markup alone, which is enough to hydrate but not enough to *rank* — a set of
 * pages sharing one title and no description competes with itself in search, and
 * the crawlers that do not run JavaScript (which is most of them, including the
 * ones feeding AI assistants) see only what is in the served HTML.
 *
 * **The head is reset on both sides of the render, and they do different jobs.**
 * `Head` writes into the real `document.head`, and a build loop renders many
 * pages into one DOM, so something has to keep page two from inheriting page
 * one's tags.
 *
 * - The reset **after** is what does that in a `renderPage` loop.
 * - The reset **before** makes one call independent of everything else that has
 *   touched the head. Measured: a bare `renderToString` leaves its tags behind
 *   (it has no reset of its own), so a `renderToString` followed by a
 *   `renderPage` would otherwise ship the first page's description on the second.
 *
 * A render that **throws** needs neither, which was worth measuring rather than
 * assuming: the failed-build teardown runs the tree's `@destroyed` callbacks, and
 * `Head`'s removes its own tags — so after a thrown render the head is already
 * empty and the title already restored. An earlier version of this comment
 * claimed the before-reset was what covered that case. It is not.
 */
export async function renderPage(vnode: ComponentChild, opts?: RenderPageOptions): Promise<RenderedPage> {
  const isDone = rendersForVisitors();
  try {
    return await asPage(async (page) => {
      // Forwarded, so a per-request render can use this instead of `renderToString` —
      // it could not before, and a server that needed `request` had to give up the head
      // to get it.
      const { html: body, failed } = await renderMarkup(vnode, opts, page);
      return page.enter(() => ({ body, ...collectHead(), portals: collectPortals(), ...(failed && { failed }) }));
    });
  } finally {
    isDone();
  }
}

/** Each module that keeps a render's state, and how to hand it over. */
const SWAPS = [
  swapTasks,
  swapAnswers,
  swapCommitWork,
  swapDirtyHeads,
  swapPortalTargets,
  setRequestScope,
  swapMarker,
] as readonly ((next?: unknown) => unknown)[];

class RenderingPage implements Page {
  /** What each of `SWAPS` keeps for this page. Empty at first, and each starts afresh. */
  private state: unknown[] = [];
  private failure: { error: unknown } | undefined;
  work: ServerWork | undefined;

  /** `own` is the document that was in place when the page was asked for. */
  constructor(
    private readonly dom: PageDom | undefined,
    private readonly own: Document,
  ) {}

  /** False where something has replaced the global `document` since, and no `@ramonda/server` is there to put it back. */
  hasItsDocument(): boolean {
    return this.dom !== undefined || globalThis.document === this.own;
  }

  enter<T>(work: () => T): T {
    if (!isOutside(this)) return work();
    // Another request's, and going on would put this page's content in that visitor's, or the other way round.
    if (!this.hasItsDocument()) throw new Error(REPLACED);
    const outer = setEnteredPage(this);
    const leaveDom = this.dom?.enter();
    const before = SWAPS.map((swap, i) => swap(this.state[i]));
    // Left with the page it is of: work inside may come back to that page, as a callback handed to this one does,
    // and has to find its state as it is now and leave its own changes in it.
    if (outer instanceof RenderingPage) outer.state = before;
    try {
      return work();
    } finally {
      const back = outer instanceof RenderingPage ? outer.state : before;
      this.state = SWAPS.map((swap, i) => swap(back[i]));
      leaveDom?.();
      setEnteredPage(outer);
    }
  }

  private sayFailed: () => void = () => {};
  readonly hasFailed = new Promise<undefined>((done) => {
    this.sayFailed = () => done(undefined);
  });

  fail(error: unknown): void {
    this.failure ??= { error };
    this.sayFailed();
  }

  throwIfFailed(): void {
    if (this.failure) throw this.failure.error;
  }
}

/**
 * Renders one page as its own: its DOM, its head, its queues, side by side with any other.
 *
 * **Two renders into ONE document still take turns.** That is a build walking a site on a single jsdom, or a caller
 * who installed no DOM of their own per page: `Head` writes into the one `document.head` there is, so the second
 * render would empty what the first has filled. With `installDom` each page has its own, and nobody waits.
 *
 * **The head and the portals are reset on both sides**, for that shared document: before, so that a page does not
 * start with what a bare `renderToString` left, and after, so that a render that redirects leaves nothing.
 */
async function asPage<T>(work: (page: RenderingPage) => Promise<T>): Promise<T> {
  // Taken now, before anything is awaited: what was installed last is this page's.
  const dom = (globalThis as { [PAGE_DOM]?: () => PageDom | undefined })[PAGE_DOM]?.();
  if (dom !== undefined && dom.enter === undefined) throw new Error(OLD_SERVER);

  // Also before a turn is taken: with no document at all this throws, and must leave nobody waiting.
  const own = dom?.document ?? document;

  // With nobody to say which DOM is whose, every render in the process takes its turn.
  const shared = dom?.document ?? turns;
  let turn = turns.get(shared);
  if (turn === undefined) turns.set(shared, (turn = { state: "free", waiting: [] }));
  const mine = turn;

  if (mine.state === "overdue") throw new Error(OVERDUE);
  // Awaited here, so the page goes on from its own caller. Started by the page before it, it would run in that
  // one's async context, and an app that keeps its user in one would show the wrong user.
  if (mine.state === "taken") await new Promise<void>((go, refuse) => mine.waiting.push({ go, refuse }));
  mine.state = "taken";

  const limit = setTimeout(() => {
    mine.state = "overdue";
    for (const each of mine.waiting.splice(0)) each.refuse(new Error(OVERDUE));
  }, TURN_LIMIT);
  const page = new RenderingPage(dom, own);
  const reset = () => {
    resetHead();
    resetPortalTargets();
  };
  dom?.begin();
  try {
    page.enter(reset);
    return await work(page);
  } finally {
    clearTimeout(limit);
    try {
      if (page.hasItsDocument()) page.enter(reset);
    } finally {
      // Whatever became of this page, those behind it go on.
      dom?.end();
      const next = mine.waiting.shift();
      // Still taken when it is handed on: the next one starts a moment later, and nobody may come in between.
      mine.state = next ? "taken" : "free";
      next?.go();
    }
  }
}

/** What `@ramonda/server` offers: the DOM installed last, to be put in place while a piece of its page's work runs. */
const PAGE_DOM = Symbol.for("@ramonda/server:page-dom");
interface PageDom {
  document: Document;
  /** The page is being rendered from now on, until `end`. */
  begin(): void;
  end(): void;
  /** Puts this DOM on the global names, and answers with what puts back those that were there. */
  enter(): () => void;
}
const REPLACED =
  "[ramonda] Another `document` was installed while this page was rendering, so the page was stopped: it would have " +
  "been mixed with another visitor's. Install each page's DOM with `installDom` of `@ramonda/server`, in the version " +
  "that came with this `@ramonda/core`.";
const OLD_SERVER =
  "[ramonda] This version of `@ramonda/core` needs a newer `@ramonda/server`: pages render side by side now, each on " +
  "a DOM of its own. Upgrade the two together.";

/**
 * How long one page may render before those behind it, on the same document, are refused. The page itself goes on. It
 * may be waiting for one of them, asked for from inside it, and that one's refusal is what lets it end.
 */
const TURN_LIMIT = 30_000;
const OVERDUE =
  `[ramonda] The page before this one has been rendering for ${TURN_LIMIT / 1000} seconds, and pages that share one ` +
  "`document` render one at a time. Give each its own with `installDom(url)` of `@ramonda/server`. If they have to " +
  "share it, the page before either waits for a fetch that does not answer, which needs a time limit " +
  "(`AbortSignal.timeout(5_000)`), or it waits for this page, which then has to be rendered before it.";

interface Turn {
  state: "free" | "taken" | "overdue";
  waiting: { go(): void; refuse(why: Error): void }[];
}
const turns = new WeakMap<object, Turn>();

/**
 * Reads back what the `Head`s of the render just finished put in the document.
 *
 * Shared by `renderPage` and `renderStatic` so a page carries the same head whether
 * it is rendered per request or baked — one of them collecting and the other not is
 * how a static build came to ship its pages with no title at all.
 */
/**
 * Every framework-managed head element. `Head` and the general `Portal` both mark
 * what they place with `PORTAL_ATTR`, which is the one thing that tells their tags
 * apart from the shell's own — so a static build can pull one page's head out of
 * the document without guessing.
 */
const MANAGED_HEAD = `[${PORTAL_ATTR}]`;

/**
 * Two mechanisms, because the two owners are genuinely different.
 *
 * `Head` builds its tags ITSELF — it never hands them to the reconciler — so an
 * attribute it writes stays written, and `PORTAL_ATTR` is the right marker for
 * it. A `Portal` does hand its block to the reconciler, and there an attribute
 * cannot survive: the attribute diff treats a node's current attributes as the
 * previous set and removes what the next vnode lacks, so the first re-render of
 * anything in the block erased the marker and the tag silently left the page.
 * A portal's block is delimited by its region's anchor COMMENTS instead, which
 * nothing in the attribute pass can reach.
 *
 * So this walks the head once, in document order, and takes: everything between
 * a pair of anchors (the anchors included, because the client hydrates against
 * them), and outside a block, the elements `Head` marked.
 */
function collectHead(): {
  title: string;
  head: string;
  lang?: string;
  dir?: string;
  data?: Record<string, string>;
} {
  /**
   * Marked BEFORE anything is read, and before the block is paired.
   *
   * A portalled component's marker pair is inserted into the head itself, so marking inside the walk
   * below did it while `nextSibling` was carrying the walk along — the comments landed behind the
   * cursor and were never serialized, and a hydrating client found a block with no markers in it and
   * built a second copy of the whole thing. Pairing the block afterwards is the other half: the new
   * comments are inside it and have to be collected with everything else.
   */
  markComponents(document.head);

  const inBlock = blockNodes(document.head);
  let head = "";

  for (let node = document.head.firstChild; node !== null; node = node.nextSibling) {
    if (inBlock.has(node)) {
      head += serializeNode(node);
    } else if (node.nodeType === 1 && (node as Element).matches(MANAGED_HEAD)) {
      head += (node as Element).outerHTML;
    }
  }

  return { title: document.title, head, ...rootAttributes() };
}

/**
 * The nodes belonging to a portal's block, anchors included.
 *
 * Paired in a first pass rather than counted with a running depth, because a
 * depth that goes up and never comes down swallows the rest of the head. An
 * OPENING anchor with no closing one is not a block — it is a comment that
 * happens to read like ours, and a shell is entitled to have one. Counted
 * instead, `resetHead` deleted every tag after it: measured with a stray
 * `<!--r999-->` in front of the shell's own `<meta>`, which vanished.
 *
 * So an unmatched anchor is ignored, and what is between a real pair is the
 * block. Nesting is not a case here — a region's block holds elements and text,
 * and a region inside a region belongs to a different target.
 */
function blockNodes(head: Node): Set<Node> {
  const nodes: Node[] = [];
  for (let node = head.firstChild; node !== null; node = node.nextSibling) nodes.push(node);

  const inBlock = new Set<Node>();

  for (let at = 0; at < nodes.length; at++) {
    if (!isOpenAnchor(nodes[at])) continue;
    const id = anchorId(nodes[at]);

    // ITS close, by id. Scanning for "the next close" instead let a comment that
    // merely reads like an anchor pair with a real block's close, swallowing the
    // block in between; and giving up at the first unmatched open let that same
    // comment hide every real block after it. Neither is hypothetical — both were
    // measured with a stray `<!--r999-->` in front of the shell's own `<meta>`.
    let end = -1;
    for (let scan = at + 1; scan < nodes.length; scan++) {
      if (isCloseAnchor(nodes[scan]) && anchorId(nodes[scan]) === id) {
        end = scan;
        break;
      }
    }
    // No close of its own: not a block, and the scan carries on past it so a real
    // one further down is still found.
    if (end === -1) continue;

    for (let inside = at; inside <= end; inside++) inBlock.add(nodes[inside]);
    at = end;
  }

  return inBlock;
}

/**
 * The named targets' blocks, with their state blobs written first.
 *
 * The marker pass walked only the body container, so a component a portal placed
 * anywhere else reached the client with no state to restore and was rebuilt from
 * its initial values. Same reason `collectHead` stamps inside a head block.
 */
function collectPortals(): Record<string, string> {
  for (const container of portalTargetContainers()) markComponents(container);
  return collectPortalTargets();
}

/**
 * One node of a collected block, as the bytes that will be served.
 *
 * An element goes through `outerHTML`, which escapes its own text and attributes. A TEXT node does
 * not: it was handed back raw, so a value a component rendered into a head block reached the page as
 * MARKUP. Measured on a `@state` holding `</title><img src=x onerror="…">` inside a `Portal` aimed
 * at `document.head` — a real `<img>` with a live `onerror` in the served head. State is user data as
 * often as not, so this is an injection rather than a broken tag.
 *
 * A COMMENT is a block's anchor or a component's marker, both of which this package writes and
 * neither of which carries user data unescaped — `componentOpen` escapes the blob it embeds.
 */
function serializeNode(node: Node): string {
  if (node.nodeType === 1) return (node as Element).outerHTML;
  if (node.nodeType === 8) return `<!--${(node as Comment).data}-->`;
  return escapeText((node as Text).data ?? "");
}

/** Clears the tags a previous `Head` left behind, the portal blocks, and the title. */
function resetHead(): void {
  for (const tag of Array.from(document.head.querySelectorAll(MANAGED_HEAD))) {
    tag.remove();
  }
  // A portal's block, anchors and all. Nothing tears a server render's tree down
  // on the way out, so its regions never dispose themselves — without this a
  // long-lived server process accumulates one block per portal per request.
  // Only COMPLETE blocks: see `blockNodes` for what an unmatched anchor cost.
  for (const node of blockNodes(document.head)) (node as ChildNode).remove();
  document.title = "";
  // The registry goes with the tags: it holds the elements just removed and the
  // title to go back to, both of which belong to the request that is ending.
  resetHeadRegistry();
}
