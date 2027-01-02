/**
 * The DOM a server render runs into.
 *
 * Ramonda's server render builds real DOM elements, so Node needs a document. This installs a fresh
 * one, seeded at the request URL — which is also how the router learns which page it is on.
 *
 * **linkedom rather than jsdom.** It needs no Node built-in, which is what lets the same render run
 * on an edge runtime, and it builds a document in 0.018 ms against jsdom's 4.814 — a cost paid on
 * every request. Measured on a 30-row page against a production core build: 0.662 ms per request
 * against 8.530 ms, and end to end on a live dynamic route, 2.97 ms against 9.49 ms.
 *
 * It ships from here because it did not, once: a project's `server.mjs` and its
 * `scripts/prerender.mjs` each had an installer, the server was moved to linkedom, the prerender
 * step was left on jsdom, and a scaffolded build died with `ERR_MODULE_NOT_FOUND` after bundling
 * successfully. Two copies of something this fiddly drift.
 */

import { parseHTML } from "linkedom";

/** What the DOM's global names stand for. */
type Names = Map<string, unknown>;

/** The latest install: the DOM of whichever page is asked for next. */
let latest: Names = new Map();

/** What `globalThis` answers with now. */
let shown: Names = latest;

/** The installs that a page has been rendered on. */
const rendered = new WeakSet<Names>();

/** The installs for one page each, as against a DOM that a build walks a whole site on. */
const forOnePage = new WeakSet<Names>();

/** The installs that pages are being rendered on, and how many on each. */
const running = new Map<Names, number>();

/**
 * Where core takes the DOM a page is rendered on. `Symbol.for` and not an export, so core does not depend on
 * this package. Core spells the same key, in `hydration/ssr.ts`.
 *
 * Pages render side by side, so the global names stand for a page only while a piece of its own work runs, which is
 * synchronous: a render, a `@created`, a `@mounted` up to its first `await`. Between the pieces they stand for
 * nobody's page — see {@link nobodys}.
 */
const PAGE_DOM = Symbol.for("@ramonda/server:page-dom");

function pageDom() {
  const mine = latest;
  if (mine.get("document") === undefined) return undefined;
  // It has had its page, and others render on theirs: whoever asks now may be any of them, and would be given the
  // address of the visitor who came last.
  const isOthers = running.size > (running.has(mine) ? 1 : 0);
  if (isOthers && rendered.has(mine) && forOnePage.has(mine)) {
    throw new Error(
      "[ramonda] A page was asked for with no DOM of its own while others are being rendered. " +
        "Call `installDom(url)` right before it, with nothing awaited in between.",
    );
  }
  return {
    document: mine.get("document"),
    begin() {
      rendered.add(mine);
      if (running.size === 0) shown = nobodys();
      running.set(mine, (running.get(mine) ?? 0) + 1);
    },
    end() {
      const left = (running.get(mine) ?? 1) - 1;
      if (left > 0) running.set(mine, left);
      else running.delete(mine);
      // One for a whole site is the caller's between the pages. One for a page has had it, and what another visitor's
      // page left running would read its address.
      if (running.size === 0) shown = rendered.has(latest) && forOnePage.has(latest) ? nobodys() : latest;
    },
    enter() {
      const before = shown;
      shown = mine;
      // Something else on this server may have put a `document` of its own there.
      if (globalThis.document !== mine.get("document")) writeNames(mine);
      return () => {
        shown = before;
      };
    },
  };
}

/** A name whose value is made when it is asked for, and which cannot be replaced. */
class Made {
  constructor(readonly make: () => unknown) {}
}

let nobody: Names | undefined;

/**
 * What the names stand for while pages render and none of them is running: an empty document at the address `/`.
 *
 * Whoever asks for the address there usually means their own page, and after an `await` nothing says which page that
 * is. Before this, they were given another visitor's. So it is logged, once for each name.
 *
 * Logged and not refused, because a module may be imported at such a moment, as a lazy part of a page is, and may
 * read the address or the title as it loads. Node keeps a module that threw, so that part would stay broken until a
 * restart. And thrown from a timer, or from anything else nobody waits for, an error ends the process. A component that
 * reads the address is reported before it ships, by `ramonda-check`.
 *
 * **Nothing written to these is kept.** One visitor's code would leave it for another's to read: a cookie, an address, a
 * node in the body. So `document` and `window` are new each time they are asked for, which costs a fiftieth of a
 * millisecond at a moment when hardly anybody asks, and `location` and `history` do not change. A name of the app's
 * own, `window.user = …`, is a global variable on a server, here and in a page: linkedom writes it to `globalThis`.
 */
function nobodys(): Names {
  if (nobody !== undefined) return nobody;
  const names: Names = new Map();
  const said = new Set<string>();
  const say = (name: string, advice: string) => {
    if (said.has(name)) return;
    said.add(name);
    // An `Error`, for the stack that says where.
    console.error(
      new Error(
        `[ramonda] \`${name}\` was used on the server where no page is running. Pages render side by side there, so ` +
          `after an \`await\` nothing says which page this is. ${advice}`,
      ),
    );
  };

  for (const [name, value] of addressNames("http://localhost/")) {
    const note = () =>
      say(name, "It answers with `/` and does not change. Read it before the first `await` and keep it.");
    const ignored = () => {
      note();
      return true;
    };
    const unchanging = new Proxy(value, {
      get(target, key) {
        note();
        return Reflect.get(target, key) as unknown;
      },
      set: ignored,
      defineProperty: ignored,
      deleteProperty: ignored,
    });
    names.set(name, new Made(() => unchanging));
  }

  const noteTitle = () => say("document.title", "It is empty, and stays so. Set a title with `Head`.");
  const withNoTitle = (document: unknown) =>
    Object.defineProperty(document, "title", {
      get() {
        noteTitle();
        return "";
      },
      set: noteTitle,
    });
  names.set("document", new Made(() => withNoTitle(emptyDocument())));
  names.set("window", new Made(emptyWindowOfTheSameKind));
  nobody = names;
  return names;
}

/** The windows made here, as against one the caller brought. */
const ours = new WeakSet<object>();

function isOurs(names: Names): boolean {
  return ours.has(names.get("window") as object);
}

function emptyWindow(): Record<string, unknown> {
  const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
  const window = (dom.window ?? dom) as unknown as Record<string, unknown>;
  ours.add(window);
  return window;
}

/**
 * Of the same kind as the page's: a jsdom refuses a node that another DOM made, and its elements are instances of its
 * own classes. Those stay as the last install left them, see {@link answerFor}.
 */
function emptyDocument(): unknown {
  // linkedom has no `implementation`, and one linkedom takes the nodes of another.
  const { implementation } = latest.get("document") as { implementation?: DOMImplementation };
  return implementation?.createHTMLDocument("") ?? emptyWindow().document;
}

/** Nothing is dispatched on nobody's window, so nothing is listened to. */
const noEvents: Record<string | symbol, unknown> = Object.assign(Object.create(null), {
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => true,
});

/**
 * A window with `document` and the address as they stand on `globalThis`, where a write goes too. What a server has no
 * global for comes from an empty window. Of a DOM the caller brought there is none to be had, so from that one only its
 * classes are taken: its listeners and its storage are a page's.
 */
function emptyWindowOfTheSameKind(): unknown {
  const like = (isOurs(latest) ? emptyWindow() : latest.get("window")) as Record<string | symbol, unknown>;
  const everywhere = globalThis as unknown as Record<string | symbol, unknown>;
  const isClass = (key: string | symbol) => typeof key === "string" && /^[A-Z]/.test(key);
  return new Proxy({} as Record<string | symbol, unknown>, {
    has: (_, key) => key in everywhere || key in noEvents || (isClass(key) && key in like),
    get(_, key) {
      if (key in everywhere) return everywhere[key];
      if (key in noEvents) return noEvents[key];
      return isClass(key) ? like[key] : undefined;
    },
    set(_, key, value) {
      everywhere[key] = value;
      return true;
    },
    deleteProperty: (_, key) => Reflect.deleteProperty(everywhere, key),
    defineProperty: (_, key, how) => Reflect.defineProperty(everywhere, key, { ...how, configurable: true }),
  });
}

/**
 * Each name is written to `globalThis` once, and answers from the page that is `shown`. Going from one page to another,
 * which happens for each piece of their work, is then one assignment. Writing the values themselves was measured: a
 * page of 30 rows took 12 % longer, because the engine throws away what it has compiled for a global that changes.
 */
const answers = new Map<string, { get(): unknown; set(value: unknown): void }>();

function answerFor(name: string) {
  let answer = answers.get(name);
  if (answer === undefined) {
    answer = {
      get() {
        // What nobody's page has none of, a class of the DOM's say, is as the last install left it.
        const value = shown.get(name) ?? (shown === nobody ? latest.get(name) : undefined);
        return value instanceof Made ? value.make() : value;
      },
      // A page's own, as the rest of its DOM is, and kept from nobody's.
      set(value) {
        if (shown !== nobody) shown.set(name, value);
      },
    };
    answers.set(name, answer);
  }
  return answer;
}

/**
 * `defineProperty`, not assignment: Node ships `navigator` and `location` as getter-only globals, so
 * `globalThis.location = …` throws outright. And by what is there, because a test that cleans up takes the names away.
 */
function writeNames(names: Names): void {
  for (const name of names.keys()) {
    const { get, set } = answerFor(name);
    if (Object.getOwnPropertyDescriptor(globalThis, name)?.get === get) continue;
    Object.defineProperty(globalThis, name, { get, set, configurable: true, enumerable: false });
  }
}

/** The names a rendering component may reach for. Copied across only when the DOM supplies them. */
const GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Comment",
  "DocumentFragment",
  "CustomEvent",
  "Event",
  "PopStateEvent",
  "DOMParser",
] as const;

/** What a render is given back, so it can be shut down without knowing what built it. */
export interface DomHandle {
  close(): void;
}

export interface WindowOptions {
  /**
   * Whose `location` and `history` the render sees.
   *
   * `"request"` (the default) builds both from `url`: the DOM has none, and each render is one
   * request at one URL. `"dom"` takes the DOM's own pair, for a DOM that has a working one — jsdom's
   * `pushState` moves its location, which is how a sequential prerender walks a whole site on a
   * single document, changing the URL between pages rather than building one per page.
   */
  navigation?: "request" | "dom";
}

/**
 * A window's globals installed onto `globalThis`, for a DOM this module did not build.
 *
 * Separated from `installDom` so a caller can bring its own: a jsdom, to measure one implementation
 * against the other on the same app, or to prerender a site on one document. Nothing in the
 * framework needs either; diagnosing a difference that shows up under only one implementation, and
 * building a static site, do.
 */
export function installWindow(
  url: string,
  source: Record<string, unknown>,
  { navigation = "request" }: WindowOptions = {},
): void {
  // On top of the last one: a name this DOM lacks stays as it was.
  const names = new Map(latest);
  for (const name of GLOBALS) {
    if (source[name] !== undefined) names.set(name, source[name]);
  }

  /**
   * `location` and `history`, from whichever of the two places the caller named.
   *
   * **The choice is an argument and not a sniff, because sniffing does not work here.** linkedom's
   * window falls through to `globalThis` for anything it does not define, so once a `location` has
   * been installed for one render, the NEXT window reports that same object as its own — including
   * to `hasOwnProperty`. A "use the DOM's if it has one" rule therefore reads as true from the
   * second request onward and pins every later render to the first request's URL. Measured, not
   * reasoned about: it is what broke the test above.
   *
   * `MouseEvent` and `getComputedStyle` are client-only. Nothing dispatches a click or measures a
   * box on a server; they exist so a module that merely NAMES one at import does not throw.
   */
  if (navigation === "dom") {
    // Refused rather than installed as `undefined`. `navigation: "dom"` is the caller ASSERTING
    // that this DOM has a working pair, and a render against `undefined` fails somewhere far from
    // here — in the router, reading a property of nothing, on whichever page happens to be first.
    if (source.location === undefined || source.history === undefined) {
      throw new Error(
        '[ramonda] navigation: "dom" needs a DOM with its own `location` and `history` (jsdom has ' +
          "both; linkedom has neither). Drop the option to have them built from the url instead.",
      );
    }
    names.set("location", source.location);
    names.set("history", source.history);
  } else {
    for (const [name, value] of addressNames(url)) names.set(name, value);
  }

  names.set("MouseEvent", source.MouseEvent ?? source.Event ?? Event);
  names.set("getComputedStyle", source.getComputedStyle ?? noStyle);
  names.set("requestAnimationFrame", nextFrame);
  names.set("cancelAnimationFrame", cancelFrame);

  latest = names;
  (globalThis as Record<symbol, unknown>)[PAGE_DOM] = pageDom;
  if (navigation === "request") forOnePage.add(names);
  if (running.size === 0) shown = names;
  writeNames(names);
}

// The same for each page, so they are made once.
const noStyle = () => ({ getPropertyValue: () => "" });
const nextFrame = (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0);
const cancelFrame = (id: number) => clearTimeout(id);

/** `location` and `history` at an address, for a DOM that has none of its own. */
function addressNames(url: string): [name: string, value: object][] {
  const parsed = new URL(url);
  const location = {
    href: parsed.href,
    origin: parsed.origin,
    protocol: parsed.protocol,
    host: parsed.host,
    hostname: parsed.hostname,
    port: parsed.port,
    pathname: parsed.pathname,
    search: parsed.search,
    hash: parsed.hash,
    toString: () => parsed.href,
  };
  // A server has no session history, and an empty one is the honest answer rather than a gap: a
  // router that pushes mid-render is describing navigation nobody can perform, which is pointless
  // rather than fatal. The calls are accepted and discarded so the render does not throw.
  const history = {
    length: 1,
    state: null,
    pushState() {},
    replaceState() {},
    back() {},
    forward() {},
    go() {},
  };
  return [
    ["location", location],
    ["history", history],
  ];
}

/**
 * Swaps in a fresh DOM for one render, and answers with a handle to shut it down.
 *
 * `close()` rather than the DOM itself: two implementations do not agree on what a window is, and a
 * caller reaching past this into `dom.window.close()` — jsdom's shape, not linkedom's — is what
 * broke every ISR and dynamic render once already.
 *
 * linkedom has nothing to close, and that is the point of it: `parseHTML` builds plain objects with
 * no timers and no event loop, so dropping the reference is the whole cleanup. The method exists so
 * that a DOM which DOES own one is a change to this file alone.
 */
export function installDom(url: string): DomHandle {
  installWindow(url, emptyWindow());
  return { close: () => {} };
}
