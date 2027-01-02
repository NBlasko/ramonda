// @vitest-environment node
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  Component,
  captureServerRedirect,
  created,
  Head,
  list,
  mounted,
  Portal,
  portalTarget,
  renderPage,
  renderStatic,
  requestContext,
  requestKey,
  ServerRedirect,
  state,
} from "@ramonda/core";
import { allowDiagnostics } from "@ramonda/testing-library";
import { installDom, installWindow } from "@ramonda/server";
// @ts-expect-error -- it has no types of its own, and the tests use one constructor.
import { JSDOM } from "jsdom";
import { Navigator, Router, RouteOutlet } from "../Router";
import { createRoutes } from "../match";

/**
 * Requests that arrive together, on the DOM a real server renders into.
 *
 * Each page has a DOM of its own, in place while a piece of its work runs, and waits for nobody else's data. Before
 * that, renders took turns: thirty visitors and an API that answers in 100 ms meant three seconds for the last one.
 * And before they took turns with their DOM, 80 of 100 answers were another visitor's page.
 */

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

class Greeting extends Component {
  private nav = this.use(Navigator);
  private head = this.use(Head, (self: Greeting) => ({ title: `to ${self.name}`, description: `d-${self.name}` }));
  @state loaded = "";
  get name() {
    return this.nav.params("/hello/:name").name;
  }
  @mounted async load() {
    await wait(3);
    this.loaded = `data of ${this.name}`;
  }
  render() {
    return (
      <p>
        {this.name}: {this.loaded}
        {/* Built after the wait, so from the document of that moment. */}
        {this.loaded ? <b>{window.location.pathname}</b> : null}
      </p>
    );
  }
}

const routes = createRoutes({ "/hello/:name": <Greeting />, "*": <p>none</p> });

class App extends Component {
  router = this.use(Router);
  render() {
    return (
      <main>
        <RouteOutlet routes={routes} />
      </main>
    );
  }
}

const NAMES = ["ana", "bob", "cat", "dan", "eva"];
const url = (name: string) => new URL(`http://localhost/hello/${name}`);
const text = (html: string | undefined) => html?.replace(/<!--.*?-->/gs, "").replace(/<[^>]+>/g, "");

function live(name: string) {
  installDom(url(name).href);
  return renderPage(<App />, { request: { url: url(name) } });
}

function baked(name: string) {
  installDom(url(name).href);
  return renderStatic(<App />, url(name));
}

afterEach(() => {
  for (const name of ["window", "document", "location", "history"]) {
    delete (globalThis as Record<string, unknown>)[name];
  }
});

/** A page that is baked until `ends` comes, so that what happens beside it does happen beside it. */
function bakedUntil(ends: Promise<unknown>) {
  class Waits extends Component {
    head = this.use(Head, () => ({ title: "innocent" }));
    @mounted load() {
      return ends;
    }
    render() {
      return <p>innocent</p>;
    }
  }
  installDom(url("bob").href);
  return renderStatic(<Waits />, url("bob"));
}

describe("requests that arrive together", () => {
  test("each gets its own page and its own head", async () => {
    const pages = await Promise.all(NAMES.map(live));
    NAMES.forEach((name, i) => {
      expect(text(pages[i].body)).toBe(`${name}: data of ${name}/hello/${name}`);
      expect(pages[i].title).toBe(`to ${name}`);
      expect(pages[i].head).toContain(`d-${name}`);
    });
  });

  test("also when one arrives while another waits for its data", async () => {
    const pages = await Promise.all(
      NAMES.map(async (name, i) => {
        await wait(i);
        return live(name);
      }),
    );
    expect(pages.map((page) => page.title)).toEqual(NAMES.map((name) => `to ${name}`));
    expect(pages.map((page) => text(page.body))).toEqual(NAMES.map((n) => `${n}: data of ${n}/hello/${n}`));
  });

  test("a page being baked for the cache and a live one do not meet", async () => {
    const pages = await Promise.all(NAMES.map((name, i) => (i % 2 ? baked(name) : live(name))));
    expect(pages.map((page) => page.title)).toEqual(NAMES.map((name) => `to ${name}`));
  });

  test("a render that fails leaves the next one its own page", async () => {
    class Broken extends Component {
      render(): never {
        throw new Error("broken");
      }
    }
    installDom(url("ana").href);
    const broken = renderPage(<Broken />);
    const next = live("bob");
    await expect(broken).rejects.toThrow("broken");
    expect((await next).title).toBe("to bob");
  });

  test("a request answered from what an earlier render left running gets its own page", async () => {
    let answer: ((page: ReturnType<typeof live>) => void) | undefined;
    const answered = new Promise<Awaited<ReturnType<typeof live>>>((done) => {
      answer = done;
    });
    class Starts extends Component {
      @mounted start() {
        setTimeout(() => {
          installDom(url("bob").href);
          expect(location.pathname).toBe("/hello/bob");
          answer?.(renderPage(<App />));
        }, 5);
      }
      render() {
        return <p>starts a timer</p>;
      }
    }
    installDom(url("ana").href);
    await renderPage(<Starts />);
    expect((await answered).title).toBe("to bob");
  });

  test("a state written from a shared connection's callback is shown on its own page", async () => {
    const pool: (() => void)[] = [];
    const answers = setInterval(() => pool.splice(0).forEach((done) => done()), 3);
    class Rows extends Component {
      @state ready = false;
      @mounted ask() {
        return new Promise<void>((done) => {
          pool.push(() => {
            this.ready = true;
            done();
          });
        });
      }
      render() {
        return <p>{this.ready ? <b>{window.location.pathname}</b> : null}</p>;
      }
    }
    try {
      installDom(url("ana").href);
      const first = renderPage(<Rows />);
      const second = live("bob");
      expect(text((await first).body)).toBe("/hello/ana");
      expect((await second).title).toBe("to bob");
    } finally {
      clearInterval(answers);
    }
  });

  test("a page that waited goes on in its own caller's async context", async () => {
    // An app may keep its signed-in user in one of its own.
    const { AsyncLocalStorage } = process.getBuiltinModule("node:async_hooks");
    const user = new AsyncLocalStorage<string>();
    class Account extends Component {
      @mounted load() {
        return wait(3);
      }
      render() {
        return <p>{user.getStore()}</p>;
      }
    }
    const pages = await Promise.all(
      NAMES.map((name) =>
        user.run(name, () => {
          installDom(url(name).href);
          return renderPage(<Account />);
        }),
      ),
    );
    expect(pages.map((page) => text(page.body))).toEqual(NAMES);
  });

  test("between the pieces of its work no page's address is in place, and after the last page the latest is", async () => {
    installDom(url("ana").href);
    const first = renderPage(<App />);
    installDom(url("bob").href);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(location.pathname).toBe("/");
    expect(window.location.href).toBe("http://localhost/");
    // Once, and not for each read.
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0][0])).toContain("Read it before the first `await`");
    logged.mockRestore();
    // What a lazy part of a page may do as its module loads.
    expect(document.createElement("div").nodeName).toBe("DIV");
    await first;
    expect(location.pathname).toBe("/hello/bob");
    // Once it is rendered too, what somebody left running does not find it.
    expect((await renderPage(<App />)).title).toBe("to bob");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(location.pathname).toBe("/");
    expect(document.cookie ?? "").toBe("");
    vi.mocked(console.error).mockRestore();
  });

  test("a page asked for with no DOM of its own, while others render, is refused and not given another's", async () => {
    let end: ((value?: unknown) => void) | undefined;
    const held = bakedUntil(new Promise((done) => (end = done)));
    const other = live("ana");
    await expect(renderPage(<App />)).rejects.toThrow("Call `installDom(url)` right before it");
    end?.();
    await Promise.all([held, other]);
  });

  test("a page that has failed does not wait for an answer that never comes", async () => {
    class Hangs extends Component {
      @mounted load() {
        return new Promise(() => {});
      }
      render() {
        return <i>hangs</i>;
      }
    }
    class Breaks extends Component {
      @state ready = false;
      @mounted async load() {
        await wait(1);
        this.ready = true;
      }
      render() {
        if (this.ready) throw new Error("broken late");
        return <p>waits</p>;
      }
    }
    installDom(url("ana").href);
    await expect(
      renderPage(
        <div>
          <Hangs />
          <Breaks />
        </div>,
      ),
    ).rejects.toThrow("broken late");
  });

  test("a `document` put in place by something else is not rendered into", async () => {
    const pages = ["ana", "bob"].map(live);
    installDom(url("cat").href);
    const other = document;
    Object.defineProperty(globalThis, "document", { value: other, configurable: true, writable: true });
    expect((await Promise.all(pages)).map((page) => page.title)).toEqual(["to ana", "to bob"]);
    expect(other.title).toBe("");
  });

  test("a guard that waited for its check still redirects, to an address beside its own page too", async () => {
    class Guarded extends Component<{ to: string }> {
      nav = this.use(Navigator);
      @mounted async guard() {
        await wait(2);
        this.nav.replace(this.props.to);
      }
      render() {
        return <p>secret</p>;
      }
    }
    for (const [from, to, lands] of [
      ["/hello/ana", "/login?from=a", "/login?from=a"],
      ["/hello/ana", "bob", "/hello/bob"],
      // As a browser resolves it: the slash at the end makes `/admin/` the folder.
      ["/admin/", "login", "/admin/login"],
    ]) {
      class Guard extends Component {
        router = this.use(Router);
        render() {
          return <Guarded to={to} />;
        }
      }
      installDom(`http://localhost${from}`);
      const guarded = renderPage(<Guard />);
      const beside = live("cat");
      await expect(guarded).rejects.toMatchObject({ name: "ServerRedirect", url: lands });
      expect((await beside).title).toBe("to cat");
    }
  });

  test("a guard under a router that was built after the data came redirects too", async () => {
    class Guarded extends Component {
      nav = this.use(Navigator);
      @mounted async guard() {
        await wait(1);
        this.nav.replace("bob");
      }
      render() {
        return <p>secret</p>;
      }
    }
    class Site extends Component {
      router = this.use(Router);
      render() {
        return <Guarded />;
      }
    }
    class Loads extends Component {
      @state ready = false;
      @mounted async load() {
        await wait(1);
        this.ready = true;
      }
      render() {
        return <div>{this.ready ? <Site /> : null}</div>;
      }
    }
    installDom(url("ana").href);
    await expect(renderPage(<Loads />)).rejects.toMatchObject({ name: "ServerRedirect", url: "/hello/bob" });
  });

  test("a guard's redirect wins over a render that throws in the same round", async () => {
    class Signed extends Component {
      @state user: { name: string } | undefined = { name: "ana" };
      private redirect = captureServerRedirect();
      @mounted async guard() {
        await wait(1);
        this.redirect?.("/login");
        this.user = undefined;
      }
      render() {
        return <p>{(this.user as { name: string }).name}</p>;
      }
    }
    installDom(url("ana").href);
    await expect(renderPage(<Signed />)).rejects.toMatchObject({ name: "ServerRedirect", url: "/login" });
  });

  test("a page that fails leaves no rejection behind that nobody hears", async () => {
    allowDiagnostics("RMD059");
    const heard: unknown[] = [];
    const listen = (reason: unknown) => void heard.push(reason);
    process.on("unhandledRejection", listen);
    try {
      class Kid extends Component {
        @mounted async load() {
          await wait(1);
          throw new Error("api down");
        }
        render() {
          return <p>kid</p>;
        }
      }
      class Breaks extends Component {
        render(): never {
          throw new Error("late");
        }
      }
      class Both extends Component {
        @state ready = false;
        @mounted async load() {
          await wait(1);
          this.ready = true;
        }
        render() {
          return (
            <div>
              {this.ready ? <Kid /> : null}
              {this.ready ? <Side /> : null}
            </div>
          );
        }
      }
      class Side extends Component {
        @state broken = false;
        @mounted show() {
          this.broken = true;
        }
        render() {
          return this.broken ? <Breaks /> : <p>side</p>;
        }
      }
      installDom(url("ana").href);
      await expect(renderPage(<Both />)).rejects.toThrow("late");
      await wait(10);
      expect(heard).toEqual([]);
    } finally {
      process.off("unhandledRejection", listen);
    }
  });

  test("a list in a portal follows a state written after an `await`", async () => {
    // A false report, of a list handed to any Portal: the list's own `owner` is taken for a write to state.
    allowDiagnostics("RMD048");
    const aside = portalTarget("aside");
    class Picks extends Component {
      @state picked = 0;
      private side = this.use(Portal, (self: Picks) => ({ target: aside, children: list([1, 2], self.row) }));
      row(id: number) {
        return <i key={id}>{id === this.picked ? "picked" : "no"}</i>;
      }
      @mounted async load() {
        await wait(1);
        this.picked = 2;
      }
      render() {
        return <p>{this.picked}</p>;
      }
    }
    installDom(url("ana").href);
    expect(text((await renderPage(<Picks />)).portals.aside)).toBe("nopicked");
  });

  test("a page asked for from inside another one's render, on a DOM of its own, is rendered there", async () => {
    class Preview extends Component {
      @state card = "";
      @mounted async load() {
        installDom(url("card").href);
        const { html } = await renderStatic(<App />, url("card"));
        this.card = text(html) ?? "";
      }
      render() {
        return (
          <p>
            {location.pathname} has {this.card}
          </p>
        );
      }
    }
    installDom(url("ana").href);
    const outer = await renderPage(<Preview />);
    expect(text(outer.body)).toBe("/hello/ana has card: data of card/hello/card");
  });

  test("a page that never ends holds up nobody on another DOM, and those on its own are refused", async () => {
    vi.useFakeTimers();
    try {
      let finish = () => {};
      class Stuck extends Component {
        @mounted load() {
          return new Promise<void>((done) => {
            finish = done;
          });
        }
        render() {
          return <p>stuck</p>;
        }
      }
      installDom(url("ana").href);
      const stuck = renderPage(<Stuck />);
      const behind = expect(renderPage(<p>same document</p>)).rejects.toThrow("pages that share one `document`");
      const beside = live("bob");
      await vi.advanceTimersByTimeAsync(10);
      expect((await beside).title).toBe("to bob");
      await vi.advanceTimersByTimeAsync(31_000);
      await behind;
      finish();
      await stuck;
    } finally {
      vi.useRealTimers();
    }
  });

  test("pages on one document take turns, and each has its own head", async () => {
    installDom(url("ana").href);
    class Titled extends Component<{ title: string }> {
      head = this.use(Head, (self: Titled) => ({ title: self.props.title }));
      @mounted load() {
        return wait(2);
      }
      render() {
        return <p>{this.props.title}</p>;
      }
    }
    const answers = await Promise.all(NAMES.map((name) => renderPage(<Titled title={name} />)));
    expect(answers.map((page) => page.title)).toEqual(NAMES);
  });

  test("a visitor's data is refused after an `await`, and no page beside is blamed for asking", async () => {
    class Peeks extends Component {
      @state shown = "nothing";
      @mounted async load() {
        await wait(1);
        try {
          this.shown = String(requestContext().cookies.get("who"));
        } catch {
          this.shown = "caught";
        }
      }
      render() {
        return <p>{this.shown}</p>;
      }
    }
    installDom(url("ana").href);
    // Alone, it may well be the one that asked: it is sent and not kept.
    const alone = await renderStatic(<Peeks />, url("ana"));
    expect(text(alone.html)).toBe("caught");
    expect(alone.failed?.message).toContain("nothing says by which page");

    let end: ((value?: unknown) => void) | undefined;
    const innocent = bakedUntil(new Promise((done) => (end = done)));
    installDom(url("ana").href);
    await renderPage(<Peeks />);
    end?.();
    const { title, failed } = await innocent;
    expect(title).toBe("innocent");
    expect(failed).toBeUndefined();
  });

  test("a read by a request that was already answered blocks no page being baked", async () => {
    let read: ((value?: unknown) => void) | undefined;
    const wasRead = new Promise((done) => (read = done));
    class Leaves extends Component {
      private redirect = captureServerRedirect();
      @mounted guard() {
        this.redirect?.("/login");
      }
      @mounted async load() {
        await wait(2);
        void this.track();
      }
      // Nobody is told of it, as with a call to a statistics service.
      async track() {
        await wait(2);
        try {
          requestContext().cookies.get("who");
        } catch {
          read?.();
        }
      }
      render() {
        return <p>account</p>;
      }
    }
    allowDiagnostics("RMD053", "RMD059");
    installDom(url("ana").href);
    await expect(renderPage(<Leaves />)).rejects.toMatchObject({ name: "ServerRedirect" });
    const page = await bakedUntil(wasRead);
    expect(page.blockedBy).toBeUndefined();
    expect(page.title).toBe("innocent");
  });

  test("a page written to from inside the render of another one it asked for keeps the write", async () => {
    class Card extends Component<{ onReady: (text: string) => void }> {
      @created tell() {
        this.props.onReady("told");
      }
      render() {
        return <i>card</i>;
      }
    }
    class Asks extends Component {
      @state note = "nothing";
      @state card = "";
      @mounted async load() {
        installDom(url("bob").href);
        const { html } = await renderStatic(<Card onReady={this.hear} />, url("bob"));
        this.card = html ?? "";
        this.note += " twice";
      }
      hear(text: string) {
        this.note = text;
      }
      render() {
        return (
          <p>
            {this.note}, {text(this.card)}
          </p>
        );
      }
    }
    installDom(url("ana").href);
    expect(text((await renderPage(<Asks />)).body)).toBe("told twice, card");
  });

  test("a page being baked is kept when it is known that another one read the request", async () => {
    class Late extends Component {
      @state who = "nobody";
      @created read() {
        try {
          this.who = String(requestContext().cookies.get("who"));
        } catch {
          this.who = "refused";
        }
      }
      render() {
        return <b>{this.who}</b>;
      }
    }
    class Shows extends Component {
      @state ready = false;
      @mounted async load() {
        await wait(1);
        this.ready = true;
      }
      render() {
        return <p>{this.ready ? <Late /> : null}</p>;
      }
    }
    allowDiagnostics("RMD053");
    let end: ((value?: unknown) => void) | undefined;
    const innocent = bakedUntil(new Promise((done) => (end = done)));
    installDom(url("ana").href);
    expect(text((await renderPage(<Shows />)).body)).toBe("refused");
    end?.();
    expect((await innocent).failed).toBeUndefined();
  });

  test("a DOM installed by a helper that waited first is the one the render gets", async () => {
    installDom(url("ana").href);
    const prepare = async () => {
      await wait(1);
      installDom(url("bob").href);
    };
    await prepare();
    expect((await renderPage(<App />)).title).toBe("to bob");
  });
});

describe("pages side by side", () => {
  const session = requestKey<string>("session");
  const dialogs = portalTarget("dialogs");

  // The data comes once every page waits for it. Pages that waited for each other would never get there.
  const ALL = 30;
  let waiting = 0;
  let arrive: ((value?: unknown) => void) | undefined;
  const data = new Promise((done) => (arrive = done));

  /** Everything a page has of its own, read before and after its data. */
  class Everything extends Component {
    @state data = "";
    private nav = this.use(Navigator);
    private head = this.use(Head, (self: Everything) => ({ title: self.data || "loading", lang: `l-${self.name}` }));
    private dialog = this.use(Portal, (self: Everything) => ({ target: dialogs, children: <i>{self.name}</i> }));
    private cookie = requestContext().cookies.get("who");
    private seeded = requestContext().get(session);
    private href = location.pathname;
    get name() {
      return this.nav.params("/hello/:name").name;
    }
    @mounted async load() {
      if (++waiting === ALL) arrive?.();
      await data;
      if (this.name === "p7") throw new ServerRedirect("/login");
      this.data = `data-${this.name}`;
      await wait(1);
      this.data += "!";
    }
    render() {
      if (this.name === "p5" && this.data) throw new Error(`broken ${this.name}`);
      return (
        <p>
          {[this.name, this.cookie, this.seeded, this.href, this.data].join(" ")}
          {this.data ? <b>{location.pathname}</b> : null}
        </p>
      );
    }
  }
  const pages = createRoutes({ "/hello/:name": <Everything />, "*": <p>none</p> });
  class Site extends Component {
    router = this.use(Router);
    render() {
      return <RouteOutlet routes={pages} />;
    }
  }
  const ask = (name: string) => {
    installDom(url(name).href);
    const request = {
      url: url(name),
      cookies: new Map([["who", `c-${name}`]]),
      values: [[session, `s-${name}`]] as const,
    };
    return renderPage(<Site />, { request });
  };

  test("thirty at once wait for their data together, and nothing of one is on another", async () => {
    allowDiagnostics("RMD059");
    const names = Array.from({ length: ALL }, (_, i) => `p${i}`);
    const answers = await Promise.allSettled(names.map(ask));
    expect(waiting).toBe(ALL);
    names.forEach((name, i) => {
      const answer = answers[i];
      if (name === "p5") {
        // Thrown by a render after the wait. It used to leave the page looking fine, and end the process.
        expect(String((answer as PromiseRejectedResult).reason)).toContain("broken p5");
        return;
      }
      if (answer.status === "rejected") throw answer.reason;
      const page = answer.value;
      const data = name === "p7" ? "" : `data-${name}!`;
      expect(text(page.body)).toBe(`${name} c-${name} s-${name} /hello/${name} ${data}${data && `/hello/${name}`}`);
      expect(page.title).toBe(data || "loading");
      expect(page.lang).toBe(`l-${name}`);
      expect(page.portals.dialogs.replace(/<!--.*?-->/gs, "")).toContain(`<i>${name}</i>`);
    });
  });
});

describe("what code after an `await` finds on a server", () => {
  /** Runs `work` while a page waits for its data, where no page's names are in place. */
  async function between(work: () => void) {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let end: ((value?: unknown) => void) | undefined;
    const page = bakedUntil(new Promise((done) => (end = done)));
    try {
      await wait(0);
      work();
    } finally {
      logged.mockRestore();
      end?.();
      await page;
    }
  }

  test("what one visitor's code writes there, another's does not read", async () => {
    await between(() => {
      document.cookie = "session=ana";
      document.body.append(document.createElement("p"));
      document.documentElement.lang = "sr";
      location.href = "/orders/42";
      location.hash = "#ana";
      const heard = vi.fn();
      window.addEventListener("cart", heard);
      window.dispatchEvent(new Event("cart"));
      expect(heard).not.toHaveBeenCalled();
      Object.defineProperty(history, "state", { value: "ana", configurable: true });

      expect(document.cookie ?? "").toBe("");
      expect(document.body.childNodes.length).toBe(0);
      expect(document.documentElement.lang ?? "").toBe("");
      expect(location.href).toBe("http://localhost/");
      expect(location.hash).toBe("");
      expect(history.state).toBe(null);
    });
    expect((await live("bob")).title).toBe("to bob");
  });

  test("a library may still look at the page, and make elements, as it loads", async () => {
    await between(() => {
      expect(document.title).toBe("");
      const style = document.createElement("style");
      document.head.appendChild(style);
      expect(style instanceof HTMLElement).toBe(true);
      expect(typeof window.document.querySelector).toBe("function");
      window.customElements.define("x-chart", class extends HTMLElement {});
      expect(window.customElements.get("x-chart")).toBeDefined();
      const image = () => new window.Image().ownerDocument.body;
      image().append("ana");
      expect(image().textContent).toBe("");
      // A module keeps what it read as it loaded, and it is every visitor's then.
      const kept = location;
      kept.href = "/orders/42";
      expect(kept.href).toBe("http://localhost/");
      // Ignored and not refused: from a timer, a throw would end the process.
      document.title = "ana";
      expect(document.title).toBe("");
    });
  });

  test("`window` answers as it does inside a page", async () => {
    const names = ["customElements", "MutationObserver", "HTMLElement", "fetch", "localStorage", "nothing"];
    const look = () => [
      names.map((name) => name in window),
      names.map((name) => typeof (window as unknown as Record<string, unknown>)[name]),
      window.window === undefined,
    ];
    installDom(url("ana").href);
    const inside = look();
    let outside: unknown;
    await between(() => (outside = look()));
    expect(outside).toEqual(inside);
  });

  test("a name of the app's own is taken away as it was given", async () => {
    await between(() => {
      (window as unknown as Record<string, unknown>).user = "ana";
      delete (window as unknown as Record<string, unknown>).user;
      expect("user" in globalThis).toBe(false);
    });
  });

  test("a DOM the caller brought is matched by what stands there between the pages", async () => {
    const seen: unknown[] = [];
    class Measures extends Component {
      @mounted async load() {
        const own = document.createElement("div");
        await wait(1);
        own.append(document.createElement("p"), window.document.createElement("i"));
        seen.push(
          own.innerHTML,
          own instanceof HTMLElement,
          document.body.childNodes.length,
          typeof window.addEventListener,
        );
      }
      render() {
        return <p>page</p>;
      }
    }
    const dom = new JSDOM("<!doctype html><body><p>of the site</p></body>", { url: url("ana").href });
    installWindow(url("ana").href, dom.window as unknown as Record<string, unknown>, { navigation: "dom" });
    const page = await renderPage(<Measures />);
    expect(page.failed).toBeUndefined();
    expect(seen).toEqual(["<p></p><i></i>", true, 0, "function"]);
  });
});
