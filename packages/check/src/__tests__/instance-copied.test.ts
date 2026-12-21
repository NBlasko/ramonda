import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "instance-copied");
const source = readFileSync(join(fixture, "app.tsx"), "utf8").split("\n");

/**
 * A component or hook copying itself: the copy carries the framework's fields, and with the build shares the
 * original's `@state` signals. Or reading its own properties as a whole, which with the build leaves the `@state`
 * fields out. Read where it can be proven — `this`, in an instance member.
 */
describe("an instance that copies itself", () => {
  const found = analyzeProject(join(fixture, "tsconfig.json")).findings["instance-copied"];

  test("is reported on every marked line, as the kind the line names, and nowhere else", () => {
    const marked = source.flatMap((line, i) => {
      const kind = /\/\/ REPORT ([\w-]+)/.exec(line)?.[1];
      return kind ? [`${i + 1}:${kind}`] : [];
    });
    const inApp = found.filter((issue) => issue.file.endsWith("app.tsx"));
    expect(inApp.map((issue) => `${issue.line}:${issue.kind}`)).toEqual(marked);
  });

  test("sees the instance through a `<T>this` assertion, in a .ts file", () => {
    const inTs = found.filter((issue) => issue.file.endsWith("assertion.ts"));
    expect(inTs.map((issue) => `${issue.component}:${issue.line}:${issue.kind}`)).toEqual(["Asserted:6:stringify"]);
  });

  test("names the instance as written", () => {
    const inHolds = found.filter((issue) => issue.component.startsWith("Holds"));
    expect(inHolds.map((issue) => issue.of)).toEqual([
      "this",
      "this",
      "this.store",
      'this["store"]',
      "self",
      "held",
      "store",
      "renamed",
      "this",
      "self",
      "this",
      "this",
      "this.picked",
      "this.store",
      "held",
      "this.store",
      "this.store",
      "store",
      "this",
    ]);
  });

  test("names the class it is in", () => {
    expect(found.map((issue) => issue.component)).toEqual([
      "Copies",
      "Copies",
      "Copies",
      "Store",
      ...Array(27).fill("Lists"),
      ...Array(16).fill("Holds"),
      ...Array(3).fill("HoldsMore"),
      "Asserted",
    ]);
  });
});
