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
  test("the owner anywhere but a member read or a destructure, arguments, super, a computed owner key, a class, a nested accessor and an object's this are refused", () => {
    const found = run().findings["dynamic-shape-in-hook-props"];
    expect(found.map((one) => `${one.shape} ${one.written}`)).toEqual([
      "arguments arguments[0]",
      "super super.label",
      "computed key [KEY]: v",
      "computed key [KEY]: v",
      "class Row",
      // The owner anywhere but a member read or a destructure's source.
      "value s = self",
      "value [self]",
      "value self.tick > 1 ? self : self",
      "value s = this",
      "value [self]",
      "value s: Shapes = self",
      "value [self]",
      "value s = self",
      "value labelOf(self)",
      "value ...self",
      // The twenty-fourth review: in a method's computed name; a rest copy, local and parameter; an
      // array destructure.
      "value labelOf(this)",
      "value ...all",
      "value ...all",
      "value [first]",
      // The twenty-fifth review: a callback handed by name, reported where it is written.
      "value labelOf(self)",
      // The twenty-sixth review: `this` in a callback written outside the class.
      "this this?.tick",
      // The twenty-seventh review: a `function` callback's `this`, and a method handed as `this.build`.
      "this this.tick",
      "value labelOf(self)",
      // The twenty-eighth review: a static member of that name does not hide the base's method.
      "value labelOf(self)",
      // Cut out of the run model: an accessor in an object written in the callback, but at the top of
      // the props; `this` in the getter at the top of the props.
      "accessor v",
      "accessor v",
      "accessor v",
      "object this this.now",
      "object this super.now",
      // An iterator in an object written in the callback: a spread runs it.
      "iterator [Symbol.iterator]",
      "object this this",
    ]);
  });

  test("a destructure of the owner, a member read, `self[k]`, another's key and a type are not", () => {
    const found = run().findings["dynamic-shape-in-hook-props"];
    expect(silentFrom).toBeGreaterThan(1);
    expect(found.filter((one) => one.line >= silentFrom)).toEqual([]);
    expect(found).toHaveLength(31);
  });
});
