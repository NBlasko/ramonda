import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "fresh-across-packages");
const found = analyzeProject(join(fixture, "tsconfig.json")).findings["fresh-object-in-props"] ?? [];
const source = readFileSync(join(fixture, "app.tsx"), "utf8").split("\n");
// Each use is named by the comment above it.
const said = (line: number) => source[line - 2]?.match(/\{\/\* (?:REPORTED — )?(.+?) \*\/\}/)?.[1];

/**
 * A call to another package's function, handed as a prop. Installed, the package is a declaration
 * file and nothing in it is read; mapped to its source by `paths`, as a workspace maps one, it used
 * to be read as the app's own code — development branches included (bug list #26). A package is
 * read as its declaration either way: the boundary is the package, not how it was reached.
 */
describe("a prop built by another package's function", () => {
  test("is not followed into that package; the project's own helper still is", () => {
    expect(found.map((one) => said(one.line))).toEqual([
      "the project's own helper is read, as it always was.",
      "a package.json with no name is a folder's settings, not another package.",
    ]);
  });
});
