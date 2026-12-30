import { afterAll, describe, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
      Rows: { outermost: ["tr"], mayBeNothing: true },
      Handed: undefined,
      Rest: undefined,
      Styled: { outermost: ["label"], inside: ["label"], around: ["label"] },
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

/** A project in a folder of its own, written file by file. */
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
function project(files: Record<string, string>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ramonda-markup-")));
  made.push(dir);
  const tsconfig = {
    extends: join(fixtures, "tsconfig.base.json"),
    compilerOptions: { paths: { "@ramonda/core": [join(fixtures, "framework.ts")] } },
    include: ["*.tsx", join(fixtures, "framework.ts"), join(fixtures, "jsx-runtime.ts")],
  };
  for (const [name, text] of Object.entries({ "tsconfig.json": JSON.stringify(tsconfig), ...files })) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return analyzeProject(join(dir, "tsconfig.json"));
}

describe("the names a class is given out under", () => {
  const givenAs = (files: Record<string, string>) =>
    Object.fromEntries(
      project({ "package.json": '{ "name": "@acme/kit", "types": "index.d.ts" }', ...files })
        .graph.nodes.filter((node) => node.givenAs !== undefined)
        .map((node) => [node.name, node.givenAs]),
    );
  const TWO = `import { Component } from "@ramonda/core";
    export class One extends Component { render() { return <tr />; } }
    export class Two extends Component { render() { return <li />; } }`;

  test("are those of constants a file exports, in a list or where they stand", () => {
    expect(
      givenAs({
        "two.tsx": TWO,
        "a.tsx": `import { One, Two } from "./two"; export const Row = One as any; const Item = Two as any; export { Item };`,
        "b.tsx": `import { One } from "./two"; const Inner = One as any; export const used = [Inner];`,
      }),
    ).toEqual({ One: ["Row"], Two: ["Item"] });
  });

  test("and none that stands for something else in another file", () => {
    expect(
      givenAs({
        "two.tsx": TWO,
        "a.tsx": `import { One, Two } from "./two"; export const Row = One as any; export const Item = One as any;
          export const Chart = One as any;`,
        "b.tsx": `import { Two } from "./two"; declare const wrap: any;
          export const Row = Two as any; export const Item = wrap(Two);`,
      }),
    ).toEqual({ One: ["Chart"] });
  });

  test("two constants that name each other do not run the stack out", () => {
    expect(givenAs({ "a.tsx": "export const Here: any = There; export const There: any = Here;" })).toEqual({});
  });
});

describe("a constant of an installed package", () => {
  /** An app that installs one package, whose graph says these nodes, and whose types are these. */
  const app = (types: string, nodes: object[], source: string) => {
    const text = `import { Component, type ComponentClassKind } from "@ramonda/core";\n${types}`;
    return project({
      "node_modules/@acme/kit/package.json": JSON.stringify({
        name: "@acme/kit",
        types: "index.d.ts",
        ramonda: { graph: "graph.json" },
      }),
      "node_modules/@acme/kit/index.d.ts": text,
      "node_modules/@acme/kit/graph.json": JSON.stringify({
        schema: 1,
        scope: "library",
        package: { name: "@acme/kit", version: "1.0.0" },
        describes: { file: "index.d.ts", hash: `sha256:${createHash("sha256").update(text).digest("hex")}` },
        roots: [],
        edges: [],
        nodes,
      }),
      "app.tsx": source,
    });
  };
  const node = (name: string, tag: string, givenAs: string[]) => ({
    id: `@acme/kit/${name}.tsx#${name}`,
    kind: "component",
    name,
    at: `@acme/kit/${name}.tsx:1:1`,
    markup: { outermost: [tag] },
    givenAs,
  });
  const page = (from: string, markup: string) => `import { Component, bootstrap } from "@ramonda/core";
    import { ${from} } from "@acme/kit";
    class App extends Component { render() { return ${markup}; } }
    bootstrap(<App />, null);`;
  const said = (run: ReturnType<typeof project>) =>
    run.findings["tag-needs-its-parent"].map((one) => `${one.tag} of ${one.givenBy} in ${one.found}`);

  test("is found under the name a bundler of declarations gave it", () => {
    const types = "declare const Row$1: ComponentClassKind<{}>;\nexport { Row$1 as Row };";
    const run = app(types, [node("One", "tr", ["Row"])], page("Row", "<div><Row /></div>"));
    expect(run.notes).toEqual([]);
    expect(said(run)).toEqual(["tr of Row in div"]);
  });

  test("a member of an object is not the constant of its name", () => {
    const types =
      "export declare const Row: ComponentClassKind<{}>;\nexport declare const kit: { Row: ComponentClassKind<{}> };";
    const run = app(types, [node("One", "tr", ["Row"])], page("Row, kit", "<div><kit.Row /><p><Row /></p></div>"));
    expect(said(run)).toEqual(["tr of Row in p"]);
  });

  test("two classes of one name are neither of them", () => {
    const types = "export declare const Row: ComponentClassKind<{}>;";
    const nodes = [node("One", "tr", ["Row"]), node("Two", "li", ["Row"])];
    const run = app(types, nodes, page("Row", "<div><Row /></div>"));
    expect(said(run)).toEqual([]);
    expect(run.graph.edges.filter((edge) => edge.to?.startsWith("@acme/kit"))).toEqual([]);
  });
});

/** The parser puts a `<tbody>` around a row that a server sends straight in a table, and only around one it sends. */
test("a row that may not be sent is left alone straight in a table", () => {
  const run = project({
    "app.tsx": `import { Component, list, renderPage, state } from "@ramonda/core";
      class Sure extends Component { render() { return <tr />; } }
      class Maybe extends Component { @state on = false; render() { return this.on && <tr />; } }
      class Rows extends Component { @state rows = []; row() { return <tr />; } render() { return list(this.rows, this.row); } }
      class App extends Component {
        render() { return <div><table><Sure /></table><table><Maybe /></table><table><Rows /></table></div>; }
      }
      export const answer = renderPage(<App />);`,
  });
  expect(run.findings["tag-needs-its-parent"].map((one) => one.givenBy)).toEqual(["Sure"]);
});

/** Core's own `Component` writes `this.props` in its constructor, and core is read from source by its own run. */
test("a class that sets its props keeps what is known of its children", () => {
  const { graph } = project({
    "package.json": '{ "name": "@acme/kit", "types": "index.d.ts" }',
    "a.tsx": `import { Component } from "@ramonda/core";
      class Base extends Component<{ children?: unknown }> { constructor(props: any) { super(props); (this as any).x = 1; this.props = props; } }
      export class Box extends Base { render() { return <ul>{this.props.children}</ul>; } }`,
  });
  expect(graph.nodes.find((node) => node.name === "Box")?.markup).toEqual({ outermost: ["ul"], around: ["ul"] });
});
