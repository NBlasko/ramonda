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
