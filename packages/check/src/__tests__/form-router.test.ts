import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "form-router");
const found = analyzeProject(join(fixture, "tsconfig.json")).findings["form-field-without-what-the-form-needs"] ?? [];
const sources = new Map<string, string[]>();
const lines = (file: string) => {
  if (!sources.has(file)) sources.set(file, readFileSync(file, "utf8").split("\n"));
  return sources.get(file) ?? [];
};
// Each use is named by the comment above it.
const said = (file: string, line: number) => lines(file)[line - 2]?.match(/\{\/\* (?:REPORTED — )?(.+?) \*\/\}/)?.[1];
const named = (file: string, line: number) => said(file, line) ?? said(file, line - 1);

/**
 * The router's components inside a form: a link and a hash level render their children where they
 * stand and no field of their own, so nothing about them is unread (bug list #19). Known by the name
 * the package exports, never by the one written.
 */
describe("a router component inside a @ramonda/form form", () => {
  test("a link and a hash level are read through; an outlet, the router and an app's own are not", () => {
    expect(found.map((one) => `${one.kind}:${one.detail}:${named(one.file, one.line)}`).sort()).toEqual(
      [
        "missing:`onblur`:a field inside a link is still inside the form.",
        "unreadable-component:RouteOutlet:an outlet renders a page, whose fields cannot be read from here.",
        "unreadable-component:Router:the router itself renders pages too.",
        "unreadable-component:Link:an app's own component called Link is not the router's.",
      ].sort(),
    );
  });
});
