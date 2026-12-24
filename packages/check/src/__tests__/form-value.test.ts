import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";
import { formValueInTheWrongControl } from "../rules/form-value-in-the-wrong-control";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "form-value");
const found = () => analyzeProject(join(fixture, "tsconfig.json")).findings["form-value-in-the-wrong-control"] ?? [];
const lineOf = (label: string) =>
  readFileSync(join(fixture, "app.tsx"), "utf8")
    .split("\n")
    .findIndex((line) => line.includes(`aria-label="${label}"`)) + 1;

/**
 * A number or a day a form's field shows, in a control that does not hand it back. Read off the type
 * of the control's `value`, which the form marks.
 */
describe("a form value in the wrong control", () => {
  test("each shape is reported, and named", () => {
    expect(found().map((issue) => [issue.line, issue.kind, issue.control])).toEqual([
      [lineOf("age as text"), "number", "<input>"],
      [lineOf("age typed text"), "number", '<input type="text">'],
      [lineOf("born as a number"), "day", '<input type="number">'],
      [lineOf("age in a text area"), "number", "<TextArea>"],
      [lineOf("age in a select") - 0, "number", "<Select>"],
      [lineOf("age in an unread type"), "type-unread", "<input type={kind}>"],
      [lineOf("loose"), "unreadable", "<input>"],
      [lineOf("name on a slider"), "text", '<input type="range">'],
      [lineOf("name as a number"), "text", '<input type="number">'],
      [lineOf("name in an unread type"), "type-unread", "<input type={kind}>"],
      [lineOf("name in a maybe number"), "text", '<input type="number | text">'],
      [lineOf("name in a box"), "text", '<input type="checkbox">'],
      [lineOf("age with the constraints"), "number", "<input>"],
      [lineOf("agree as text"), "no-value", "<input>"],
      [lineOf("name in a file input"), "text", '<input type="file">'],
      [lineOf("any field"), "unreadable", "<input>"],
    ]);
  });
});

describe("what the report tells the author", () => {
  const line = (control: string) =>
    formValueInTheWrongControl.report
      .lines({ kind: "number", control, file: "app.tsx", line: 1, column: 1 })
      .slice(1)
      .join("\n");

  /**
   * Bug list #23: a bare `z.coerce.number()` does not clear the report — its input is `unknown`, so the
   * field has no `.inputValue`. The input named does: `coerceNumber<string>()` (bguard 0.16),
   * `z.string().min(1).pipe(z.coerce.number())` (Zod 4.6), whose `min(1)` refuses a placeholder's `""`, measured 2026-12-23.
   */
  test("a number or a day chosen from a list is told to hold the choice as text; an input, its type", () => {
    const told = (kind: "number" | "day", control: string) =>
      formValueInTheWrongControl.report
        .lines({ kind, control, file: "app.tsx", line: 1, column: 1 })
        .slice(1)
        .join("\n");
    for (const control of ["<Select>", '<input type="radio">']) {
      for (const kind of ["number", "day"] as const) {
        expect(told(kind, control), `${kind} in ${control}`).toContain("`coerceNumber<string>()`");
        expect(told(kind, control), `${kind} in ${control}`).toContain("`z.string().min(1).pipe(z.coerce.number())`");
        // Never the bare form, which is the advice that did not work.
        expect(told(kind, control), `${kind} in ${control}`).not.toMatch(
          /`(z\.)?coerce\.?\w*\(\)`|<input type="(number|date)">/i,
        );
        // A coerced day is a UTC day: the 22nd in New York for `2026-12-23`.
        expect(told(kind, control), `${kind} in ${control}`).not.toMatch(/coerce\.?date/i);
        expect(told(kind, control), `${kind} in ${control}`).toContain("an option left empty, and a day, stay text");
      }
    }
    expect(line("<input>")).toContain('<input type="number">');
  });

  /** Bug list #27: the two halves of a date — a day where a day and a time goes, and the other way. */
  test("a day in a day-and-time control is told to use dateTimeValue; a day and a time, its control", () => {
    const told = (kind: "day" | "daytime", control: string) =>
      formValueInTheWrongControl.report
        .lines({ kind, control, file: "app.tsx", line: 1, column: 1 })
        .slice(1)
        .join("\n");
    expect(told("day", '<input type="datetime-local">')).toContain("value={field.dateTimeValue}");
    expect(told("day", '<input type="text">')).toContain('<input type="date">');
    expect(told("daytime", '<input type="date">')).toContain('<input type="datetime-local">');
  });
});
