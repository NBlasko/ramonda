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
    expect(found.map((issue) => `${issue.line}:${issue.kind}`)).toEqual(marked);
  });

  test("names the class it is in", () => {
    expect(found.map((issue) => issue.component)).toEqual([
      "Copies",
      "Copies",
      "Copies",
      "Store",
      ...Array(8).fill("Lists"),
    ]);
  });
});
