import { analyzeProject } from "@ramonda/check";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const fixture = join(dirname(fileURLToPath(import.meta.url)), "check-fixture");
/** The line the element carrying this label opens on — a report is where the tag is, and the formatter
 * moves a long element's attributes onto lines of their own. */
const lineOf = (label: string) => {
  const lines = readFileSync(join(fixture, "app.tsx"), "utf8").split("\n");
  let at = lines.findIndex((line) => line.includes(`aria-label="${label}"`));
  while (at > 0 && !(lines[at] ?? "").includes("<")) at--;
  return at + 1;
};
const lineWith = (text: string) =>
  readFileSync(join(fixture, "app.tsx"), "utf8")
    .split("\n")
    .findIndex((line) => line.includes(text)) + 1;

/**
 * `ramonda-check` reads this package's own declarations, through core's, with no DOM lib: a stand-in
 * for each name the DOM lib declares — see `domStub` in `@ramonda/check`. Here, on
 * the built types and a schema of each kind, it tells a number and a day from text, and names the
 * control each one is missing.
 */
test("the check reads a number, a day and text off the form's real types", () => {
  const findings = analyzeProject(join(fixture, "tsconfig.json")).findings;
  const found = findings["form-value-in-the-wrong-control"] ?? [];

  expect(found.map((issue) => [issue.line, issue.kind])).toEqual([
    [lineOf("age as text"), "number"],
    [lineOf("born as text"), "day"],
    // The constraints' `type` is not read: a date field writes its own.
    [lineOf("born, its type from the constraints"), "day"],
    // Bug list #27: a day in a day-and-time control, and a day and time in a day control.
    [lineOf("born, a day in a day and time"), "day"],
    [lineOf("born, a day and time in a day"), "daytime"],
    [lineOf("name on a slider"), "text"],
    [lineOf("age, its type left off or number"), "number"],
    // A number in a list is reported; one held as text, as the report advises, is not (bug list #23).
    [lineOf("age in a select"), "number"],
  ]);

  // In a project with strict null checks: a type a form fits, its handler `(() => void) | null`.
  expect((findings["reset-the-model-does-not-hear"] ?? []).map((issue) => [issue.line, issue.kind])).toEqual([
    [lineWith("formLike.reset()"), "form-retyped"],
  ]);
});
