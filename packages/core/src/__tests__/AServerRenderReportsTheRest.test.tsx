import { afterEach, expect, test, vi } from "vitest";
import { Component, catchError, list, mounted, state } from "../index";
import { renderPage, renderToString } from "../hydration/ssr";
import { Portal } from "../base/Portal";
import { PORTAL_TARGET_ATTR, portalTarget } from "../base/portalTarget";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * A server render whose list has two rows that throw, each its own error: the render throws the first, and the
 * second goes to the console — not to the server runtime's `reportError`, which takes it for an error the
 * process did not catch. A field's error, and a list's on a page, go to `reportError`: see ReportUncaught.test.
 */
test("a server render throws a list's first error, and its second goes to the console", async () => {
  const runtime = vi.fn();
  vi.stubGlobal("reportError", runtime);
  const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
  class Table extends Component {
    rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    row(row: { id: number }) {
      if (row.id === 1) throw new TypeError("first");
      if (row.id === 2) throw new RangeError("second");
      return <li key={row.id}>{row.id}</li>;
    }
    render() {
      return <ul>{list(this.rows, this.row)}</ul>;
    }
  }
  await expect(renderToString(<Table />)).rejects.toThrow("first");
  await Promise.resolve();
  const logged = console_.mock.calls.map(([error]) => (error as Error)?.message);
  expect({ runtime: runtime.mock.calls.length, second: logged.includes("second") }).toEqual({
    runtime: 0,
    second: true,
  });
});

test("a list a server render draws again from its queue, after its first part, reports its second to the console", async () => {
  const runtime = vi.fn();
  vi.stubGlobal("reportError", runtime);
  const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
  const caught: string[] = [];
  class Table extends Component {
    rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    @state broken = false;
    @mounted breaks() {
      this.broken = true;
    }
    // The first error, which the render throws: taken here, where a drained render's first error goes.
    @catchError caught(error: unknown): boolean {
      caught.push((error as Error).message);
      return true;
    }
    row(row: { id: number }) {
      if (this.broken && row.id === 1) throw new TypeError("first");
      if (this.broken && row.id === 2) throw new RangeError("second");
      return <li key={row.id}>{row.id}</li>;
    }
    render() {
      return <ul>{list(this.rows, this.row)}</ul>;
    }
  }
  await renderToString(<Table />);
  await Promise.resolve();
  const second = (calls: unknown[][]) => calls.some(([error]) => (error as Error)?.message === "second");
  expect({ caught, runtime: second(runtime.mock.calls), console: second(console_.mock.calls) }).toEqual({
    caught: ["first"],
    runtime: false,
    console: true,
  });
});

test("a list a server render draws in a portal reports its second to the console", async () => {
  const runtime = vi.fn();
  vi.stubGlobal("reportError", runtime);
  const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
  const row = (row: { id: number }) => {
    if (row.id === 1) throw new TypeError("first");
    if (row.id === 2) throw new RangeError("second");
    return <li key={row.id}>{row.id}</li>;
  };
  class Page extends Component {
    portal = this.use(Portal, () => ({
      children: <ul>{list([{ id: 1 }, { id: 2 }, { id: 3 }], row)}</ul>,
      target: portalTarget("reports"),
    }));
    render() {
      return <p>page</p>;
    }
  }
  try {
    await expect(renderPage(<Page />)).rejects.toThrow("first");
    await Promise.resolve();
  } finally {
    for (const node of document.querySelectorAll(`[${PORTAL_TARGET_ATTR}]`)) node.remove();
  }
  const second = (calls: unknown[][]) => calls.some(([error]) => (error as Error)?.message === "second");
  expect({ runtime: second(runtime.mock.calls), console: second(console_.mock.calls) }).toEqual({
    runtime: false,
    console: true,
  });
});

test("a list with no owner, at the root of a server render, reports its second to the console", async () => {
  const runtime = vi.fn();
  vi.stubGlobal("reportError", runtime);
  const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
  const row = (row: { id: number }) => {
    if (row.id === 1) throw new TypeError("first");
    if (row.id === 2) throw new RangeError("second");
    return <li key={row.id}>{row.id}</li>;
  };
  await expect(renderToString(<ul>{list([{ id: 1 }, { id: 2 }, { id: 3 }], row)}</ul>)).rejects.toThrow("first");
  await Promise.resolve();
  const second = (calls: unknown[][]) => calls.some(([error]) => (error as Error)?.message === "second");
  expect({ runtime: second(runtime.mock.calls), console: second(console_.mock.calls) }).toEqual({
    runtime: false,
    console: true,
  });
});
