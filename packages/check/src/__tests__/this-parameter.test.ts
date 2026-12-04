import { describe, expect, test } from "vitest";
import ts from "typescript";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject, createProgram } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "this-parameter", "tsconfig.json");

/**
 * A `this` parameter takes no argument, so a rule asking for a function's first parameter asks for its
 * first ARGUMENT (`argumentsOf` in `syntax.ts`). Each shape in the fixture is written with and without
 * one, and the two are judged alike (bug list #10).
 */
describe("a `this` parameter is not the first argument", () => {
  const findings = analyzeProject(fixture).findings;

  test("compute-takes-no-arguments: a `this` parameter alone is no argument, and is not named as one", () => {
    expect(findings["compute-takes-no-arguments"].map((one) => `${one.member}:${one.parameter}:${one.count}`)).toEqual([
      "times:n:1",
      "timesTyped:n:1",
    ]);
  });

  test("field-read-before-it-is-declared: the destructured owner after a `this` parameter", () => {
    expect(findings["field-read-before-it-is-declared"].map((one) => `${one.member}:${one.field}`)).toEqual([
      "first:later",
      "second:later",
      "third:later",
    ]);
  });

  test("field-set-by-an-event: a ref's callback and a query's `forEach` callback", () => {
    expect(findings["field-set-by-an-event"].map((one) => `${one.component}:${one.from}:${one.line}`)).toEqual([
      "Refs:the ref callback of this.box:50",
      "Refs:the ref callback of this.typed:53",
      "Query:@mounted start:73",
      "Query:@mounted start:76",
    ]);
  });

  test("watch-of-a-prop-that-is-not-there: a selector written as a `function`", () => {
    expect(findings["watch-of-a-prop-that-is-not-there"].map((one) => `${one.member}:${one.prop}`)).toEqual([
      "onArrow:usrId",
      "onFunction:usrId",
    ]);
  });

  test("index-as-key: the index after a `this` parameter", () => {
    expect(findings["index-as-key"].map((one) => `${one.written}:${one.line}`)).toEqual(["i:107", "i:112"]);
  });

  test("unkeyable-memoized-argument: a `this` parameter's type is not an argument", () => {
    expect(findings["unkeyable-memoized-argument"].map((one) => `${one.member}:${one.passed}:${one.where}`)).toEqual([
      "both:an object:the declaration",
    ]);
  });

  // With the DOM lib itself, not the rules' stand-ins for its names: `forEach` on a query is the DOM's.
  test("the fixture is a program TypeScript accepts", () => {
    const { program, notes } = createProgram(fixture, {}, "weight");
    expect(program.getRootFileNames().filter((name) => name.includes("/this-parameter/")).length).toBe(1);
    expect(notes).toEqual([]);
    expect(
      ts.getPreEmitDiagnostics(program).map((one) => ts.flattenDiagnosticMessageText(one.messageText, "\n")),
    ).toEqual([]);
  });
});
