import { describe, test, expect } from "vitest";
import { createRoutes, matchCompiled, matchParams } from "../match";

describe("match", () => {
  test("matchParams extracts named params", () => {
    expect(matchParams("/players/123", "/players/:id")).toEqual({ id: "123" });
    expect(matchParams("/a/1/b/2", "/a/:x/b/:y")).toEqual({ x: "1", y: "2" });
  });

  test("matchParams returns null on mismatch", () => {
    expect(matchParams("/players", "/players/:id")).toBeNull();
    expect(matchParams("/players/1/extra", "/players/:id")).toBeNull();
  });
});

/**
 * A server asks `matchCompiled` which route a request is — the SSR template sets its 404 status with
 * it — and the Router strips a trailing slash before it matches (`normalizePathname`). Matching the raw
 * pathname sent a 404 for `/players/8/`, which a static host redirects to, while the page rendered was
 * the right one (round 2 of fix/router-lock-and-shapes).
 */
describe("matchCompiled", () => {
  test("a trailing slash is the same route, as it is to the Router", () => {
    const table = createRoutes({ "/": "home" as never, "/players/:id": "player" as never });
    expect(matchCompiled("/players/8/", table)).toMatchObject({ key: "/players/:id", params: { id: "8" } });
    expect(matchCompiled("/", table).key).toBe("/");
  });
});
