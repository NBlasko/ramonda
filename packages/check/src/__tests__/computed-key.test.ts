import { describe, expect, test } from "vitest";
import ts from "typescript";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject, createProgram } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "computed-key", "tsconfig.json");

/**
 * A handed-over method's body is not read, and its computed key is: the key runs while the object is
 * built (bug list #14). One shape per rule that skips a handed-over method.
 */
describe("a computed key of an object literal's method", () => {
  const findings = analyzeProject(fixture).findings;

  test("cached-read-of-a-plain-field: a method's key and an accessor's, not a body", () => {
    expect(findings["cached-read-of-a-plain-field"].map((one) => `${one.named}:${one.field}`)).toEqual([
      "obj:laterKey",
      "obj:getterKey",
    ]);
  });

  test("fresh-object-in-hook-props: a signal read by a key runs the callback again", () => {
    expect(
      findings["fresh-object-in-hook-props"].map((one) => `${one.component}.${one.prop}<-${one.rebuiltBecauseOf}`),
    ).toEqual(["Fresh.conf<-self.tick"]);
  });

  test("field-read-before-it-is-declared: a key reads the field while the callback first runs", () => {
    expect(findings["field-read-before-it-is-declared"].map((one) => `${one.member}:${one.field}`)).toEqual([
      "first:later",
    ]);
  });

  test("clock-read-while-rendering: a random key", () => {
    expect(findings["clock-read-while-rendering"].map((one) => `${one.component}:${one.read}:${one.line}`)).toEqual([
      "Clock:Math.random():97",
    ]);
  });

  test("the fixture is a program TypeScript accepts", () => {
    const { program, notes } = createProgram(fixture, {}, "weight");
    expect(program.getRootFileNames().filter((name) => name.includes("/computed-key/")).length).toBe(1);
    expect(notes).toEqual([]);
    expect(
      ts.getPreEmitDiagnostics(program).map((one) => ts.flattenDiagnosticMessageText(one.messageText, "\n")),
    ).toEqual([]);
  });
});
