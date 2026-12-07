import { describe, expect, test } from "vitest";
import ts from "typescript";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject, createProgram } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "this-handed-over", "tsconfig.json");

/**
 * A `function` handed the component as its `this` — an array method's `thisArg`, `.call`, `.apply`,
 * `.bind` — reads and writes the component (`bindsThis` in `syntax.ts`; bug list #11, #15).
 */
describe("a `function` handed the component as its `this`", () => {
  const findings = analyzeProject(fixture).findings;

  test("cached-read-of-a-plain-field: a `thisArg`, `.call`, `.apply`, `.bind` and `Array.from`", () => {
    expect(
      findings["cached-read-of-a-plain-field"]
        .filter((one) => one.component === "Cached")
        .map((one) => `${one.named}:${one.field}:${one.writtenBy}`)
        .sort(),
    ).toEqual([
      "viaApply:applied:bump",
      "viaArrowLocal:bound:bump",
      "viaBind:bound:bump",
      "viaCall:later:bump",
      "viaFrom:from:bump",
      "viaThisArg:rate:bump",
    ]);
  });

  test("the write side: a field and a method written through a `function` handed the component", () => {
    expect(
      findings["cached-read-of-a-plain-field"]
        .filter((one) => one.component === "Writes")
        .map((one) => `${one.named}:${one.field}:${one.writtenBy}`)
        .sort(),
    ).toEqual(["total:keyed:bumpKeyed", "total:rate:bump"]);
    expect(findings["method-written-over"].map((one) => `${one.component}.${one.method}:${one.writtenIn}`)).toEqual([
      "Writes.submit:redo",
    ]);
  });

  test("hook-used-outside-a-field: `this.use()` in a `function` handed the component", () => {
    expect(findings["hook-used-outside-a-field"].map((one) => `${one.usedIn}:${one.line}`)).toEqual([
      "direct:103",
      "start:108",
    ]);
  });

  test("the fixture is a program TypeScript accepts", () => {
    const { program, notes } = createProgram(fixture, {}, "weight");
    expect(program.getRootFileNames().filter((name) => name.includes("/this-handed-over/")).length).toBe(1);
    expect(notes).toEqual([]);
    expect(
      ts.getPreEmitDiagnostics(program).map((one) => ts.flattenDiagnosticMessageText(one.messageText, "\n")),
    ).toEqual([]);
  });
});
