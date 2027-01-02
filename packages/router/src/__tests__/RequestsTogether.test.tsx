// @vitest-environment node
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  Component,
  Head,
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
import { installDom } from "@ramonda/server";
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
    expect(() => location.pathname).toThrow("`location` was used on the server where no page is running");
    expect(() => window.location.href).toThrow("Read it before the first `await`");
    expect(() => document.title).toThrow("set a title with `Head`");
    // What a lazy part of a page may do as its module loads.
    expect(document.createElement("div").nodeName).toBe("DIV");
    await first;
    expect(location.pathname).toBe("/hello/bob");
  });

  test("an address read after an `await` is refused, and the page says so", async () => {
    allowDiagnostics("RMD059");
    class Late extends Component {
      @mounted async load() {
        await wait(1);
        return location.pathname;
      }
      render() {
        return <p>late</p>;
      }
    }
    installDom(url("ana").href);
    expect((await renderPage(<Late />)).failed?.message).toContain("`location` was used on the server");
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

  test("a visitor's data read after an `await` keeps a page from being baked, caught or not", async () => {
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
    const page = await renderStatic(<Peeks />, url("ana"));
    expect(page).toEqual({ blockedBy: 'cookies.get("who")' });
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
      await wait(20);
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
    const names = Array.from({ length: 30 }, (_, i) => `p${i}`);
    const start = performance.now();
    const answers = await Promise.allSettled(names.map(ask));
    expect(performance.now() - start).toBeLessThan(300);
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
