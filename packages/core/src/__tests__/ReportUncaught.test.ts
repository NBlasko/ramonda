import { afterEach, expect, test, vi } from "vitest";
import { reportUncaught } from "../helpers/reportUncaught";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("without a window, a server render, an error goes to the console and not to the runtime's reportError", () => {
  const runtime = vi.fn();
  vi.stubGlobal("reportError", runtime);
  vi.stubGlobal("window", undefined);
  const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
  const error = new Error("row");
  reportUncaught(error);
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
  vi.stubGlobal("reportError", runtime);
  vi.stubGlobal("window", undefined);
  vi.stubGlobal("WorkerGlobalScope", class {});
  const error = new Error("row");
  reportUncaught(error);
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
  vi.stubGlobal("reportError", runtime);
  vi.stubGlobal("document", undefined);
  const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
  const error = new Error("row");
  reportUncaught(error);
  expect({ runtime: runtime.mock.calls.length, console: console_.mock.calls }).toEqual({
    runtime: 0,
    console: [[error]],
  });
});
