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
    const bob = renderPage(<Page name="bob" />);
    expect(String(await ana)).toContain("Another `document` was installed while this page was rendering");
    expect((await bob).title).toBe("bob!");
  } finally {
    Object.defineProperty(globalThis, "document", { value: first, configurable: true, writable: true });
  }
});
