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
    expect(found.map((one) => `${named(one.line)}:${one.kind}:${one.detail}`)).toEqual([
      "direct:missing:`name`, `onblur`, `aria-invalid`",
      "namespaced:missing:`name`, `onblur`, `aria-invalid`",
      "held:missing:`name`, `onblur`, `aria-invalid`",
      "helped:missing:`name`, `onblur`, `aria-invalid`",
      "one wrapper:missing:`name`, `onblur`, `aria-invalid`",
      "two wrappers:missing:`name`, `onblur`, `aria-invalid`",
    ]);
  });
});
