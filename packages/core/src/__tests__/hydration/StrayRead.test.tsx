// @vitest-environment jsdom
import { expect, test } from "vitest";
import { Component } from "../../base/Component";
import { mounted } from "../../base/decorators";
import { renderPage, renderStatic } from "../../hydration/ssr";
import { requestContext } from "../../hydration/requestContext";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** One file, and one test: what is known depends on whether this process has rendered for a visitor. */
test("a build names the page that read the request below an `await`, and a server that cannot tell only does not keep it", async () => {
  class Peeks extends Component {
    @mounted async load() {
      await wait(1);
      try {
        requestContext().cookies.get("who");
      } catch {
        // Caught by the app, so only the record is left.
      }
    }
    render() {
      return <p>page</p>;
    }
  }
  class Plain extends Component {
    render() {
      return <p>plain</p>;
    }
  }
  const at = new URL("http://localhost/a");
  expect(await renderStatic(<Plain />, at)).toMatchObject({ portals: {} });
  expect(await renderStatic(<Peeks />, at)).toEqual({ blockedBy: 'cookies.get("who")' });

  await renderPage(<Plain />);
  const page = await renderStatic(<Peeks />, at);
  expect(page).not.toHaveProperty("blockedBy");
  expect("failed" in page && page.failed?.message).toContain('The request (cookies.get("who")) was read');
});
