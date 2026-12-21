import { describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const run = () => analyzeProject(join(here, "fixtures", "state-field-shape", "tsconfig.json"));

/**
 * A `@state` field the build cannot write as its signal and a getter and setter, and that does not work as state
 * either way: a `#private` name renders nothing when written, a computed name has no name, a static field is one
 * value for every instance. A TypeScript `private` field is the answer, and is not reported.
 */
describe("a @state field the build cannot write", () => {
  test("is reported for a private name, a computed one, and a static field", () => {
    const found = run().findings["state-field-the-build-cannot-write"];
    expect(found.map((issue) => `${issue.component}.${issue.member}:${issue.kind}`)).toEqual([
      "Shapes.#hidden:private",
      "Shapes.[KEY]:computed",
      "Shapes.shared:static",
    ]);
  });

  test("a TypeScript private field and a plain one are not", () => {
    const found = run().findings["state-field-the-build-cannot-write"];
    expect(found.filter((issue) => issue.component === "Private")).toEqual([]);
  });
});

/**
 * A subclass member named as an inherited `@state` field takes the name over: a plain field holds the value and no
 * write renders again; a getter answers in place of the state, and differently with the build and without; a second
 * `@state` is what development reports as RMD050. Each is reported; a member in types only is not.
 */
describe("a member that hides an inherited @state field", () => {
  test("is reported for a plain field, a parameter property, a getter, a method and a second @state, not for types only or other names", () => {
    const found = run().findings["state-hidden-by-a-subclass"];
    expect(found.map((issue) => `${issue.component}.${issue.member}<${issue.base}`)).toEqual([
      "HidesIt.open<Panel",
      "HidesIt.count<Panel",
      "StatesItAgain.open<Panel",
      "MethodHides.open<Panel",
      "ParamHides.open<Panel",
    ]);
  });
});
