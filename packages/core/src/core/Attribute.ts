import type { EnhancedHTMLNode, MaybeComponent } from "../types/vdom";
import {
  IS_SVG,
  KEY_SYM,
  STYLE_SYM,
  REF_SYM,
  BOOLEAN_ATTRIBUTES,
  keptInAProperty,
  ATTRIBUTE_OF_PROPERTY,
  attributeWrittenBy,
  eventTypeOf,
} from "../helpers/constants";
import { checkBooleanAttribute } from "../debug/booleanAttribute";
import {
  INPUT_OWN_EVENTS,
  composingIn,
  controlInput,
  groupOf,
  heldByAModel,
  keepOwnHandler,
  showsTheModel,
} from "./field";
import { queueAfterCommit, queueBeforeTheMounts } from "./commit";
import { markTold, Ref, setCurrentOnly, tellCurrent, toldLast, type RefCallback, type RefTarget } from "../base/Ref";
import { reportUncaught } from "../helpers/reportUncaught";
import { errorHandler } from "./errorHandler";
import { COMPONENT_RUNTIME } from "./runtime";
import { getServerWorkCollector } from "./serverWork";
type NodeAttributes = Record<string, any>;

/**
 * A ref's callback runs once its element's children have had their pass, when the element is BUILT —
 * with or without the compiler — or adopted from the server. An update hands a ref over at once: the
 * element's children are already there.
 *
 * A ref's `current` is set at once: a child built inside may read it — a `Portal` aimed at the element
 * it sits in. Its callback waits. A callback may put a node into the element — a chart library started
 * from `createRef(…)` — and run before the children, that node stood where they were still to go. A
 * compiled element keeps a text node as its last child to write its text into, and took the library's
 * node for it; hydration's walk met it as markup the server sent — reported as a mismatch, and taken
 * out by the first update, or replaced where an adopted child belonged. Run after them, the callback
 * finds the element complete, and nothing has to be moved: a node taken out of a live page and put back
 * is not the same node to the page — an `<iframe>` loads again, a custom element is disconnected.
 *
 * A level is one element with a ref (`executeChangesOnStringNode`, `hydrateElement`) or one compiled
 * block (`applyBlock`, `adoptBlock`): it holds from where the stack stood (`holdCallbacks`) and runs what
 * is still waiting when its pass ends (`runCallbacks`). A block writes many elements in one pass, so
 * before each part of it, the callback of every element that part is not inside runs
 * (`runCallbacksBefore`). Either way an element's callback runs right after its own children: an
 * element inside before the element around it, and before anything after the element is built. It runs
 * inside the pass that writes its element, so one that throws throws to the component that writes it.
 *
 * Every ref set while holding is recorded until the outermost level ends: a level that throws took out
 * everything it built, and each ref set inside it still holding one of those elements is let go of
 * (`dropCallbacks`) — a callback still waiting is never run, and `current` goes back to what it held. No
 * callback is called there: it runs while another error is on its way out, and that error is the one to
 * keep. A `RefTarget` that is not a `Ref` has no callback apart from `setCurrent`, and is handed its
 * element at once.
 */
type Held = {
  ref: RefHolder;
  element: EnhancedHTMLNode;
  callback: RefCallback<unknown> | undefined;
  /** Its callback was handed the element. */
  ran: boolean;
  /** What the ref held before — given back if the element is let go of before its callback ran. */
  before: unknown;
  /** Its place in `held`. */
  at: number;
};
/** Every ref set while holding, until the outermost level ends. */
const held: Held[] = [];
/** Those whose callback has not run, the innermost element last. */
const waiting: Held[] = [];
/** Each level open: where it started in `held`, and whether it is a block's. */
const levels: { mark: number; block: boolean; owner: MaybeComponent }[] = [];

/**
 * Starts a level; hand the answer to `runCallbacks`, or to `dropCallbacks` if the level threw. `owner` is the
 * component whose render builds the element: a callback the level's failure hands an answer, and that
 * throws, goes to it.
 */
export function holdCallbacks(block: boolean, owner: MaybeComponent): number {
  const mark = held.length;
  levels.push({ mark, block, owner });
  return mark;
}

/**
 * Inside a block's pass, before a part of it is written: runs the callback of each element waiting that
 * `part` is not inside — its own children are done.
 */
export function runCallbacksBefore(part: Node): void {
  const level = levels[levels.length - 1];
  if (level === undefined || !level.block) return;
  while (waiting.length > 0) {
    const entry = waiting[waiting.length - 1];
    if (entry.at < level.mark || entry.element.contains(part)) return;
    waiting.pop();
    run(entry);
  }
}

/**
 * Ends a level: runs each callback still waiting from it, innermost first. One that throws ends the level
 * as one that threw.
 */
export function runCallbacks(mark: number): void {
  try {
    while (waiting.length > 0 && waiting[waiting.length - 1].at >= mark) run(waiting.pop() as Held);
  } catch (error) {
    dropCallbacks(mark);
    throw error;
  }
  end();
}

/**
 * Runs a callback for the element its ref still holds. Asked of `current` rather than of the order the
 * refs were set in: one ref on several elements side by side is handed each of them, each before the
 * next takes it; on an element and on one inside it, the one inside holds it — set last, in page order,
 * as an update sets it — and only that one is handed over.
 */
function run(entry: Held): void {
  const { ref, element, callback } = entry;
  if (callback === undefined || currentOf(ref) !== element || element[REF_SYM] !== ref) return;
  entry.ran = true;
  markTold(ref, element);
  outsideThePass(() => callback(element));
}

/**
 * Runs code that is not the pass's own — a ref's callback, a ref target's `setCurrent` — inside a level. What
 * it builds, through a commit of its own (`flushSync`, a root it renders), is on the page whatever this pass
 * does: the refs that commit set are not this level's to let go of if it throws.
 */
function outsideThePass(code: () => void): void {
  const mark = held.length;
  try {
    code();
  } finally {
    if (held.length > mark) held.length = mark;
  }
}

/**
 * Ends a level that threw: each element it set a ref on is thrown away with it, and lets go of that ref
 * at once — no element still on the page hands its ref to it. A ref one of them held holds, from now on,
 * the element still holding it, or `null`: what a `@mounted` of this commit reads.
 *
 * No callback is called here: one runs while another error is on its way out, and that error is the one
 * to keep. Each callback is told once the commit is over (`settleRefs`), if what it was last handed — the
 * element, or what the ref held before, if the callback had not run — is not what the ref holds then.
 */
export function dropCallbacks(mark: number): void {
  while (waiting.length > 0 && waiting[waiting.length - 1].at >= mark) waiting.pop();
  const dropped = held.splice(mark);
  const owner = levels[levels.length - 1]?.owner ?? rendering;
  // For each ref one of these elements held: what its callback was last handed, and the element. Last set
  // first, so a ref set twice inside the level unwinds to what its callback was handed before it.
  const lastTold = new Map<RefHolder, EnhancedHTMLNode>();
  for (let i = dropped.length - 1; i >= 0; i--) {
    const { ref, element, ran, before } = dropped[i];
    // A caller's ref a `<Select>` hands this element on goes with it.
    const given = forwarded.get(element);
    if (given !== undefined) {
      forwarded.delete(element);
      leaves(given, element);
      if (currentOf(given) === element) lastTold.set(given, element);
    }
    if (element[REF_SYM] !== ref) continue;
    element[REF_SYM] = undefined;
    leaves(ref, element);
    if (currentOf(ref) !== element) continue;
    quietly(ref, ran ? element : before);
    lastTold.set(ref, element);
  }
  for (const [ref, element] of lastTold) {
    const now = holderOf(ref, element);
    if (!(ref instanceof Ref)) {
      // A ref target has no `current` to set apart from telling it: it is handed what a `createRef` reads now.
      try {
        giveTo(ref, now);
      } catch (error) {
        failedInTeardown(error, element, owner);
      }
      continue;
    }
    quietly(ref, now);
    // One whose callback waits in a level still open is told when that level ends (`run`).
    if (now !== null && waiting.some((entry) => entry.ref === ref && entry.element === now)) continue;
    if (now !== handedLast(ref)) settleLater({ ref, element, quiet: now, owner });
  }
  end();
}

/** Sets what `ref` holds without telling its callback. */
function quietly(ref: RefHolder, element: unknown): void {
  if (ref instanceof Ref) setCurrentOnly(ref, element);
  else handedTo.set(ref, element as EnhancedHTMLNode | null);
}

/**
 * Refs a level that threw let go of, each with the element it held, what its callback was last handed, and
 * what it holds since — to be told once the commit is over.
 */
type Unsettled = { ref: RefHolder; element: EnhancedHTMLNode; quiet: unknown; owner: MaybeComponent };
const unsettled: Unsettled[] = [];

/** `ref`'s callback is told what it holds once the commit is over — see `settleRefs`. */
function settleLater(entry: Unsettled): void {
  if (unsettled.length === 0) queueAfterCommit(settleRefs);
  unsettled.push(entry);
}

/**
 * Tells each ref a level that threw let go of what it holds now: the element holding it, or `null` — if its
 * callback was last handed anything else. A ref the commit gave to an element since is that element's, and
 * its callback was told then.
 *
 * The commit is over, and its components' errors are handled: a callback that throws here is reported as
 * an uncaught error is (`reportUncaught`), and stops none of the others.
 */
function settleRefs(): void {
  for (const { ref, element, quiet, owner } of unsettled.splice(0)) {
    if (currentOf(ref) !== quiet) continue;
    try {
      giveTo(ref, holderOf(ref, element));
    } catch (error) {
      deliver(error, owner, builtOnServer.has(element));
    }
  }
}

/**
 * Lets go of every ref an element in `root` holds, `root` included: they are taken out of the page by hand.
 * The elements are the ones holding a ref when it starts, deepest first: a callback handed `null` may add
 * elements, which are on the page and keep theirs, or move one out of `root`, which is not taken out then.
 */
export function letGoOfRefsIn(root: Node): void {
  const holding: EnhancedHTMLNode[] = [];
  holdingIn(root, holding);
  startLettingGo();
  try {
    for (const element of holding) {
      if (element[REF_SYM] !== undefined && root.contains(element)) letGoOfRef(element);
    }
  } catch (error) {
    stopLettingGo(true);
    throw error;
  }
  stopLettingGo();
}

/** The elements in `node`, `node` included, that hold a ref: deepest first, in page order. */
function holdingIn(node: Node, into: EnhancedHTMLNode[]): void {
  for (let child = node.firstChild; child !== null; child = child.nextSibling) holdingIn(child, into);
  if ((node as EnhancedHTMLNode)[REF_SYM] !== undefined) into.push(node as EnhancedHTMLNode);
}

/** `entries` back in front of what `list` holds, in their order. */
function putBack<T>(list: T[], entries: T[]): void {
  if (entries.length === 0) return;
  const after = list.splice(0);
  for (const entry of entries) list.push(entry);
  for (const entry of after) list.push(entry);
}

/** What an element keeps of its ref: a `Ref`, or any `RefTarget`. */
type RefHolder = NonNullable<EnhancedHTMLNode[typeof REF_SYM]>;

/**
 * What a `RefTarget` that is not a `Ref` was last handed. Only `setCurrent` is its promise: a `current` it
 * may have is its own, and need not say what it holds. A let-go has to know whether the element going is
 * the one it holds — a new element may have taken it first, as when one replaces another.
 */
const handedTo = new WeakMap<RefHolder, EnhancedHTMLNode | null>();

/** The element `ref` holds: a `Ref`'s `current`, or what any other `RefTarget` was last handed. */
function currentOf(ref: RefHolder): unknown {
  return ref instanceof Ref ? ref.current : (handedTo.get(ref) ?? null);
}

/** Hands `ref` `element`, and runs its callback — unless it was handed that last. */
function hand(ref: RefHolder, element: EnhancedHTMLNode | null): void {
  if (handedLast(ref) === element) {
    quietly(ref, element);
    return;
  }
  markTold(ref, element);
  if (ref instanceof Ref) {
    if (levels.length === 0) tellCurrent(ref, element);
    else outsideThePass(() => tellCurrent(ref, element));
    return;
  }
  handedTo.set(ref, element);
  if (levels.length === 0) ref.setCurrent(element);
  else outsideThePass(() => ref.setCurrent(element));
}

/** What `ref`'s callback was last told — see `toldLast`. Every hand-over asks it, whatever told it in between. */
function handedLast(ref: RefHolder): unknown {
  return toldLast(ref);
}

/**
 * The elements holding one ref, in the order each took it: an element that lets go is taken out at once, and
 * one that takes the ref again goes last. Each is held weakly — one other code took out of the page and
 * dropped is never kept alive for the ref's sake, however long the ref lives.
 */
type Holders = { order: Set<WeakRef<EnhancedHTMLNode>>; entry: WeakMap<EnhancedHTMLNode, WeakRef<EnhancedHTMLNode>> };

/**
 * Who holds each ref, on one page. The browser keeps one book. Each server render keeps its own
 * (`serverBooks`): a ref goes only to an element of the same render, and a render's book goes with it — a
 * ref made in a module keeps no element past the request, whether the render was served, dropped or threw.
 */
type Book = WeakMap<RefHolder, Holders>;

const browserBook: Book = new WeakMap();

/** Each server render's book, by the render — see `builtByServer`. */
const serverBooks = new WeakMap<object, Book>();

/** The book of the server render that built each element — see `Book`. */
const bookOf = new WeakMap<EnhancedHTMLNode, Book>();

function book(element: EnhancedHTMLNode): Book {
  return bookOf.get(element) ?? browserBook;
}

/**
 * `element` is built on the server, by the render `owner` belongs to: its `ServerWork`, the collector of the
 * render running now, or the root component of `owner` — never a key the whole process shares. With none of
 * these, the element keeps a book of its own.
 */
function builtByServer(element: EnhancedHTMLNode, owner: MaybeComponent): void {
  builtOnServer.add(element);
  let root = owner;
  while (root?.[COMPONENT_RUNTIME].parent !== undefined) root = root[COMPONENT_RUNTIME].parent;
  const render: object = owner?.[COMPONENT_RUNTIME].serverWork ?? getServerWorkCollector() ?? root ?? element;
  let kept = serverBooks.get(render);
  if (kept === undefined) {
    kept = new WeakMap();
    serverBooks.set(render, kept);
  }
  bookOf.set(element, kept);
}

/**
 * A caller's ref a component hands its own element on — `<Select ref={mine}>`: the element keeps the
 * component's ref, and holds the caller's as well (`forwardRef`).
 */
const forwarded = new WeakMap<EnhancedHTMLNode, RefHolder>();

/** Elements a server render built: one is never on the page a browser shows, and a ref goes to none there. */
const builtOnServer = new WeakSet<EnhancedHTMLNode>();

/** Whether `element` holds `ref`: its own, or one a component hands it on. */
function holds(element: EnhancedHTMLNode, ref: RefHolder): boolean {
  return element[REF_SYM] === ref || forwarded.get(element) === ref;
}

/** `element` takes `ref`, which it did not hold. Called before the ref is handed it. */
function takes(ref: RefHolder, element: EnhancedHTMLNode): void {
  const kept = book(element);
  let holders = kept.get(ref);
  if (holders === undefined) {
    holders = { order: new Set(), entry: new WeakMap() };
    kept.set(ref, holders);
  }
  const old = holders.entry.get(element);
  if (old !== undefined) holders.order.delete(old);
  const entry = new WeakRef(element);
  holders.order.add(entry);
  holders.entry.set(element, entry);
}

/** `element`, which held `ref`, no longer does. */
function leaves(ref: RefHolder, element: EnhancedHTMLNode): void {
  const kept = book(element);
  const holders = kept.get(ref);
  const entry = holders?.entry.get(element);
  if (holders === undefined || entry === undefined) return;
  holders.order.delete(entry);
  holders.entry.delete(element);
  if (holders.order.size === 0) kept.delete(ref);
}

/** Whether `ref` is on more elements than `element` in its book. */
function sharedBeyond(ref: RefHolder, element: EnhancedHTMLNode): boolean {
  const holders = book(element).get(ref);
  return holders !== undefined && holders.order.size > 1;
}

/**
 * The element `ref` belongs to now that `going` let go of it: the one that took it last of those holding it
 * on the same page — built on the same side, the server or the browser, and on the page — or `null`. One
 * other code took out of the page (RMD068) still holds the ref, and is passed over; so is one a render on
 * the other side built. Asked once for each hand-over, never for each element let go of.
 */
function holderOf(ref: RefHolder, going: EnhancedHTMLNode): EnhancedHTMLNode | null {
  const holders = book(going).get(ref);
  if (holders === undefined) return null;
  let last: EnhancedHTMLNode | null = null;
  for (const entry of holders.order) {
    const element = entry.deref();
    // One collected since: nothing holds it.
    if (element === undefined) holders.order.delete(entry);
    else if (holds(element, ref) && onThePage(element)) last = element;
  }
  return last;
}

/**
 * On the page: in the document, built by the pass running now — to be put there (`builtNow`) — or inside a container
 * an app is mounted in, until it is unmounted, or a portal's block is in, while it is (`mountedIn`): in the
 * document or off it, whenever it left.
 */
function onThePage(element: EnhancedHTMLNode): boolean {
  if (element.isConnected || builtNow.has(element) || held.some((entry) => entry.element === element)) return true;
  for (let node: Node | null = element; node !== null; node = node.parentNode) if (appRoots.has(node)) return true;
  return false;
}

/** The containers an app is mounted in, or a portal's block is in: how many, for each. */
const appRoots = new WeakMap<Node, number>();

/**
 * An app is mounted in `container`, or a portal's block is in it, until `leftFrom`: what is built there is on
 * its page, in the document or off it.
 */
export function mountedIn(container: Node): void {
  appRoots.set(container, (appRoots.get(container) ?? 0) + 1);
}

/** How many apps are mounted in each container — `bootstrap` adds one beside those there — see `appMountedIn`. */
const appsIn = new WeakMap<Node, number>();

/** An app is mounted in `container`, until it fails (`appFailed`) or the container is unmounted (`appLeft`). */
export function appMountedIn(container: Node): void {
  appsIn.set(container, (appsIn.get(container) ?? 0) + 1);
  mountedIn(container);
}

/** The app being mounted in `container` failed: only its own count is taken back — the others there live. */
export function appFailed(container: Node): void {
  const apps = appsIn.get(container) ?? 0;
  if (apps === 0) return;
  appsIn.set(container, apps - 1);
  leftFrom(container);
}

/** `container` is unmounted, every app in it: what `appMountedIn` counted for each is taken back. */
export function appLeft(container: Node): void {
  const apps = appsIn.get(container) ?? 0;
  appsIn.delete(container);
  for (let app = 0; app < apps; app++) leftFrom(container);
}

/** What `mountedIn` started is over: the app is unmounted, or the portal renders elsewhere. */
export function leftFrom(container: Node): void {
  const count = appRoots.get(container);
  if (count === undefined) return;
  if (count > 1) appRoots.set(container, count - 1);
  else appRoots.delete(container);
}

/**
 * `element` lets go of its ref — taken out of the page, or no longer given one. A ref that holds it goes to
 * the element that took it last of those still holding it, or to `null`, and its callback is told. One that
 * holds another element is left as it is: that element took it after this one.
 *
 * Taken out, or let go of in a drain's renders, the ref goes once the teardown is over (`startLettingGo`):
 * every element going with this one has let go of it by then, and the callback is told once, never of an
 * element on its way out. Until then a shared ref reads `null`.
 */
export function letGoOfRef(element: EnhancedHTMLNode): void {
  const ref = element[REF_SYM];
  if (ref === undefined) return;
  element[REF_SYM] = undefined;
  letGo(ref, element);
}

/**
 * A component hands its own element the caller's `ref` too — or, with `undefined`, no longer: its element
 * is going, or the caller gave it none. Held as the element's own ref is: shared, it goes to the element
 * still holding it when this one lets go of it.
 */
export function forwardRef(target: Element, given: RefTarget<never> | undefined): void {
  const element = target as EnhancedHTMLNode;
  const ref = (given ?? undefined) as RefHolder | undefined;
  const previous = forwarded.get(element);
  // One it holds already is not taken again: an element that took the ref since keeps it.
  if (previous === ref) return;
  if (previous !== undefined) {
    forwarded.delete(element);
    letGo(previous, element);
  }
  if (ref === undefined) return;
  takes(ref, element);
  forwarded.set(element, ref);
  hand(ref, element);
}

/** `element`, which held `ref`, no longer does — see `letGoOfRef`. */
function letGo(ref: RefHolder, element: EnhancedHTMLNode): void {
  const shared = sharedBeyond(ref, element);
  leaves(ref, element);
  if (currentOf(ref) !== element) return;
  if (tearingDown === 0) {
    handOver(ref, element);
    return;
  }
  if (!shared) {
    // On one element, it goes now — as a `@destroyed` further on reads it — and the walk goes on whatever
    // its callback does.
    try {
      handOver(ref, element);
    } catch (error) {
      failedInTeardown(error, element);
    }
    return;
  }
  if (ref instanceof Ref) setCurrentOnly(ref, null);
  else {
    // A ref target has no `current` to set apart from telling it: it is handed `null` now, as a `createRef`
    // reads it, and the element holding it once the teardown is over.
    try {
      hand(ref, null);
    } catch (error) {
      failedInTeardown(error, element);
    }
  }
  toldOf.push({ ref, element, quiet: currentOf(ref), owner: rendering });
}

/** Teardowns open: a shared ref one lets go of is handed over when the outermost ends. */
let tearingDown = 0;
/**
 * Shared refs let go of in the teardown, each with the element its callback was last told of, what it holds
 * until the teardown is over — one that holds anything else was taken since — and the component whose
 * render let go of it.
 */
const toldOf: {
  ref: RefHolder;
  element: EnhancedHTMLNode;
  quiet: unknown;
  owner: MaybeComponent;
}[] = [];
/** What a ref's callback threw in a teardown: with the component whose render took its element out, if any. */
type Failure = { error: unknown; owner: MaybeComponent; server: boolean };
const failures: Failure[] = [];

/** The component whose render the drain runs now (`renderingFor`): a teardown failure is its. */
let rendering: MaybeComponent;

/** The drain renders `component` — or none — from now on. Answers the one it rendered before. */
export function renderingFor(component: MaybeComponent): MaybeComponent {
  const before = rendering;
  rendering = component;
  return before;
}

/**
 * A ref's callback threw in a teardown. The teardown goes on — every node it lets go of is let go of, and
 * taken out — and once the commit is over it goes to the component whose render took the element out
 * (`deliverTeardownFailures`), so a `@catchError` above it is told. With no render — a root unmounted — it
 * is reported as an uncaught error is.
 */
function failedInTeardown(error: unknown, element: EnhancedHTMLNode, owner = rendering): void {
  if (failures.length === 0) queueAfterCommit(deliverTeardownFailures);
  failures.push({ error, owner, server: builtOnServer.has(element) });
}

/** Hands each teardown failure to its component's `errorHandler`; one no component takes is reported. */
function deliverTeardownFailures(): void {
  for (const { error, owner, server } of failures.splice(0)) deliver(error, owner, server);
}

/** Hands a ref callback's error to `took`'s `errorHandler` once the commit is over; with no component, reports it. */
function deliver(error: unknown, took: MaybeComponent, server: boolean): void {
  // A component the commit destroyed since takes nothing: the one around it still on the page does.
  let owner = took;
  while (owner !== undefined && owner[COMPONENT_RUNTIME].isDestroyed) owner = owner[COMPONENT_RUNTIME].parent;
  if (owner === undefined) {
    reportUncaught(error, server);
    return;
  }
  try {
    errorHandler(error, owner);
  } catch (unhandled) {
    reportUncaught(unhandled, server);
  }
}

/**
 * A commit that threw ends here: what it owes of its ref work — the refs to settle, the teardown errors to
 * deliver — runs now. The rest of its commit-level work keeps its place after the `@mounted`s it queued.
 */
export function endRefWork(): void {
  settleRefs();
  deliverTeardownFailures();
}

/** What a commit inside another sets aside — see `setTeardownsAside`. */
export type SetAside = {
  depth: number;
  told: typeof toldOf;
  unsettled: Unsettled[];
  failures: Failure[];
  rendering: MaybeComponent;
  built: EnhancedHTMLNode[];
};

/**
 * A commit started inside another — a drain `flushSync` runs from a ref's callback, or an `unmount` — sets the
 * outer one's ref work aside: its open teardowns, and what it queued for its own end (`settleRefs`,
 * `deliverTeardownFailures`). The inner commit hands over and delivers only what it let go of itself, and
 * the outer one's work waits for the outer one's end.
 */
export function setTeardownsAside(): SetAside {
  const aside = {
    depth: tearingDown,
    told: toldOf.splice(0),
    unsettled: unsettled.splice(0),
    failures: failures.splice(0),
    rendering,
    built: [...builtNow],
  };
  tearingDown = 0;
  // What the outer pass built and has yet to place stays on its page: the inner commit's end is not its.
  builtNow.clear();
  // A teardown error of the inner commit is no error of the component the outer one renders.
  rendering = undefined;
  return aside;
}

/**
 * `work` is a commit of its own — a root mounted, hydrated, rendered on a server or unmounted, from a
 * ref's callback inside another commit too: it ends its own ref work, and the commit around it keeps its
 * own for its own end (`setTeardownsAside`). One that throws inside another commit leaves its ref work to
 * that one's end.
 */
export function asItsOwnCommit<T>(work: () => T): T {
  const aside = openCommit();
  try {
    return work();
  } catch (error) {
    // Inside another commit, it waits while the error is on its way out: it joins that one's, for its end.
    if (aside === undefined) endRefWork();
    throw error;
  } finally {
    closeCommit(aside);
  }
}

/** How many commits are open now: a drain, and each root entry (`asItsOwnCommit`), from start to end. */
let openCommits = 0;

/**
 * A commit starts: a drain, or a root entry. One that starts while another is open — or while a teardown
 * is, which ends one — is nested in it, from anywhere in it, its last hand-over included: the outer one's
 * ref work is set aside for that one's end, and answered (`closeCommit`). One that starts with none open
 * owns whatever is left, and runs it.
 */
export function openCommit(): SetAside | undefined {
  const aside = openCommits > 0 || tearingDown > 0 ? setTeardownsAside() : undefined;
  openCommits++;
  return aside;
}

/**
 * The commit `openCommit` started ends: a nested one hands the outer one's ref work back; an outermost one
 * queues what is left of its own, for the next commit's end.
 */
export function closeCommit(aside: SetAside | undefined): void {
  openCommits--;
  if (openCommits === 0) builtNow.clear();
  if (aside !== undefined) takeTeardownsBack(aside);
  else owedAtCommitEnd();
}

/**
 * The ref work a commit set aside, the outer commit's again — see `setTeardownsAside`. It runs where the
 * outer commit ends (`owedAtCommitEnd`): a drain nested in it, still running, does not count it as its own.
 */
export function takeTeardownsBack(aside: SetAside): void {
  tearingDown = aside.depth;
  // In front of what the inner commit left, one by one: a spread of a large teardown's entries would pass
  // more arguments than a call takes.
  putBack(toldOf, aside.told);
  putBack(unsettled, aside.unsettled);
  putBack(failures, aside.failures);
  rendering = aside.rendering;
  for (const element of aside.built) builtNow.add(element);
}

/**
 * Queues the ref work of the commit ending now, for its end: the refs to settle (`settleRefs`) and the
 * teardown failures to deliver (`deliverTeardownFailures`). A commit's end asks first (`flushAfterCommit`), so
 * work set aside for an outer commit, and back, runs at the end of that one.
 */
export function owedAtCommitEnd(): void {
  if (unsettled.length > 0) queueAfterCommit(settleRefs);
  if (failures.length > 0) queueAfterCommit(deliverTeardownFailures);
}

/** A teardown starts: nodes are let go of until `stopLettingGo`. */
export function startLettingGo(): void {
  tearingDown++;
}

/**
 * A teardown ends. The outermost hands each shared ref it let go of to the element holding it now, or to
 * `null`, and tells its callback; a ref an element took since is that element's. A callback that throws
 * stops neither the teardown nor another callback (`failedInTeardown`).
 *
 * A drain holds one teardown open across all its renders, so a ref two of them let go of is handed over
 * once, when they are all over. `failed` when an error ends it: see below.
 */
export function stopLettingGo(failed = false): void {
  if (--tearingDown > 0) return;
  // The pass is over and has placed what it built: from here, on the page is in the document or a live app.
  builtNow.clear();
  // Ended by an error on its way out: no callback runs while it unwinds. Each ref goes once the commit is
  // over, as one a failed pass let go of does (`settleRefs`).
  if (failed) {
    for (const entry of toldOf.splice(0)) settleLater(entry);
    return;
  }
  // Taken first: a callback may start and end a teardown of its own, which hands over only what it let go of.
  for (const { ref, element, quiet, owner } of toldOf.splice(0)) {
    if (currentOf(ref) !== quiet) continue;
    try {
      giveTo(ref, holderOf(ref, element));
    } catch (error) {
      failedInTeardown(error, element, owner);
    }
  }
}

/**
 * Hands `ref` to the element holding it now, or to `null`, and tells its callback — if it does not hold that
 * already. Inside a pass still building, an element whose callback is waiting for its children is handed the
 * ref without the callback: the callback runs for it when its children are done (`run`), and once.
 */
function handOver(ref: RefHolder, going: EnhancedHTMLNode): void {
  const now = holderOf(ref, going);
  if (currentOf(ref) !== now) giveTo(ref, now);
}

/**
 * Every hand-over ends here. `now` is an element whose callback waits in a level still open: it is set
 * without the callback, which runs for it when its children are done (`run`), and once. Anything else is
 * handed, and its callback told — unless it was handed that last (`hand`).
 */
function giveTo(ref: RefHolder, now: EnhancedHTMLNode | null): void {
  if (now !== null && ref instanceof Ref && waiting.some((entry) => entry.ref === ref && entry.element === now)) {
    setCurrentOnly(ref, now);
  } else hand(ref, now);
}

function end(): void {
  levels.pop();
  if (levels.length > 0) return;
  // Built by this commit, and on its page until the commit ends: a block built off the document is put
  // there after its levels close.
  for (const entry of held) builtNow.add(entry.element);
  held.length = 0;
}

/**
 * Elements a level of the pass running now built, once that level closed: on the page until the pass ends
 * (`stopLettingGo`) — a pass puts a block it built off the document there after its levels close. Once it
 * is over, one other code took out of the page is off it.
 */
const builtNow = new Set<EnhancedHTMLNode>();

/**
 * An attribute record this file builds itself, from a page or from holes: with no prototype, so an
 * attribute named `__proto__`, `constructor` or `hasOwnProperty` is an entry like any other. A record an
 * author built — the props of an element — is read by its own properties instead.
 */
export function record(): NodeAttributes {
  return Object.create(null) as NodeAttributes;
}

/** What an element built this pass already carries: nothing. Read, never written. */
const NONE: NodeAttributes = Object.freeze(record());

/**
 * What the diff wrote on an element last pass — the attributes it is compared with on the next.
 *
 * Kept rather than read back from the page: reading every attribute back on every pass was the largest
 * single cost in every profile of js-framework-benchmark, and it made the page the record of what
 * Ramonda meant, so an attribute anyone else changed — the browser closing a `<details>`, a library's
 * class — was written back on the next render that touched the element for any reason. What Ramonda
 * wrote is the record, as in React: such a change stays until Ramonda itself changes that value.
 *
 * An element with no record — one a hydration adopted, which no pass wrote — is read from the page
 * once, so what only the server wrote is still taken away.
 */
const WRITTEN = Symbol("written");

type Written = { [WRITTEN]?: NodeAttributes };

/**
 * `onServer` skips attaching event listeners, which a server render has no use for.
 *
 * Read from the OWNING COMPONENT's runtime by the caller, not from `getRenderEnv()`. That module-level
 * flag has a contract — only `createComponent` may read it, and only for a root mount — because it is
 * restored before the first `await` and a re-render drained later would see "client" whatever side it
 * is really on. The runtime's `env` is inherited down the tree and stays correct through the drain.
 *
 * Passed as a parameter rather than looked up per attribute: it is one property read per ELEMENT, and
 * the loop below runs per attribute.
 *
 * `built` says the element was created for this pass: it has no attributes, listeners or key yet, so
 * there is nothing to read back — and so, from nothing, nothing to take away.
 */
export function applyChangesOnAttributes(
  enhancedNode: ChildNode,
  rawNextAttributes: NodeAttributes,
  onServer = false,
  built = false,
  /** New to the page — built, or adopted from the server: its ref's callback waits for its children. */
  fresh = built,
) {
  if (!("tagName" in enhancedNode)) return;

  // The record is the attributes object the last pass was handed, not a copy: nobody changes one after
  // handing it over — the compiler builds a fresh one per element, and `__h` copies what an app hands it.
  const previousAttributes = built
    ? NONE
    : ((enhancedNode as Written)[WRITTEN] ?? getAllFromNode(enhancedNode as EnhancedHTMLNode));
  const nextAttributes = formatAttributes(rawNextAttributes);
  try {
    removePreviousFromenhancedNode(enhancedNode as EnhancedHTMLNode, previousAttributes, nextAttributes);
    attachNextOnenhancedNode(enhancedNode as EnhancedHTMLNode, previousAttributes, nextAttributes, onServer, fresh);
  } catch (error) {
    // A pass that throws halfway — a name the DOM refuses — leaves no record, and the next one reads the
    // page it left.
    (enhancedNode as Written)[WRITTEN] = undefined;
    throw error;
  }
  (enhancedNode as Written)[WRITTEN] = nextAttributes;
  releaseDroppedRef(enhancedNode as EnhancedHTMLNode, nextAttributes.ref);
  /**
   * An `<input>` is told, on every pass, whether it is controlled — a pass that no longer has a
   * `value` lets the field go. The attribute diff answers for the attribute only; the field's own
   * listener and what it holds are `controlInput`'s.
   */
  if (enhancedNode.nodeName === "INPUT") {
    writeDefaults(enhancedNode as unknown as HTMLInputElement, rawNextAttributes, onServer);
    if (!onServer) controlInput(enhancedNode as unknown as HTMLInputElement, rawNextAttributes);
  }
}

/**
 * A compiled block's attribute holes, written. Only the names its holes give are this diff's — the
 * template's own attributes are set where it was built, and read back from the page they would be taken
 * away as attributes the render no longer gives. So where the element holds no record — the server's,
 * being hydrated, or one whose last pass threw — the record it starts from is the page's value of each of
 * those names: a value the page holds and the render does not is still taken away.
 */
export function writeHoleAttributes(
  enhancedNode: ChildNode,
  rawNextAttributes: NodeAttributes,
  onServer = false,
  fresh = false,
): void {
  if ((enhancedNode as Written)[WRITTEN] === undefined) {
    // Matched by the attribute each name writes: the page holds `readonly` where the hole says `readOnly`.
    // A compiled element writes each attribute from one hole — one written twice is left to `jsx()`.
    const svg = (enhancedNode as EnhancedHTMLNode)[IS_SVG] === true;
    const holeOf = new Map<string, string>();
    for (const name in rawNextAttributes) holeOf.set(attributeWrittenBy(name, svg), name);
    const written: NodeAttributes = record();
    for (const [name, value] of Object.entries(getAllFromNode(enhancedNode as EnhancedHTMLNode))) {
      const hole = holeOf.get(attributeWrittenBy(name, svg));
      if (hole !== undefined) written[hole] = value;
    }
    (enhancedNode as Written)[WRITTEN] = written;
  }
  applyChangesOnAttributes(enhancedNode, rawNextAttributes, onServer, false, fresh);
}

/**
 * `defaultValue` and `defaultChecked` on an `<input>`: where an uncontrolled field STARTS, and nothing
 * more. Written as the attribute HTML keeps a default in — `value`, or `checked` — which the property
 * follows until the user edits and a form's reset returns to, on both sides, so a served page starts
 * on it before any script runs. Nothing writes the property: the field is the user's.
 *
 * Here rather than in the attribute loop, because neither is an attribute of its own name: the loop
 * would write `defaultValue` onto the element. A default the render stops naming at all is taken away by
 * `removePreviousFromenhancedNode`, which knows it from the record.
 */
function writeDefaults(input: HTMLInputElement, attributes: NodeAttributes, onServer: boolean): void {
  // A field with a `value` (`checked`) is the model's, and so is that attribute: a default written
  // beside it — even as `undefined`, passed straight through by a wrapper — does not touch it.
  if ("defaultValue" in attributes && attributes.value == null) {
    const value = attributes.defaultValue;
    if (value == null) input.removeAttribute("value");
    else if (input.getAttribute("value") !== String(value)) input.setAttribute("value", String(value));
  }
  if ("defaultChecked" in attributes && typeof attributes.checked !== "boolean") {
    const on = attributes.defaultChecked === true;
    if (input.hasAttribute("checked") === on) return;
    if (on && !onServer && input.type === "radio" && input.name !== "") keepThePick(input);
    input.toggleAttribute("checked", on);
  }
}

/**
 * A radio's default turned on takes its group's choice in a browser — when the attribute is written, or
 * when a new radio carrying it is put in the page. So the radio the user picked is noted BEFORE, while
 * the page still shows it, and checked again once the diff has put every radio where it goes and before
 * any `@mounted` runs: the new default changes only where a reset returns, as a `Select`'s does, and
 * whatever a `@mounted` then does to the radios stands.
 *
 * Only a pick in the radio's group once it is in place is put back — a commit that threw before its
 * mounts leaves this queued for the next, and a radio it never put in the page has no group to take —
 * and a radio a model holds only while the model still says it is on: what a model says is what its
 * radio shows.
 */
function keepThePick(input: HTMLInputElement): void {
  // A radio not yet in the page has no group to ask, so its picks are the document's of its name — one
  // put into a shadow root finds none of the picks there.
  const radios = input.isConnected ? groupOf(input) : Array.from(input.ownerDocument.getElementsByName(input.name));
  const picks = (radios as HTMLInputElement[]).filter(radioWasPicked);
  if (picks.length === 0) return;
  queueBeforeTheMounts(() => {
    // The default no longer holds the choice: a commit that threw before its mounts left this queued,
    // and the user has picked since. A pick since of the new default itself is not told apart.
    if (!input.checked) return;
    const group = groupOf(input);
    for (const pick of picks) {
      if (group.includes(pick) && (!heldByAModel(pick) || pick.hasAttribute("checked"))) pick.checked = true;
    }
  });
}

/**
 * Picked by the user (or a script), or held on by a model: on, with no `checked` attribute saying it
 * starts so — a model's radio carries the attribute as what it says. One that is on AND still the default
 * is not told apart from one never touched — the old default, picked again, when the new default comes
 * before it in the page.
 */
function radioWasPicked(radio: HTMLInputElement): boolean {
  return radio.checked && (heldByAModel(radio) || !radio.hasAttribute("checked"));
}

/**
 * Lets go of a ref the JSX has stopped giving this element.
 *
 * `ref` is not a DOM attribute, so the removal loop leaves it alone, and the attach
 * loop only walks the keys present in the NEXT ones. A disappearing `ref` was
 * therefore invisible to both, and the element went
 * on holding the handle — a stale strong reference from the node to a ref nothing
 * points at, and a `current` still aimed at an element the JSX no longer connects
 * it to. A component's ref has behaved correctly since it was unified across
 * create, update and adopt; this is the same rule on the element side.
 *
 * AFTER the attach loop, so what is held is already this render's answer: equal
 * means the ref is still given and there is nothing to do. Let go of as a removed
 * element lets go of it — see `letGoOfRef`.
 */
function releaseDroppedRef(enhancedNode: EnhancedHTMLNode, nextRef: unknown): void {
  const held = enhancedNode[REF_SYM];
  if (held === undefined || held === nextRef) return;
  letGoOfRef(enhancedNode);
}

/**
 * camelCase -> the dashed form CSS actually parses. Cached because this runs per
 * styled element per render, and the set of property names an app uses is tiny.
 *
 * Without it every camelCase declaration was **silently dropped** — the browser
 * parses `style.cssText` and discards declarations it cannot read, one by one,
 * with no error. `{ backgroundColor: "red", color: "blue" }` measured as
 * `style="color: blue;"`: half the style gone and nothing said so.
 */
const dashedNames = new Map<string, string>();

function toDashed(name: string): string {
  const cached = dashedNames.get(name);
  if (cached !== undefined) return cached;

  let dashed: string;
  if (name.startsWith("--")) {
    // A custom property is already in its final form and is case-sensitive.
    dashed = name;
  } else {
    dashed = name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    // `WebkitTransform` -> `-webkit-transform`: the leading capital produced a
    // leading dash already, so nothing more to do. Kept explicit so the rule is
    // visible rather than an accident of the regex.
  }

  dashedNames.set(name, dashed);
  return dashed;
}

function objectStyleToString(styleObject: Record<string, string>): string {
  let styleString = "";
  for (const key in styleObject) {
    if (Object.hasOwn(styleObject, key)) {
      const value = styleObject[key];
      // A declaration with no value is not a declaration; emitting `key:;` would
      // make the browser drop it, and on some engines the whole rule with it.
      if (value === undefined || value === null || value === "") continue;
      styleString += `${toDashed(key)}: ${value}; `;
    }
  }

  return styleString.trim();
}

export function formatAttributes(attributes: NodeAttributes): Record<string, any> {
  // `class` was already normalized to `className` at vnode creation
  // (createRamonda), so this runs on style only.
  let result = attributes;

  const style = result.style;
  if (style && typeof style !== "string") {
    result = { ...result, style: objectStyleToString(style) };
  }

  return result;
}

/**
 * Writes `value`, and puts the caret back when doing so cannot have moved it anywhere sensible.
 *
 * Assigning `.value` makes the browser drop the selection to the END of the field. That is the
 * platform, not this framework, and for most writes it is invisible: a value only reaches here when
 * it DIFFERS from what the element holds, so a model that echoes back what the reader typed writes
 * nothing at all and the caret never moves.
 *
 * What is left is a controlled field whose model REWRITES the input — `toUpperCase()`, a mask, a
 * number formatter. There the reader types in the middle of the text and the caret jumps to the end,
 * so the next keystroke lands in the wrong place. Measured: `axbc` typed into, uppercased to `AXBC`,
 * caret at 4 rather than 2.
 *
 * **Only when the length is unchanged**, and the boundary is exact rather than cautious. A rewrite
 * that maps character to character leaves every offset meaning what it meant, so restoring the
 * number is restoring the position. A rewrite that inserts or removes characters does not: after
 * `1,234` becomes `12,345` the old offset points somewhere new, and putting the caret there would be
 * a guess dressed as a fix. Deciding THAT needs to know which characters are the separators, which
 * is the app's knowledge and not the framework's — an app that needs it reads the caret in
 * `@updated` and sets it where its own rules say.
 *
 * Guarded on the element supporting selection at all: `setSelectionRange` throws on an `<input>`
 * whose `type` is `number`, `email`, `date` or `color`, and a value written to one of those is a
 * value written to a field with no caret to keep.
 */
export function writeValue(enhancedNode: EnhancedHTMLNode, value: unknown, onServer: boolean): void {
  const field = enhancedNode as unknown as {
    value: unknown;
    selectionStart: number | null;
    setSelectionRange?: (start: number, end: number) => void;
  };

  /**
   * A server render has no caret to keep, and asking for one is not free: measured, twenty inputs
   * on a page cost twenty reads of `selectionStart` for an answer that can only be `null`. The
   * guard is the same one `runComponentEffects` and the commit queue already make.
   */
  if (onServer) {
    field.value = value;
    return;
  }

  const before = field.value;
  const caret = field.selectionStart;

  field.value = value;

  /**
   * Compared as the element will HOLD them, not as they were written.
   *
   * `<input value={this.count} />` hands over a number, and the DOM stringifies it on assignment —
   * so a rewrite of `1234` to `1235` is a rewrite of the same length, and the reader's caret is as
   * worth keeping there as in any other field. An earlier version of this line demanded strings on
   * both sides and quietly left every numeric model out: measured on the same edit, caret 3 with a
   * string model and 5 with a numeric one.
   */
  if (caret === null || before === null || before === undefined || value === null || value === undefined) return;
  if (String(before).length !== String(value).length) return;

  try {
    field.setSelectionRange?.(caret, caret);
  } catch {
    // A field whose `type` has no text selection. Nothing was lost: there was no caret to keep.
  }
}

/**
 * Attributes whose truth is a PROPERTY, so `false` has to be written rather than merely removed.
 *
 * Each of these keeps its state somewhere an attribute cannot reach once the element is live:
 * `checked` and `muted` because the attribute is the DEFAULT and stops driving the element the
 * moment a user touches it, `indeterminate` because it has no content attribute at all. Removing
 * the attribute on `false` therefore leaves the element saying the opposite of the model — a box
 * still ticked, a video still audible, a checkbox still mixed.
 */
const PROPERTY_TRUTH = new Set(["checked", "muted", "indeterminate"]);

/**
 * The names `formPropertyDiverged` compares with the element itself — `value` and `PROPERTY_TRUTH`: a
 * user moves them on the element, so they reach the attribute diff on every render, however equal their
 * value is to the last one. A compiled block asks this of each attribute hole (`core/block.ts`).
 */
export const COMPARED_WITH_THE_ELEMENT: ReadonlySet<string> = new Set(["value", ...PROPERTY_TRUTH]);
// `formPropertyDiverged` names the same three, as comparisons: it is asked of every equal attribute.

function attachNextOnenhancedNode(
  enhancedNode: EnhancedHTMLNode,
  previousAttributes: NodeAttributes,
  nextAttributes: NodeAttributes,
  onServer: boolean,
  fresh: boolean,
) {
  for (const name in nextAttributes) {
    if (!Object.hasOwn(nextAttributes, name)) continue;
    const nextAttribute = nextAttributes[name];

    if (isInvisibleOnScreen(nextAttribute, name)) {
      /**
       * `checked={false}` is not "no attribute" — it is the model saying the box
       * is OFF, and removing the attribute cannot say that. Clicking a checkbox
       * sets its dirty-checkedness flag, after which the attribute no longer
       * drives `.checked` at all, so a box the user ticked stays ticked however
       * many times the model says otherwise. The property is the only thing left
       * that speaks.
       *
       * `false` specifically, not every invisible value: `checked={undefined}`
       * is a control the app is not driving, and forcing it off would take over
       * an uncontrolled box.
       *
       * The same for every name in `PROPERTY_TRUTH`, which is where the reason is
       * written out: each of them keeps its truth in a property that an attribute
       * cannot reach.
       */
      if (nextAttribute === false && PROPERTY_TRUTH.has(name) && name in enhancedNode) {
        (enhancedNode as unknown as Record<string, unknown>)[name] = false;
      }
      continue;
    }

    const previousAttribute = getPreviousFromenhancedNode(enhancedNode, name, previousAttributes[name]);

    if (
      !attributesEqual(nextAttribute, previousAttribute) ||
      changedInPlace(name, nextAttribute) ||
      formPropertyDiverged(enhancedNode, name, nextAttribute)
    ) {
      setNextOnenhancedNode(enhancedNode, name, nextAttribute, onServer, fresh);
    }
  }
}

/**
 * `value: any` and it stays. This function branches on what the attribute IS — a `ref` object, a
 * listener, a string, a boolean — and each branch hands the value to a DOM API with its own type.
 * Measured: `unknown` here is 11 narrowing casts, one per branch, which moves the looseness rather
 * than removing it. What would actually delete it is a discriminated value, which is a redesign of
 * how a vnode carries attributes.
 */
function setNextOnenhancedNode(
  enhancedNode: EnhancedHTMLNode,
  name: string,
  value: any,
  onServer: boolean,
  fresh = false,
) {
  // Here rather than at vnode creation, because this is where the value is FINAL — anything that
  // was going to normalise it already has.
  if (__DEV__) checkBooleanAttribute(enhancedNode.nodeName, name, value);

  /**
   * A boolean attribute carries no value, so `true` is written as the empty string.
   *
   * `disabled="true"` behaves correctly — a browser reads only whether the attribute is THERE — but
   * it is not what HTML says, and the word sits in every served page for nothing to read. It also
   * makes markup that does not round-trip: read the same element back through `outerHTML` in a
   * browser and it says `disabled=""`.
   *
   * Keyed on the NAME, not on the value being a boolean. `aria-hidden={true}` must stay
   * `aria-hidden="true"` — ARIA attributes are enumerated strings, and the empty one means neither
   * true nor false — and a `data-*` flag is data that something reads back.
   */
  if (value === true && isBooleanAttribute(name)) value = "";

  // Nor are an `<input>`'s defaults attributes of those names: `writeDefaults` writes them.
  if ((name === "defaultValue" || name === "defaultChecked") && enhancedNode.nodeName === "INPUT") return;

  if (name === "ref") {
    // Remembered on the node so unmount can clear it. Without that, `current`
    // kept pointing at a detached element: `if (ref.current) ref.current.focus()`
    // silently did nothing, and the whole subtree stayed reachable.
    // One it already holds is not handed over again: an update hands a ref nothing, and a callback is
    // told only when the element takes the ref or lets go of it.
    const previous = enhancedNode[REF_SYM];
    if (previous === (value ?? undefined)) return;
    if (previous !== undefined) letGoOfRef(enhancedNode);
    if (value == null) return;
    if (onServer) builtByServer(enhancedNode, levels[levels.length - 1]?.owner ?? rendering);
    takes(value, enhancedNode);
    enhancedNode[REF_SYM] = value;
    if (fresh && levels.length > 0 && !(value instanceof Ref)) {
      // Recorded, then handed at once: a level that throws — its `setCurrent` too — lets go of it as of any
      // ref (`dropCallbacks`).
      held.push({
        ref: value,
        element: enhancedNode,
        callback: undefined,
        ran: true,
        before: currentOf(value),
        at: held.length,
      });
      hand(value, enhancedNode);
    } else if (fresh && levels.length > 0 && value instanceof Ref) {
      if (value.current !== enhancedNode) {
        const entry = {
          ref: value,
          element: enhancedNode,
          before: value.current,
          callback: setCurrentOnly(value, enhancedNode),
          ran: false,
          at: held.length,
        };
        held.push(entry);
        waiting.push(entry);
      }
    } else hand(value, enhancedNode);
    return;
  }

  /**
   * State this element keeps in a PROPERTY, with no attribute of that name to write it in.
   *
   * A checkbox's `indeterminate`, a media element's `volume`. Writing the attribute puts a word in
   * the document that nothing reads while the element goes on holding what it held before, so the
   * property is the whole answer and there is nothing to serialize.
   *
   * A table rather than a branch each, because the next one is a row. The list is in
   * `@ramonda/dom-facts`, with the rest of what this package and the checker agree about.
   *
   * The consequence, which is HTML's and not ours: none of this survives a server render. A checkbox
   * arrives unchecked rather than mixed and becomes mixed when hydration runs this line. There is
   * nowhere in markup to say it. `<select>` and `<textarea>` escape that only because their state
   * can be written as a CHILD — which is why each is a component rather than a row here.
   */
  if (keptInAProperty(enhancedNode.nodeName, name)) {
    if (name in enhancedNode) (enhancedNode as unknown as Record<string, unknown>)[name] = value;
    return;
  }

  if (name === "value") {
    // Both, because they say different things about the same element: the property is the value NOW,
    // and the attribute is the one it started with — which is also the only half a server render can
    // serialize. Not the property while an input method is composing in the field: writing it would
    // cancel the word, and the field shows the model once the word ends — see `composingIn`. Nor on an
    // `<input>` that already shows the model: a number field with `-` typed on the way to `-3` reports
    // `""`, the model holds `""`, and writing `""` back would take the `-` away — see `showsTheModel`.
    const input = enhancedNode.nodeName === "INPUT";
    const shown = input && showsTheModel(enhancedNode as unknown as HTMLInputElement, value);
    if (!shown && (!input || !composingIn(enhancedNode))) writeValue(enhancedNode, value, onServer);
    enhancedNode.setAttribute(name, value);
    return;
  }

  if (name === "checked" || name === "muted") {
    // The property as well as the attribute, for the dirty-checkedness reason
    // above: on a box the user has already clicked, the attribute is inert. The
    // attribute is still written so a server render and a hydrated page agree.
    //
    // `true` for any visible value: a boolean attribute is on when it is
    // PRESENT, so `checked=""` and even the mistaken `checked="false"` (RMD029)
    // mean a ticked box in HTML, and the property has to say the same thing or
    // the two disagree on the same element.
    //
    // `muted` is the same shape and was missing: the attribute went out and `.muted` stayed
    // `false`, so `<video muted>` played with sound — which is what an autoplaying video is not
    // allowed to do, and the browser blocks the play instead. On a media element the attribute is
    // the DEFAULT muted state, read when the element is parsed; the property is the state now.
    if (name in enhancedNode) (enhancedNode as unknown as Record<string, unknown>)[name] = true;
    enhancedNode.setAttribute(name, value);
    return;
  }

  if (name === "style") {
    enhancedNode.style.cssText = value;
    enhancedNode[STYLE_SYM] = value;
    return;
  }

  if (name === "key") {
    enhancedNode[KEY_SYM] = value;
    return;
  }

  /**
   * A listener is not an attribute, so `innerHTML` cannot serialize one — which is why attaching on
   * the server was harmless, and why it was left alone for a long time: skipping it looked like it
   * would cost the client a check to save work nobody sees.
   *
   * Measured, and it is worth it. 100 rows with four handlers each — 400 listeners — rendered in
   * 2.104 ms with them attached and 1.222 ms without: **42% of a listener-heavy server render**. The
   * cost on the client is one boolean already in hand, tested inside a branch that was about to make
   * two DOM calls anyway.
   */
  if (name.startsWith("on")) {
    if (onServer) return;

    const type = eventTypeOf(name);
    enhancedNode._listeners ??= {};
    const listeners = enhancedNode._listeners;

    /**
     * An `<input>`'s own handlers for the events its field answers are KEPT, not attached: its field
     * listener calls them, so it knows when they have returned — see `answerEdit`. Recorded among the
     * listeners all the same, so the next pass compares them as it does any.
     */
    if (enhancedNode.nodeName === "INPUT" && INPUT_OWN_EVENTS.has(type)) {
      listeners[name] = value;
      keepOwnHandler(enhancedNode as unknown as HTMLInputElement, name, type, value);
      return;
    }

    if (listeners[name]) {
      enhancedNode.removeEventListener(type, listeners[name]);
    }
    listeners[name] = value;
    enhancedNode.addEventListener(type, value);

    return;
  }

  putAttribute(enhancedNode, name, value, enhancedNode[IS_SVG] === true);
}

/**
 * An attribute that is a string to set — every name with no rule of its own above — written. What the
 * attribute diff writes for such a name, and what a compiled template's writer writes for one directly
 * (see `writeAttribute`), so the two cannot disagree about a name.
 */
function putAttribute(element: EnhancedHTMLNode, name: string, value: any, svg: boolean): void {
  if (name === "className") {
    // On an SVG element `className` is a READ-ONLY SVGAnimatedString, so the
    // assignment below throws "which has only a getter" and takes the whole
    // render down. The attribute is `class` on both, and setting it works
    // everywhere — the property is only used on HTML because it is faster.
    if (svg) element.setAttribute("class", value);
    else element.className = value;
    return;
  }

  /**
   * The twin of `className`, and it was missing.
   *
   * `concepts/jsx` states the pair as one rule — "`class` and `for` are keywords in JavaScript, so
   * JSX borrows the DOM property names instead: `className` and `htmlFor`" — and only half of it
   * was implemented. Measured before this was written: `<label htmlFor="a">` rendered
   * `htmlfor="a"` and `label.htmlFor` read `""`, because an HTML attribute is written through
   * `setAttribute`, which lowercases the name and has no idea that `htmlfor` was meant to be `for`.
   * The label was associated with nothing, in markup that typechecks and looks right.
   *
   * Written as the ATTRIBUTE rather than through the property, unlike `className` above: `for` is
   * an attribute on `<label>` and `<output>` and nothing else, so the property does not exist to
   * assign on the element somebody may have written it on by mistake.
   */
  if (name === "htmlFor") {
    element.setAttribute("for", value);
    return;
  }

  if (svg) {
    element.setAttributeNS(null, name, value);
    return;
  }

  element.setAttribute(name, value);
}

/** The removing half of {@link putAttribute}: the attribute a name writes, taken away. */
function takeAttribute(element: EnhancedHTMLNode, name: string, svg: boolean): void {
  if (name === "className") {
    // The DOM attribute is `class`; removing "className" would be a no-op.
    element.removeAttribute("class");
    return;
  }
  if (name === "htmlFor") {
    // Same again: the DOM attribute is `for`.
    element.removeAttribute("for");
    return;
  }
  if (svg) {
    element.removeAttributeNS(null, name);
    return;
  }
  element.removeAttribute(name);
}

/**
 * One attribute of a compiled template, written by the template's writer: a name with no rule of its own
 * (see `RULED_NAMES` in `@ramonda/build`), on an element that has none (`RULED_ELEMENTS`), so nothing
 * about it is kept but the value the writer last wrote — `previous`, `undefined` on a build. What the
 * attribute diff does for that one name, by the same tests: a value invisible on screen takes it away,
 * an equal one is left, one that may have changed in place is written again.
 */
export function writeAttribute(element: Element, name: string, next: unknown, previous: unknown, svg: boolean): void {
  if (isInvisibleOnScreen(next, name)) {
    if (!isInvisibleOnScreen(previous, name)) takeAttribute(element as EnhancedHTMLNode, name, svg);
    return;
  }
  if (attributesEqual(next, previous) && !changedInPlace(name, next)) return;
  if (__DEV__) checkBooleanAttribute(element.nodeName, name, next);
  putAttribute(element as EnhancedHTMLNode, name, next === true && isBooleanAttribute(name) ? "" : next, svg);
}

/**
 * A listener of a compiled template, written by its writer — on an element whose events have no rules of
 * their own (not an `<input>`, see `INPUT_OWN_EVENTS`); `type` is the event its name gives (`eventTypeOf`),
 * worked out where the template was compiled. Nothing is kept on the element: `previous` is the listener
 * the writer added last.
 *
 * The new one is added BEFORE the old one goes, so a value the DOM refuses throws with the old listener
 * still in place — and the writer's record says so (see `applyBlock`). Either order leaves the new
 * listener behind every other one of its type.
 */
export function writeListener(
  element: Element,
  type: string,
  next: unknown,
  previous: unknown,
  onServer: boolean,
): void {
  if (onServer || next === previous) return;
  if (!isInvisibleOnScreen(next, "on")) element.addEventListener(type, next as EventListener);
  if (!isInvisibleOnScreen(previous, "on")) element.removeEventListener(type, previous as EventListener);
}

/** Whether `element` holds a record of what the attribute diff wrote — none after a pass that threw. */
export function holdsARecord(element: Element): boolean {
  return (element as Written)[WRITTEN] !== undefined;
}

/** Lets go of `element`'s record, so the next pass reads the page: what a pass that threw leaves. */
export function forgetRecord(element: Element): void {
  (element as Written)[WRITTEN] = undefined;
}

/**
 * The DOM's name for each attribute the JSX spells differently — read back the way it was written. With no
 * prototype, as `ATTRIBUTE_OF_PROPERTY` has none: a page's attribute may be named `constructor`.
 */
const ALIASED_BACK: Readonly<Record<string, string>> = Object.assign(
  Object.create(null) as Record<string, string>,
  Object.fromEntries(Object.entries(ATTRIBUTE_OF_PROPERTY).map(([property, attribute]) => [attribute, property])),
);

function removeByQualifiedName(enhancedNode: EnhancedHTMLNode, name: string) {
  if (name === "key") {
    enhancedNode[KEY_SYM] = undefined;
    return;
  }
  takeAttribute(enhancedNode, name, enhancedNode[IS_SVG] === true);
}

function getPreviousFromenhancedNode(enhancedNode: EnhancedHTMLNode, name: string, value: any) {
  // NOT `style.cssText`: the browser normalizes what it stores, so comparing our
  // generated string against it never matched and the style was re-written on
  // every render. What we last wrote is the only thing worth comparing against.
  // `?? ""`: an element that never had a style must compare equal to an empty
  // one, or the first render writes `style=""` onto every host.
  if (name === "style") return enhancedNode[STYLE_SYM] ?? "";
  // A ref is compared with the one the element holds: one it holds is not handed over again.
  if (name === "ref") return enhancedNode[REF_SYM];
  return value;
}

/**
 * Whether a form control is SHOWING something other than what the model says.
 *
 * `value` and `checked` are the two attributes that stop describing their
 * element the moment a user touches it: typing changes `input.value` and leaves
 * the attribute where it was, and clicking a checkbox changes `.checked` and
 * makes the attribute inert for good (the dirty-checkedness flag). So an
 * attribute-only diff compares the model against a stale record of itself,
 * agrees, and writes nothing — while the control keeps showing whatever the user
 * left there. The model silently stops being what is on screen.
 *
 * Every name in `PROPERTY_TRUTH` is asked the same way: a media element's `muted`, whose attribute is
 * only its default, and a checkbox's `indeterminate`, which has no attribute at all.
 *
 * Asked IN ADDITION to the attribute comparison, never instead of it: the
 * attribute is what the element serializes, so it has to stay right for a server
 * render and for anything that reads the markup back.
 *
 * An untouched control's property already equals its attribute, so this answers
 * false for the ordinary case and nothing is written — which matters, because
 * writing `.value` sends the caret to the end and doing that on every unrelated
 * render would be its own bug.
 */
function formPropertyDiverged(enhancedNode: EnhancedHTMLNode, name: string, next: unknown): boolean {
  // `value` and the names in `PROPERTY_TRUTH`, as comparisons: this is asked of every equal attribute.
  if (name !== "value" && name !== "checked" && name !== "muted" && name !== "indeterminate") return false;
  if (!(name in enhancedNode)) return false;
  // On the elements whose property it is: a custom element's `muted` may read back as anything, and asked
  // of it, a getter that never says `true` would be written on every pass.
  if (name === "indeterminate" && enhancedNode.nodeName !== "INPUT") return false;
  if (name === "muted" && enhancedNode.nodeName !== "VIDEO" && enhancedNode.nodeName !== "AUDIO") return false;

  const live = (enhancedNode as unknown as Record<string, unknown>)[name];
  // A boolean attribute is on when it is PRESENT, so any visible value means a
  // ticked box — `checked=""` and the mistaken `checked="false"` (RMD029) both.
  // `muted` and `indeterminate` the same way — see `PROPERTY_TRUTH`.
  if (name !== "value") return live !== true;
  // A number field's `1.50` already shows the model's 1.5 — see `showsTheModel`.
  if (enhancedNode.nodeName === "INPUT") return !showsTheModel(enhancedNode as unknown as HTMLInputElement, next);
  return !attributesEqual(next, live);
}

function getAllFromNode(enhancedNode: EnhancedHTMLNode): Record<string, any> {
  const nodeAttributes: Record<string, any> = record();

  /**
   * Handed back under the name the JSX WROTE, which is why `_listeners` is keyed by it.
   *
   * It used to hold the event TYPE and rebuild the name here, as `on` + the type with its first
   * letter capitalised. That matched while the types spelled events `on${Capitalize<name>}` and
   * stopped the moment they stopped: `click` came back as `onClick`, the next render's attributes
   * said `onclick`, the two never compared equal — so every listener on the page was removed and
   * re-attached on every render. Measured, two renders: `removes: click,my-event,click,my-event`.
   *
   * No rebuilding now, so nothing can be ambiguous either: `on:my-event` and `onmy-event` are two
   * different attributes that happen to name one event, and a reconstruction from the type could
   * only ever guess which was written.
   */
  if (enhancedNode._listeners) {
    Object.assign(nodeAttributes, enhancedNode._listeners);
  }

  const keyValue = enhancedNode[KEY_SYM];
  if (keyValue != null) nodeAttributes.key = keyValue;

  for (const item of enhancedNode.attributes) {
    // Read back under the name the JSX writes, so a diff compares like with like. Both aliases
    // normalize, because both are written in the source and both arrive here as the DOM's name.
    const name = ALIASED_BACK[item.name] ?? item.name;
    nodeAttributes[name] = item.value;
  }

  return nodeAttributes;
}

function removePreviousFromenhancedNode(
  enhancedNode: EnhancedHTMLNode,
  previousAttributes: NodeAttributes,
  nextAttributes: NodeAttributes,
) {
  for (const name in previousAttributes) {
    // Its own: a page's attribute may be named `constructor`, which every object answers otherwise.
    const nextAttribute = Object.hasOwn(nextAttributes, name) ? nextAttributes[name] : undefined;

    if (!isInvisibleOnScreen(nextAttribute, name)) continue;
    // Nothing was written for it last pass either — a record keeps a name it held as `undefined` or
    // `false`, which the page never had — so there is nothing to take away.
    if (isInvisibleOnScreen(previousAttributes[name], name)) continue;

    // No attribute to take away: a dropped ref is let go by `releaseDroppedRef`.
    if (name === "ref") continue;

    if (name.startsWith("on")) {
      const listeners = enhancedNode._listeners ?? {};
      const type = eventTypeOf(name);
      if (enhancedNode.nodeName === "INPUT" && INPUT_OWN_EVENTS.has(type)) {
        keepOwnHandler(enhancedNode as unknown as HTMLInputElement, name, type, undefined);
      } else {
        enhancedNode.removeEventListener(type, previousAttributes[name]);
      }
      delete listeners[name];
    } else if (enhancedNode.nodeName === "INPUT" && (name === "defaultValue" || name === "defaultChecked")) {
      // Written as `value` / `checked` (see `writeDefaults`), so that is what goes when the render stops
      // naming the default — unless this pass writes that attribute itself. Not `writeDefaults`' question
      // (does a model hold the field): `checked={false}` holds it and writes no attribute.
      const written = name === "defaultValue" ? "value" : "checked";
      if (isInvisibleOnScreen(nextAttributes[written], written)) removeByQualifiedName(enhancedNode, written);
    } else if (!heldAsADefault(enhancedNode, name, nextAttributes)) {
      removeByQualifiedName(enhancedNode, name);
    }
  }
}

/**
 * Takes away what only the server wrote on an element a compiled block adopts — an attribute `next` does
 * not name, the exposed request's stamp among them — by the attribute diff's own removal, which keeps
 * what it keeps: an attribute a default holds (see {@link heldAsADefault}).
 *
 * What `next` names is matched folded on an HTML element, where the parser folded the page's names, and
 * as written on an SVG one, where it did not: a block writes its baked attributes once, so one the diff
 * took away for its spelling would not come back.
 */
export function dropServerOnly(element: Element, next: NodeAttributes, svg: boolean): void {
  const named = new Set<string>();
  for (const name in next) named.add(attributeWrittenBy(name, svg));
  const page: NodeAttributes = record();
  for (const attribute of Array.from(element.attributes)) {
    if (!named.has(attributeWrittenBy(attribute.name, svg))) {
      page[ALIASED_BACK[attribute.name] ?? attribute.name] = attribute.value;
    }
  }
  removePreviousFromenhancedNode(element as unknown as EnhancedHTMLNode, page, next);
}

/**
 * An `<input>`'s `value` or `checked` attribute that its `defaultValue` or `defaultChecked` holds:
 * `writeDefaults` writes it, and only when the default changes. Taken away here and written back
 * there, a radio's `checked` would turn the default back on and the user's pick off, on every pass.
 *
 * An `<option>`'s `selected` is its `Select`'s, the same way, while the render says nothing of it — the
 * types refuse it on the option. Taken away on hydration and written back by the select, it took the
 * option the reader picked before the script arrived. One the render does say, past the types, is the
 * render's to take away.
 */
function heldAsADefault(enhancedNode: EnhancedHTMLNode, name: string, nextAttributes: NodeAttributes): boolean {
  if (enhancedNode.nodeName === "OPTION") return name === "selected" && !("selected" in nextAttributes);
  if (enhancedNode.nodeName !== "INPUT") return false;
  // Exactly when `writeDefaults` writes it: a default beside the model's `value` or `checked` is not.
  if (name === "value") return "defaultValue" in nextAttributes && nextAttributes.value == null;
  if (name === "checked") return "defaultChecked" in nextAttributes && typeof nextAttributes.checked !== "boolean";
  return false;
}

/**
 * Whether this render is saying the attribute should not be there at all.
 *
 * `false` normally means that, and has to: a boolean attribute is on whenever it is PRESENT, so
 * removing it is the only way to turn `disabled` off.
 *
 * An ARIA state is the exception, and the name is what tells them apart. `aria-expanded` is an
 * enumerated STRING with three answers — `"true"`, `"false"`, and absent for "this element has no
 * such state" — so removing it on `false` throws away the middle one and says something else
 * instead. A collapsed control read as having no expandable state at all.
 */
export function isInvisibleOnScreen(val: unknown, name: string): boolean {
  if (val === undefined || val === null) return true;
  if (val !== false) return false;
  return !name.startsWith("aria-");
}

/**
 * Lowercased first, because the DOM does it anyway.
 *
 * `setAttribute` lowercases the name it stores, so `readOnly={true}` becomes the attribute
 * `readonly` — and testing the JSX spelling against the list missed it, writing the very
 * `readonly="true"` this rule exists to stop. `checkBooleanAttribute` has always lowercased, so the
 * two disagreed about the same name: the diagnostic recognised it and the writer did not.
 *
 * The types reject the camelCase name outright — `RamondaArgs` keys on `Lowercase<string>`, so
 * `autoFocus` is not a property that exists — which leaves the ways a type cannot see: a spread whose
 * shape is loose, a JavaScript file, a base class widened by a cast. That is the reach a runtime rule
 * is for.
 */
function isBooleanAttribute(name: string): boolean {
  return BOOLEAN_ATTRIBUTES.has(name) || BOOLEAN_ATTRIBUTES.has(name.toLowerCase());
}

// DOM attribute values are always strings. When both sides are primitives we
// compare their string form so a numeric/boolean next value (e.g. 0, true) is
// not needlessly re-applied against its already-stored string ("0", "true").
// Objects/functions (ref, event handlers) are compared by identity.
function isPrimitive(val: unknown): boolean {
  return val === null || (typeof val !== "object" && typeof val !== "function");
}

/**
 * An attribute VALUE that is an object is the same object after it changes in place — a `URL` whose
 * `searchParams` were set — so being the one written last says nothing about the string it makes: it is
 * written on every pass, as it was while the page, which holds that string, was what the diff compared
 * with. A listener is not a value: an `on…` object (`{ handleEvent }`) is the same listener while it is
 * the same object, and re-adding it would move it behind every listener added since.
 */
// A `ref` is an object too, and is applied on every pass on its own account — see
// `getPreviousFromenhancedNode`.
export function changedInPlace(name: string, next: unknown): boolean {
  // `null` never reaches here: the loop skips a value invisible on screen first.
  return typeof next === "object" && !name.startsWith("on");
}

function attributesEqual(next: unknown, previous: unknown): boolean {
  if (next === previous) return true;
  if (isPrimitive(next) && isPrimitive(previous)) {
    return String(next) === String(previous);
  }
  return false;
}
