import type {
  HashParamsUpdater,
  NavigateOptions,
  PartialNavigateOptions,
  RouterState,
  SearchParamsUpdater,
  StateUpdater,
} from "./types";
import { buildUrl, keepUnchanged, parseUrlString, writeHashScope } from "./urlUtils";

/**
 * How the navigator reaches the route state. Deliberately just two functions
 * rather than a `State`: the <Router> holds its route state in a plain `@state`
 * field, so the signal stays an implementation detail and `State` never appears
 * in anything an app touches.
 *
 * `read()` must be synchronously freshest — the whole race-free updater design
 * rests on it.
 */
export interface RouteStateAccess {
  read(): RouterState;
  write(next: RouterState): void;
}

/**
 * Imperative navigation, scoped to one <Router>.
 *
 * This used to be a module-level singleton, so any code anywhere could call
 * `router.push(...)`. Convenient, and wrong on the server: a module global is
 * shared by every concurrent request, so two requests rendering different URLs
 * would trample each other's route state. The store now belongs to the <Router>
 * instance and reaches components through context — one store per render tree.
 *
 * The price is that navigation is only reachable where the context is: from a
 * component or hook, via `this.use(Navigator)`.
 *
 * A single `@state` field carries the route state. Reading it gives the
 * synchronously updated latest value (what race-free updaters need) AND writing it
 * re-renders — one field doing both jobs, with no separate synchronous ref and no
 * module-level global to keep in sync.
 */
export interface RouterNavigator {
  /**
   * THE single channel for every state change — declarative (<Link>) and
   * imperative (push / updateSearchParams / …) alike. The updater receives the
   * freshest state, so two near-simultaneous changes serialize instead of
   * clobbering each other.
   *
   * There is no separate "route transition" phase and no async segment loading:
   * every change is set-state + sync-history. Whether the route COMPONENT swaps is
   * decided downstream and purely by `baseUrl` — a <RouteOutlet> re-matches only
   * when the path changes, so a query- or hash-only change updates its readers
   * without touching the matched route.
   */
  updateState(updater: StateUpdater, options?: NavigateOptions): void;
  push(href: string, opts?: { scroll?: boolean }): void;
  replace(href: string, opts?: { scroll?: boolean }): void;
  /**
   * Change ONLY the query params, race-free. The functional form receives the
   * freshest params, so two filters changed in the same tick serialize instead of
   * clobbering — the second reads the first's write. `baseUrl` is untouched, so no
   * route re-match happens. Stays in place unless `scroll: true` is passed.
   */
  updateSearchParams(next: SearchParamsUpdater, opts?: PartialNavigateOptions): void;
  /**
   * Change ONLY one owner's keys in the hash, same race-free contract as updateSearchParams. The
   * updater is handed those keys and returns them; a key that changes clears what it owns. `owner` is
   * where the caller's `<HashLevel of>`s put it — `""`, the top, with none.
   */
  updateHashParams(next: HashParamsUpdater, opts?: PartialNavigateOptions, owner?: string): void;
  back(): void;
  forward(): void;
}

/**
 * Builds the navigation API over one store. Stable for that store's lifetime.
 *
 * `onServerRedirect` is passed only during a server render (the <Router> captures
 * it from core at construction; it is `undefined` on the client). When present,
 * every navigation is treated as "this request belongs at another URL": it is
 * recorded for the server to answer with a redirect, and nothing else happens —
 * no history to push, and no point re-rendering a tree the response will discard.
 */
export function createNavigator(store: RouteStateAccess, onServerRedirect?: (url: string) => void): RouterNavigator {
  function updateState(updater: StateUpdater, options: NavigateOptions = {}): void {
    const prev = store.read(); // freshest, synchronous
    const next = keepUnchanged(prev, updater(prev));
    const url = buildUrl(next);

    if (onServerRedirect) {
      onServerRedirect(url);
      return;
    }

    store.write(next); // sync update + notifies subscribers → re-render

    if (options.replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);

    // Scroll is now an explicit choice with no hidden default here: each caller
    // resolves its own default (a full navigation → true, an in-place update →
    // false) and passes a definite boolean.
    if (options.scroll === true && typeof window.scrollTo === "function") {
      window.scrollTo(0, 0);
    }
  }

  /**
   * On a server the address comes from the route state and never from `location`: a guard that awaited its check
   * asks from outside its page's work, where `location` is no page's.
   */
  const parse = (href: string, from: RouterState): RouterState =>
    onServerRedirect ? parseUrlString(href, new URL(buildUrl(from), "http://localhost").href) : parseUrlString(href);

  return {
    updateState,
    push(href, opts) {
      // A real navigation to another page — scroll to the top unless told not to.
      updateState((prev) => parse(href, prev), { scroll: opts?.scroll !== false });
    },
    replace(href, opts) {
      updateState((prev) => parse(href, prev), {
        replace: true,
        scroll: opts?.scroll !== false,
      });
    },
    updateSearchParams(next, opts = {}) {
      updateState(
        (prev) => ({
          ...prev,
          queryParams: typeof next === "function" ? next(prev.queryParams) : next,
        }),
        { replace: opts.replace, scroll: opts.scroll === true },
      );
    },
    updateHashParams(next, opts = {}, owner = "") {
      updateState(
        (prev) => {
          const scopes = prev.hashScopes;
          // A copy: an updater that changes `prev` and returns it handed back the router's own record,
          // which then compared equal to itself and read as no change. Found by the final review.
          const own = { ...scopes[owner] };
          return {
            ...prev,
            hashScopes: writeHashScope(scopes, owner, typeof next === "function" ? next(own) : next),
          };
        },
        { replace: opts.replace, scroll: opts.scroll === true },
      );
    },
    // A server has no session history.
    back() {
      if (!onServerRedirect) window.history.back();
    },
    forward() {
      if (!onServerRedirect) window.history.forward();
    },
  };
}

function refuse(): never {
  throw new Error(
    "[Ramonda Router] Navigation was attempted with no <Router> above this component. " +
      "The route store belongs to a <Router> instance and reaches components through context, " +
      "so navigation only works inside its tree. Mount a <Router> at the root of your app.",
  );
}

/**
 * Stands in when a Link or Navigator has no <Router> above it. Throwing beats
 * doing nothing quietly: without a Router there is no store to navigate.
 */
export const detachedNavigator: RouterNavigator = {
  updateState: refuse,
  push: refuse,
  replace: refuse,
  updateSearchParams: refuse,
  updateHashParams: refuse,
  back: refuse,
  forward: refuse,
};
