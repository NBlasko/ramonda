import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const run = (name: string) => analyzeProject(join(fixtures, name, "tsconfig.json"));

/**
 * What may stand in what, seen through a component. A component adds no element of its own, so a `<NavLink>` in an
 * `<a>` is a link in a link though no file shows two, and the parser takes them apart all the same.
 *
 * One app, run twice: with the package compiled from its source, and with the package installed, where its graph
 * says what each component gives. The mark on a line of the fixture is what is reported there.
 */
const RULES = {
  SAME: "interactive-inside-interactive",
  PARENT: "tag-needs-its-parent",
  FOREIGN: "parent-with-a-foreign-child",
} as const;

describe.each(["nesting-through", "installed-nesting"])("%s", (name) => {
  const { findings, unresolved } = run(name);
  const lines = readFileSync(join(fixtures, name, "app.tsx"), "utf8").split("\n");

  test.each(Object.entries(RULES))("%s is reported on every line marked so, and on no other", (mark, rule) => {
    const marked = lines.flatMap((line, at) => (line.includes(mark) ? [at + 1] : []));
    expect(marked.length).toBeGreaterThan(4);
    const found = findings[rule].filter((issue) => issue.file.endsWith("app.tsx")).map((issue) => issue.line);
    expect(found.sort((a, b) => a - b)).toEqual(marked);
  });

  test("the component that gives the tag, or puts it around, is named", () => {
    expect(findings["interactive-inside-interactive"][0]).toMatchObject({ tag: "a", givenBy: "NavLink" });
    expect(findings["interactive-inside-interactive"][1]).toMatchObject({ tag: "a", outerBy: "NavLink" });
    const parents = findings["tag-needs-its-parent"];
    expect(parents.map((one) => [one.givenBy, one.tag, one.found, one.foundBy])).toContainEqual([
      "Rows",
      "tr",
      "div",
      undefined,
    ]);
    expect(parents.map((one) => [one.givenBy, one.tag, one.found, one.foundBy])).toContainEqual([
      undefined,
      "li",
      "tr",
      "Row",
    ]);
    expect(findings["parent-with-a-foreign-child"]).toContainEqual(
      expect.objectContaining({ parent: "ul", parentBy: "Bullets", child: "article", givenBy: "Teaser" }),
    );
  });

  test("a constant that is the class under another type is followed", () => {
    expect(unresolved.filter((one) => one.why.includes("NavLink"))).toEqual([]);
  });
});

describe("a package's graph", () => {
  const { graph } = run("vendor-markup");
  const markup = Object.fromEntries(graph.nodes.map((node) => [node.name, node.markup]));

  test("says what each component gives, and what its children stand in", () => {
    expect(markup).toEqual({
      Anchor: { outermost: ["a"], inside: ["a"], around: ["a"] },
      Teaser: { outermost: ["article"], inside: ["a"], around: ["article", "section"] },
      Action: undefined,
      Row: { outermost: ["tr"], around: ["tr"] },
      Rows: { outermost: ["tr"] },
      Bullets: { outermost: ["nav"], around: ["nav", "ul"] },
      Keep: { around: [] },
      Twice: { outermost: ["div"] },
      Parts: { outermost: ["caption", "tbody", "thead"] },
      Maybe: { outermost: ["tr"], mayBeNothing: true },
      Beside: undefined,
      Guarded: { outermost: ["a"], mayBeNothing: true },
    });
  });

  test("and the names a class is given out under", () => {
    expect(graph.nodes.filter((node) => node.givenAs !== undefined).map((node) => [node.name, node.givenAs])).toEqual([
      ["Anchor", ["NavLink"]],
    ]);
  });

  test("and it is the one published", () => {
    const published = JSON.parse(readFileSync(join(fixtures, "vendor-markup/published/ramonda-graph.json"), "utf8"));
    expect(published).toEqual(JSON.parse(JSON.stringify(graph)));
  });
});
