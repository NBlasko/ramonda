// @vitest-environment node
import { afterEach, describe, expect, test, vi } from "vitest";
import { Component, Head, mounted, renderPage, renderStatic, state } from "@ramonda/core";
import { installDom } from "@ramonda/server";
import { Navigator, Router, RouteOutlet } from "../Router";
import { createRoutes } from "../match";

/**
 * Requests that arrive together, on the DOM a real server renders into.
 *
 * Renders take turns, and a server installs each request's DOM before it asks for the render. So a render that
 * waited was made from the last request's address: measured on a scaffolded server with five requests at once,
 * 80 of 100 answers were another visitor's page. One request after another never showed it.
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

  test("the DOM in place is the rendering page's until it ends, and then the latest", async () => {
    installDom(url("ana").href);
    const first = renderPage(<App />);
    installDom(url("bob").href);
    expect(location.pathname).toBe("/hello/ana");
    await first;
    expect(location.pathname).toBe("/hello/bob");
  });

  test.each([
    ["on the DOM of the page around it", () => {}],
    ["on a DOM it installs", () => void installDom(url("card").href)],
  ])("a page asked for from inside another one's render, %s, is refused in the end", async (_which, before) => {
    vi.useFakeTimers();
    try {
      let said = "";
      class Preview extends Component {
        @mounted async load() {
          before();
          await renderStatic(<p>card</p>, url("card")).catch((error) => {
            said = String(error);
          });
        }
        render() {
          return <p>outer</p>;
        }
      }
      installDom(url("ana").href);
      const outer = renderPage(<Preview />);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(text((await outer).body)).toBe("outer");
      expect(said).toMatch(/has to be rendered before it and not from inside it/);
    } finally {
      vi.useRealTimers();
    }
    expect((await live("bob")).title).toBe("to bob");
  });

  test("a page that never ends refuses the ones behind it, and a slow one only holds them up", async () => {
    vi.useFakeTimers();
    try {
      let finish = () => {};
      class Slow extends Component<{ ms: number }> {
        @mounted load() {
          return new Promise<void>((done) => {
            finish = done;
            setTimeout(done, this.props.ms);
          });
        }
        render() {
          return <p>slow</p>;
        }
      }
      installDom(url("ana").href);
      const slow = [20_000, 20_000].map((ms) => renderPage(<Slow ms={ms} />));
      const behind = live("bob");
      await vi.advanceTimersByTimeAsync(41_000);
      await Promise.all(slow);
      expect((await behind).title).toBe("to bob");

      const stuck = renderPage(<Slow ms={1e9} />);
      const waited = expect(live("cat")).rejects.toThrow("rendering for 30 seconds");
      await vi.advanceTimersByTimeAsync(31_000);
      await waited;
      await expect(live("dan")).rejects.toThrow("rendering for 30 seconds");
      finish();
      await stuck;
      const next = live("eva");
      await vi.advanceTimersByTimeAsync(10);
      expect((await next).title).toBe("to eva");
    } finally {
      vi.useRealTimers();
    }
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
