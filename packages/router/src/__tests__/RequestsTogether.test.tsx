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

  test("a state written from no render's context is shown on its own page", async () => {
    // A pool opened at startup calls back in the context it was opened in.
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

  test("a page asked for from inside another one's render is refused, and the next page is served", async () => {
    let said = "";
    class Preview extends Component {
      @mounted async load() {
        try {
          await renderStatic(<p>card</p>, url("card"));
        } catch (error) {
          said = String(error);
        }
      }
      render() {
        return <p>outer</p>;
      }
    }
    installDom(url("ana").href);
    expect(text((await renderPage(<Preview />)).body)).toBe("outer");
    expect(said).toMatch(/from inside another page's server render/);
    expect((await live("bob")).title).toBe("to bob");
  });

  test("one that installs its own DOM first is refused when its turn cannot come", async () => {
    vi.useFakeTimers();
    try {
      let said = "";
      class Preview extends Component {
        @mounted async load() {
          installDom(url("card").href);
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
      await vi.advanceTimersByTimeAsync(10_000);
      expect(text((await outer).body)).toBe("outer");
      expect(said).toMatch(/from inside another page's server render/);
    } finally {
      vi.useRealTimers();
    }
    expect((await live("bob")).title).toBe("to bob");
  });

  /** A page that opened a connection, whose callbacks run in that page's context, whoever they answer. */
  function opener() {
    const page = { finish: () => {}, run: (_work: () => void) => {} };
    class Opens extends Component {
      @mounted load() {
        const { AsyncResource } = process.getBuiltinModule("node:async_hooks");
        page.run = AsyncResource.bind((work: () => void) => work());
        return new Promise<void>((done) => {
          page.finish = done;
        });
      }
      render() {
        return <p>opens</p>;
      }
    }
    const answer = <T,>(work: () => Promise<T>) =>
      new Promise<T>((done, fail) => page.run(() => void work().then(done, fail)));
    return { page, Opens, answer };
  }

  test("a request that goes on in the context of a page still waiting is not taken for a part of it", async () => {
    const { page, Opens, answer } = opener();
    installDom(url("ana").href);
    const first = renderPage(<Opens />);
    await wait(5);
    const second = answer(() => live("bob"));
    page.finish();
    await first;
    expect((await second).title).toBe("to bob");
  });

  test("nor is it refused for a long wait behind others, once that page has ended", async () => {
    vi.useFakeTimers();
    try {
      const { page, Opens, answer } = opener();
      class Slow extends Component {
        @mounted load() {
          return wait(15_000);
        }
        render() {
          return <p>slow</p>;
        }
      }
      installDom(url("ana").href);
      const first = renderPage(<Opens />);
      installDom(url("slow").href);
      const slow = renderPage(<Slow />);
      await vi.advanceTimersByTimeAsync(5);
      const last = answer(() => live("bob"));
      page.finish();
      await vi.advanceTimersByTimeAsync(20_000);
      await Promise.all([first, slow]);
      expect((await last).title).toBe("to bob");
    } finally {
      vi.useRealTimers();
    }
  });

  test("a runtime with no AsyncLocalStorage answers a page asked for from inside another one", async () => {
    // Nothing there can see that it is inside, so waiting for the outer one's turn would never end.
    const key = Symbol.for("@ramonda/server:hold-window");
    const scope = globalThis as Record<symbol, unknown>;
    installDom(url("ana").href);
    const offered = scope[key];
    delete scope[key];
    let inner = "";
    class Preview extends Component {
      @mounted async load() {
        inner = text((await renderStatic(<p>card</p>, url("card"))).html) ?? "";
      }
      render() {
        return <p>outer</p>;
      }
    }
    try {
      await renderPage(<Preview />);
      expect(inner).toBe("card");
    } finally {
      scope[key] = offered;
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
