import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { Component, created, mounted, renderPage } from "@ramonda/core";
import type { RamondaNode } from "@ramonda/core";
import { allowDiagnostics, render } from "@ramonda/testing-library";
import { Router, RouteOutlet, Navigator } from "../Router";
import { scanComponentTree } from "../../../core/src/debug/inspector";
import { createRoutes } from "../match";

/**
 * The client's URL wins over whatever the server put in the state blob.
 *
 * `Router.routeState` is a plain `@state` field, and `@state` auto-persists —
 * `serialize.ts` collects STATE_KEYS, and hooks are walked recursively — so the
 * server's route travels to the client inside the blob and is restored there
 * BEFORE any client lifecycle runs.
 *
 * That is why `init()` re-reads the URL:
 *
 *   1. field initializer  -> parseUrl()      (the client's URL)
 *   2. restore from blob  -> the SERVER's route  ← overwrites (1)
 *   3. @created init()     -> parseUrl()      (the client's URL again)
 *
 * Without step 3 a client that hydrates at a different URL than the server
 * rendered — a cached page, a CDN serving one document for many paths, a client
 * redirect between request and hydration — keeps the server's route and renders
 * the wrong page with no error.
 *
 * A TODO on that line asked whether setting it twice was redundant. It is not —
 * but proving that took two tries, and the first try is the lesson:
 *
 * Removing step 3 and checking the RENDERED page passes. The first render is
 * correct anyway, because `RouteProvider`'s options are captured when the hook is
 * constructed (`useCommon` calls the options callback immediately), which is
 * before the blob is restored. So the DOM is right while `routeState` itself
 * holds the SERVER's route:
 *
 *   without step 3:  routeState.baseUrl = "/players"   rendered = home
 *   with step 3:     routeState.baseUrl = "/"          rendered = home
 *
 * A test that only reads the DOM cannot see that, and the whole router suite
 * stayed green with the line deleted. The state is the thing to assert, plus
 * what happens the first time anything reads it back.
 */

class Home extends Component {
  render() {
    return (
      <div>
        <span id="home">home</span>
      </div>
    );
  }
}

class Players extends Component {
  hook = this.use(Navigator);
  render() {
    return (
      <div>
        <span id="players">players</span>
      </div>
    );
  }
}

const routes = createRoutes({
  "/": <Home />,
  "/players": <Players />,
});

class App extends Component<{ children?: RamondaNode }> {
  router = this.use(Router);
  render() {
    return (
      <div>
        <RouteOutlet routes={routes} />
      </div>
    );
  }
}

function setUrl(pathname: string): void {
  window.history.pushState(null, "", pathname);
}

/** The Router hook's `routeState.baseUrl`, read off the live component tree. */
function baseUrlFrom(container: HTMLElement): string | undefined {
  const node = scanComponentTree(container)[0];
  const routerHook = node.hooks.find((h) => h.name === "Router");
  expect(routerHook).toBeDefined();
  return (routerHook?.state as { routeState?: { baseUrl?: string } })?.routeState?.baseUrl;
}

/**
 * There used to be a `withHydrated` helper here wrapping `unmount` in a
 * `finally`, because a cleanup after the assertions is skipped when one throws
 * and the surviving Router made every later test fail with "a second Router was
 * mounted". `render(ui, { hydrate: html })` takes the markup, owns the
 * container, and `@ramonda/testing-library` unmounts it after the test whether
 * it passed or not — so the helper is gone.
 */
describe("Router hydration", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    setUrl("/");
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("the client's URL wins over the route restored from the server", async () => {
    allowDiagnostics("RMD007"); // the test exists to show it
    // Server renders /players.
    setUrl("/players");
    const html = (await renderPage(<App />)).body;
    expect(html).toContain("players");

    // The document that reaches the browser is being hydrated at a DIFFERENT
    // path — the case the blob would otherwise win.
    setUrl("/");

    const { container } = render(<App />, { hydrate: html });

    expect(container.querySelector("#home")).toBeTruthy();
    expect(container.querySelector("#players")).toBeNull();

    // Re-measured 2026-07-22 with the re-read removed: `rendered: players |
    // routeState.baseUrl: /players`. The DOM is NOT right either way any more —
    // the `#home` assertion above now catches it first. That changed when
    // hydration started refreshing hook options after the state restore, which
    // means `RouteProvider` publishes the SERVER's route rather than the seed.
    // This assertion stays because it is the one that names the actual defect;
    // the one above only shows the consequence.
    expect(baseUrlFrom(container)).toBe("/");
  });

  /**
   * A page baked or cached by the previous router version carries the hash the old way, `hashTags`,
   * and no `hashScopes`. Served after a deploy, the new client restored it and threw in
   * `keepUnchanged`, so the app did not hydrate until the cache was purged. The URL is read again on
   * mount anyway, so a shape it does not know is treated as empty.
   */
  test("a blob from before hashScopes still hydrates, at the client's URL", async () => {
    setUrl("/players#tab=film");
    const html = (await renderPage(<App />)).body;
    expect(html).toContain("hashScopes");
    // The blob is JSON in the component's opening comment; rewritten to the old shape, as the old
    // router wrote it.
    const old = html.replace(/^<!--c0 (.*?)-->/, (_m, json: string) => {
      const blob = JSON.parse(json);
      const route = blob.hooks[0].state.routeState;
      delete route.hashScopes;
      delete route.hashParams;
      route.hashTags = [{ key: "tab", value: "film", level: 0 }];
      return `<!--c0 ${JSON.stringify(blob)}-->`;
    });
    expect(old).toContain("hashTags");
    expect(old).not.toContain("hashScopes");

    const { container } = render(<App />, { hydrate: old });
    expect(container.querySelector("#players")).toBeTruthy();
    expect(baseUrlFrom(container)).toBe("/players");
  });

  /**
   * And read BEFORE `Router.init` repairs it. The component that uses the Router runs its own
   * `@created` first — its method decorator registered before the field that uses the hook — so a read
   * there met the restored state as it was. A third review found the guards had been removed from the
   * readers and the repair left only in `init`.
   */
  test("a blob from before hashScopes can be read before the Router has re-read the URL", async () => {
    let seen: Record<string, string> | undefined;
    class Reads extends Component {
      @created({ env: "client" }) early(): void {
        seen = this.router.hashParams;
      }
      router = this.use(Router);
      render() {
        return (
          <div>
            <RouteOutlet routes={routes} />
          </div>
        );
      }
    }
    setUrl("/players#tab=film");
    const html = (await renderPage(<Reads />)).body;
    const old = html.replace(/^<!--c0 (.*?)-->/, (_m, json: string) => {
      const blob = JSON.parse(json);
      const route = blob.hooks[0].state.routeState;
      delete route.hashScopes;
      route.hashTags = [{ key: "tab", value: "film", level: 0 }];
      return `<!--c0 ${JSON.stringify(blob)}-->`;
    });
    expect(old).not.toContain("hashScopes");
    const { container } = render(<Reads />, { hydrate: old });
    expect(container.querySelector("#players")).toBeTruthy();
    // Read BEFORE `init` re-read the URL — after it, the hash would say `tab: "film"`. Without this the
    // test could pass with the read happening after the repair it exists to cover.
    expect(seen).toEqual({});
  });

  test("hydrating at the same URL keeps the server's route", async () => {
    setUrl("/players");
    const html = (await renderPage(<App />)).body;

    const { container } = render(<App />, { hydrate: html });

    expect(container.querySelector("#players")).toBeTruthy();
    expect(baseUrlFrom(container)).toBe("/players");
  });

  /**
   * DECIDED, and locked here: the Router re-reads the URL in its `@created`, not after hydration. A
   * child reading the hash in its own `@created` or `@mounted` must see the BROWSER's URL — the hash
   * never reaches the server, so the server rendered `/players` without `#tab=film`.
   *
   * Moving the re-read to a `@mounted` (fae9b74e, reverted in 40f0df92, and re-made once more in a
   * working tree since) makes the child see the server's URL: it fetches the wrong tab, and the page
   * only moves to the right one when the Router mounts. The price of the decision is RMD007 in
   * development when a render shows a hash or a query the server does not know; `routing/server.md`
   * shows the pattern that removes it. Router tests passed with the change and without it, which is
   * how it came back twice; this one fails with it.
   */
  test("a child reading the hash in @mounted sees the browser's URL, not the server's", async () => {
    allowDiagnostics("RMD007"); // the server could not render the hash; that is the price above
    let seen: Record<string, string> | undefined;
    class Tabbed extends Component {
      nav = this.use(Navigator);
      @mounted({ env: "client" }) load(): void {
        seen = this.nav.hashParams;
      }
      render() {
        return <span id="tabbed">tabbed</span>;
      }
    }
    const tabbed = createRoutes({ "/": <Home />, "/players": <Tabbed /> });
    class Shell extends Component {
      router = this.use(Router);
      render() {
        return (
          <div>
            <RouteOutlet routes={tabbed} />
          </div>
        );
      }
    }
    // The server sees the path only.
    setUrl("/players");
    const html = (await renderPage(<Shell />)).body;
    // The browser is on the same path, with a hash.
    setUrl("/players#tab=film");
    const { container } = render(<Shell />, { hydrate: html });
    expect(container.querySelector("#tabbed")).toBeTruthy();
    expect(seen).toEqual({ tab: "film" });
  });
});
