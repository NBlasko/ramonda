// @vitest-environment jsdom
import { expect, test } from "vitest";
import { Component } from "../../base/Component";
import { mounted, state } from "../../base/decorators";
import { Head } from "../../base/Head";
import { renderPage } from "../../hydration/ssr";

/**
 * A server that puts each request's `document` on the global by itself, as an older `@ramonda/server` did. Nothing
 * tells the render whose it is, and going on would send one visitor the title of another.
 */
test("a page whose document was replaced under it is stopped, and not mixed with the other", async () => {
  class Page extends Component<{ name: string }> {
    @state data = "";
    head = this.use(Head, (self: Page) => ({ title: self.props.name + self.data }));
    @mounted async load() {
      await new Promise((done) => setTimeout(done, 3));
      this.data = "!";
    }
    render() {
      return <p>{this.props.name}</p>;
    }
  }
  const first = document;
  const install = () => {
    const own = first.implementation.createHTMLDocument("");
    Object.defineProperty(globalThis, "document", { value: own, configurable: true, writable: true });
  };
  try {
    install();
    const ana = renderPage(<Page name="ana" />).catch((error: Error) => error);
    install();
    // It waits for its turn, and by then the document is the next one's.
    const bob = renderPage(<Page name="bob" />).catch((error: Error) => error);
    install();
    const cat = renderPage(<Page name="cat" />);
    expect(String(await ana)).toContain("Another `document` was installed while this page was rendering");
    expect(String(await bob)).toContain("Another `document` was installed while this page was rendering");
    expect((await cat).title).toBe("cat!");
  } finally {
    Object.defineProperty(globalThis, "document", { value: first, configurable: true, writable: true });
  }
});

test("a render asked for before there is a document does not hold up the next one", async () => {
  const first = document;
  Reflect.deleteProperty(globalThis, "document");
  try {
    await expect(renderPage(<p>early</p>)).rejects.toThrow("document is not defined");
  } finally {
    Object.defineProperty(globalThis, "document", { value: first, configurable: true, writable: true });
  }
  expect((await renderPage(<p>next</p>)).body).toContain("next");
});

test("a page whose document is taken away while it waits does not hold up the next one", async () => {
  const first = document;
  class Waits extends Component {
    @state ready = false;
    @mounted async load() {
      await new Promise((done) => setTimeout(done, 2));
      this.ready = true;
    }
    render() {
      return <p>{String(this.ready)}</p>;
    }
  }
  const page = renderPage(<Waits />).catch((error: Error) => error);
  Reflect.deleteProperty(globalThis, "document");
  try {
    expect(String(await page)).toContain("Another `document` was installed");
  } finally {
    Object.defineProperty(globalThis, "document", { value: first, configurable: true, writable: true });
  }
  expect((await renderPage(<p>next</p>)).body).toContain("next");
});

test("a write from a timer, on a page whose document was replaced, fails the page and not the process", async () => {
  const first = document;
  let thrown: unknown;
  let tick: (() => void) | undefined;
  class Ticks extends Component {
    @state ticks = 0;
    @mounted start() {
      return new Promise<void>((done) => {
        tick = () => {
          try {
            this.ticks++;
          } catch (error) {
            thrown = error;
          }
          done();
        };
      });
    }
    render() {
      return <p>{this.ticks}</p>;
    }
  }
  const page = renderPage(<Ticks />).catch((error: Error) => error);
  // By now the render waits for the tick, and only the write finds the other document.
  await new Promise((done) => setImmediate(done));
  const other = first.implementation.createHTMLDocument("");
  Object.defineProperty(globalThis, "document", { value: other, configurable: true, writable: true });
  try {
    tick?.();
    expect(String(await page)).toContain("Another `document` was installed");
    expect(thrown).toBeUndefined();
  } finally {
    Object.defineProperty(globalThis, "document", { value: first, configurable: true, writable: true });
  }
});
