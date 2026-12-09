import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const run = () => analyzeProject(join(here, "fixtures", "dynamic-shape", "tsconfig.json"));
const fixture = readFileSync(join(here, "fixtures", "dynamic-shape", "app.tsx"), "utf8").split("\n");
/** The line the silent members start on, read off the fixture so it cannot go stale. */
const silentFrom = fixture.findIndex((line) => line.trimStart().startsWith("v1 = ")) + 1;

/**
 * Shapes in a hook's props callback that hide which of the owner's members it reads. Each has a plain
 * way to write it, and each turned a review round into a new branch of following the owner — so they
 * are refused, and the set the readers follow stays closed.
 */
describe("a dynamic shape in a hook's props", () => {
  test("arguments, super, a computed key of the owner, a class and an alias are refused", () => {
    const found = run().findings["dynamic-shape-in-hook-props"];
    expect(found.map((one) => `${one.shape} ${one.written}`)).toEqual([
      "arguments arguments[0]",
      "super super.label",
      "computed key [KEY]: v",
      "computed key [KEY]: v",
      "class Row",
      "alias s = self",
      "alias [self]",
      "alias self.tick > 1 ? self : self",
      "alias s = this",
    ]);
  });

  test("a destructure of the owner, a member read, the owner handed on, `self[k]` and another's key are not", () => {
    const found = run().findings["dynamic-shape-in-hook-props"];
    expect(silentFrom).toBeGreaterThan(1);
    expect(found.filter((one) => one.line >= silentFrom)).toEqual([]);
    expect(found).toHaveLength(9);
  });
});
