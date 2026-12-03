import { describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const run = () => analyzeProject(join(here, "fixtures", "fresh-array-to-list", "tsconfig.json"));

/**
 * `list()` handed an array built on every render — the runtime's `RMD020`, before anything runs. Found by
 * the third trial: `list(r.filter(…), this.cell)` inside a row method was quiet here, and a test's
 * first render failed on it.
 */
describe("an array built on every render, handed to list()", () => {
  test("is reported in render(), in a row method, as a fallback, one line up, and under an alias", () => {
    expect(
      run()
        .findings["fresh-array-to-list"].filter((issue) => issue.file.endsWith("app.tsx"))
        .map((issue) => `${issue.component}.${issue.method}:${issue.line}`),
    ).toEqual(["Rounds.round:18", "Rounds.render:35", "Rounds.render:37", "Rounds.render:39", "Rounds.render:41"]);
  });

  test("a field's initializer runs once and is silent; a function the field holds is read", () => {
    const own = run().findings["fresh-array-to-list"].filter((issue) => issue.file.endsWith("own.tsx"));
    expect(own.map((issue) => `${issue.component}.${issue.method}`)).toEqual(["Arrow.rowOf"]);
  });

  test("a compute, a prop as it came, a module constant and an app's own function are silent", () => {
    const lines = run()
      .findings["fresh-array-to-list"].filter((issue) => issue.file.endsWith("app.tsx"))
      .map((issue) => issue.line);
    for (const silent of [43, 45, 47, 49]) expect(lines).not.toContain(silent);
    // `own.tsx`: an app's own `list`, core's inside a compute, and core's in a field's initializer.
    expect(run().findings["fresh-array-to-list"].some((issue) => issue.component === "Own")).toBe(false);
  });
});
