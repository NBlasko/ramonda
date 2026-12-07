import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "form-shapes");
const source = readFileSync(join(fixture, "app.tsx"), "utf8").split("\n");
const named = (line: number) => source[line - 1].match(/aria-label="([^"]+)"/)?.[1];

/** Four ways a field reaches a form, each read as the field written in it is (bug list #17). */
describe("a field that reaches a form another way", () => {
  const found = analyzeProject(join(fixture, "tsconfig.json")).findings["form-field-without-what-the-form-needs"];

  // No type-check here, as in `form-needs`: the fixture core's `use()` returns `unknown`, so every
  // `this.form.submit` is a type error that says nothing about what is checked.
  test("each is reported as the field written in the form is", () => {
    expect(
      found.filter((one) => one.kind === "missing").map((one) => `${named(one.line)}:${one.kind}:${one.detail}`),
    ).toEqual([
      "direct:missing:`name`, `onblur`, `aria-invalid`",
      "namespaced:missing:`name`, `onblur`, `aria-invalid`",
      "held:missing:`name`, `onblur`, `aria-invalid`",
      "helped:missing:`name`, `onblur`, `aria-invalid`",
      "one wrapper:missing:`name`, `onblur`, `aria-invalid`",
      "two wrappers:missing:`name`, `onblur`, `aria-invalid`",
    ]);
  });

  // Each use is named by the comment above it.
  const said = (line: number) => source[line - 2].match(/\{\/\* (?:REPORTED — )?(.+?) \*\/\}/)?.[1];
  test("every spread on one field is read with the others, at each use (bug list #18)", () => {
    expect(
      found
        .filter((one) => one.kind.startsWith("bag"))
        .map((one) => `${one.kind}:${one.detail}:${said(one.line)}`)
        .sort(),
    ).toEqual(
      [
        "bag-without-a-handler:a:a value with no handler in either.",
        "bag-without-a-handler:a:the field takes the earlier spread's handler away, between the two.",
        "bag-without-a-handler:a:the field takes the later spread's handler away, after both.",
        "bag-unreadable:a:only as unreadable: it may carry the handler, so the value beside it is not.",
        "bag-overrides:a.oninput:the earlier spread takes the field's handler away, and nothing gives it back.",
        "bag-unreadable:b:only as unreadable: it may hand the handler back, so the override is not.",
        "bag-without-a-handler:b:the control: one spread, a value and no handler.",
        "bag-without-a-handler:b:once, on the spread whose value the field ends with.",
        "bag-without-a-handler:x:one level up, a value with no handler in either.",
      ].sort(),
    );
  });

  test("nothing else is reported", () => {
    expect(found.filter((one) => one.kind !== "missing" && !one.kind.startsWith("bag"))).toEqual([]);
  });
});
