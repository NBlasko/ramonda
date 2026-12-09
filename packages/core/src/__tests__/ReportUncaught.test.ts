import { afterEach, expect, test, vi } from "vitest";
import { reportUncaught } from "../helpers/reportUncaught";

afterEach(() => {
  const missing = typeof window === "undefined" || typeof document === "undefined";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // A test that ends without them leaves the page without them while the run moves on: see `reportWith`.
  expect(missing).toBe(false);
});

/**
 * Reports `error` with these globals replaced, and puts them back before anything else runs. The devtools panel
 * the test setup wires up mounts once its module loads — between two tests, as likely as not — and a panel that
 * mounts into a page with no window throws, an error no test catches.
 */
function reportWith(globals: Record<string, unknown>, error: unknown): void {
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  try {
    reportUncaught(error);
  } finally {
    vi.unstubAllGlobals();
  }
}

test("without a window, a server render, an error goes to the console and not to the runtime's reportError", () => {
  const runtime = vi.fn();
  const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
  const error = new Error("row");
  reportWith({ reportError: runtime, window: undefined }, error);
  expect({ runtime: runtime.mock.calls.length, console: console_.mock.calls }).toEqual({
    runtime: 0,
    console: [[error]],
  });
});

test("with a window, it goes to reportError", () => {
  const runtime = vi.fn();
  vi.stubGlobal("reportError", runtime);
  const error = new Error("row");
  reportUncaught(error);
  expect(runtime.mock.calls).toEqual([[error]]);
});

test("in a worker, which has no window, it goes to reportError", () => {
  const runtime = vi.fn();
  const error = new Error("row");
  reportWith({ reportError: runtime, window: undefined, WorkerGlobalScope: class {} }, error);
  expect(runtime.mock.calls).toEqual([[error]]);
});

test("on a page with no reportError, it goes to the window's error event, then to the console unless taken", () => {
  vi.stubGlobal("reportError", undefined);
  const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
  const heard: unknown[] = [];
  const take = (event: ErrorEvent) => {
    heard.push(event.error);
    event.preventDefault();
  };
  const [taken, left] = [new Error("taken"), new Error("left")];
  window.addEventListener("error", take);
  try {
    reportUncaught(taken);
  } finally {
    window.removeEventListener("error", take);
  }
  const ignore = (event: ErrorEvent) => event.error;
  window.addEventListener("error", ignore);
  try {
    reportUncaught(left);
  } finally {
    window.removeEventListener("error", ignore);
  }
  expect({ heard, console: console_.mock.calls }).toEqual({ heard: [taken], console: [[left]] });
});

test("on a server runtime that has a window and no document, it goes to the console", () => {
  const runtime = vi.fn();
  const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
  const error = new Error("row");
  reportWith({ reportError: runtime, document: undefined }, error);
  expect({ runtime: runtime.mock.calls.length, console: console_.mock.calls }).toEqual({
    runtime: 0,
    console: [[error]],
  });
});
