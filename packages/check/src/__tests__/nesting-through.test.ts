import { describe, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";
import { certify } from "../certify";
import { made, project } from "./projectInAFolder";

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
    const [set, unset] = [true, false].map((is) => [{ prop: "href", set: is }]);
    const asked = [{ prop: "plain", set: true }];
    const either = [
      { tag: "a", when: set },
      { tag: "button", when: unset },
    ];
    expect(markup).toEqual({
      Anchor: { outermost: ["a"], inside: ["a"], around: ["a"] },
      Teaser: { outermost: ["article"], inside: ["a"], around: ["article", "section"] },
      Action: {
        sometimes: either,
        shows: [
          { tags: ["a"], when: set },
          { tags: ["button"], when: unset },
        ],
      },
      Row: { outermost: ["tr"], around: ["tr"] },
      Rows: {
        outermost: ["tr"],
        mayBeNothing: true,
        sometimes: [{ tag: "tr", when: [{ prop: "rows", set: true, rows: true }] }],
      },
      Handed: { sometimes: either, shows: [{ tags: ["button"], when: unset }] },
      Rest: { sometimes: either, shows: [{ tags: ["button"], when: unset }] },
      Styled: { outermost: ["label"], inside: ["label"], around: ["label"] },
      Bullets: { outermost: ["nav"], around: ["nav", "ul"] },
      Keep: { around: [] },
      Twice: {
        outermost: ["div"],
        shows: [{ tags: ["li"] }, { tags: ["ol"] }, { tags: ["ul"] }],
      },
      Parts: { outermost: ["caption", "tbody", "thead"] },
      Maybe: { outermost: ["tr"], mayBeNothing: true, sometimes: [{ tag: "tr", when: asked }] },
      Beside: { sometimes: [{ tag: "tr", when: asked }] },
      Guarded: {
        outermost: ["a"],
        mayBeNothing: true,
        sometimes: [
          { tag: "a", inside: true, when: asked },
          { tag: "a", when: asked },
        ],
      },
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

  test("a dependency compiled from source has names of its own", () => {
    expect(
      givenAs({
        "two.tsx": TWO,
        "a.tsx": `import { One } from "./two"; import { Row as Theirs } from "./vendor/row";
          export const Row = One as any; export const kept = Theirs;`,
        "vendor/package.json": '{ "name": "@acme/vendor" }',
        "vendor/row.tsx": `import { Component } from "@ramonda/core"; export class Row extends Component { render() { return <td />; } }`,
      }).One,
    ).toEqual(["Row"]);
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
    expect(run.graph.edges.filter((edge) => edge.to?.startsWith("@acme/kit"))).toHaveLength(1);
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

/** The router and core read core's `Component` from source, and it does more with its props than keep them. */
test("core's own base class, read from source, leaves what is known of a component's children", () => {
  const { graph } = project({
    "tsconfig.json": JSON.stringify({
      extends: join(fixtures, "tsconfig.base.json"),
      compilerOptions: { paths: { "@ramonda/core": ["./core/index.ts"] } },
      include: ["*.tsx", "core/*.ts", join(fixtures, "jsx-runtime.ts")],
    }),
    "package.json": '{ "name": "@acme/kit", "types": "index.d.ts" }',
    "core/package.json": '{ "name": "@ramonda/core" }',
    "core/index.ts": `interface Base { props: any }
      declare function proxy(one: any): any; declare function runtime(one: any, props: any): any;
      export abstract class Component<P = any> implements Base {
        props: any; run: any;
        constructor(props: P) { this.props = proxy(this); this.run = runtime(this, props); }
        abstract render(): any;
      }`,
    "a.tsx": `import { Component } from "@ramonda/core";
      export class Box extends Component { render() { return <ul>{this.props.children}</ul>; } }`,
  });
  expect(graph.nodes.find((node) => node.name === "Box")?.markup).toEqual({ outermost: ["ul"], around: ["ul"] });
});

/** What a run says of the components of one file, as a package. */
const markupOf = (source: string) =>
  Object.fromEntries(
    project({
      "package.json": '{ "name": "@acme/kit", "types": "index.d.ts" }',
      "a.tsx": `import { Component, list, forwarded } from "@ramonda/core";
        type Props = { children?: any; href?: string; on?: boolean; rows: { id: string }[] };
        ${source}`,
    }).graph.nodes.map((node) => [node.name, node.markup]),
  );

describe("where children stand is said only when every way they are handed on is known", () => {
  test.each([
    ["a spread inside another element", "if (this.props.href) return <p><a {...this.props} /></p>;"],
    ["core's forwarded", 'if (this.props.href) return <a {...forwarded(this, ["on"])} />;'],
    ["a fallback for the props", "const { href, ...rest } = this.props ?? {}; if (href) return <a {...rest} />;"],
    ["parts of the children", "const [first] = this.props.children; if (this.props.on) return <p>{first}</p>;"],
    ["only a comment between the tags", "if (this.props.href) return <a {...this.props}>{/* theirs */}</a>;"],
    ["a cast", "if (this.props.href) return <a {...(this.props as any)} />;"],
    [
      "markup that holds them, also given to a method",
      "const inner = <>{this.props.children}</>; if (this.props.href) return this.frame(inner); if (this.props.on) return <button>{inner}</button>;",
      "frame(inner: any) { return <a>{inner}</a>; }",
    ],
    [
      "a method that shows them, also read in a prop",
      "if (this.props.on) return <Modal footer={this.body()} />; if (this.props.href) return this.body();",
      "body() { return <button>{this.props.children}</button>; }",
    ],
    [
      "markup that holds them, given by its name alone",
      "const inner = <>{this.props.children}</>; if (this.props.href) return field({ inner }); return <button>{inner}</button>;",
    ],
    [
      "a second name for the children",
      "const { children } = this.props; const body = children; if (this.props.on) return <Modal content={body} />;",
    ],
    ["a getter an installed base has", "if (this.props.on) return this.link;"],
    [
      "children taken apart with the props",
      "const { children: [first] } = this.props; if (this.props.on) return <a>{first}</a>;",
    ],
    ["a field made of the component itself", "if (this.props.href) return this.link();", "link = field(this);"],
    [
      "a hook given them by its props callback",
      "if (this.props.on) return null;",
      "sheet = this.use(Modal, (self: any) => ({ children: self.props.children }));",
    ],
    [
      "a hook given a method that shows them",
      "if (this.props.on) return null; if (this.props.href) return this.body();",
      "body() { return <button>{this.props.children}</button>; } sheet = this.use(Modal, (self: any) => ({ children: self.body() }));",
    ],
    [
      "a member read by a key",
      'if (this.props.href) return <a>{this["body"]()}</a>; if (this.props.on) return this.body();',
      "body() { return <button>{this.props.children}</button>; }",
    ],
    ["a quoted key", 'const { "children": kids } = this.props; if (this.props.href) return <a>{kids}</a>;'],
    [
      "a hook given a props callback by name",
      "if (this.props.on) return null;",
      "sheet = this.use(Modal, this.opts); opts(self: any) { return { children: self.props.children }; }",
    ],
    [
      "a hook given a props callback in a cast",
      "if (this.props.on) return null;",
      "sheet = this.use(Modal, ((self: any) => ({ children: self.props.children })) as any);",
    ],
    [
      "a hook given a props callback this cannot read",
      "if (this.props.on) return null;",
      "sheet = this.use(Modal, field);",
    ],
    [
      "a field its constructor fills from the props",
      "if (this.props.on) return <a>{this.kids}</a>;",
      "kids: any; constructor(props: any) { super(props); this.kids = props.children; }",
    ],
    [
      "a hook whose props are made of the component",
      "if (this.props.on) return null;",
      "sheet = this.use(Modal, () => ({ children: field(this) }));",
    ],
    [
      "a hook given the component itself",
      "if (this.props.on) return null;",
      "sheet = this.use(Modal, { owner: this });",
    ],
    [
      "a field the render does not read, made of the component",
      "if (this.props.on) return null;",
      "sheet = field(this);",
    ],
    [
      "a hook given what an installed base has",
      "if (this.props.on) return null;",
      "sheet = this.use(Modal, (self: any) => ({ children: self.link() }));",
    ],
    [
      "the same through this",
      "if (this.props.on) return null;",
      "sheet = this.use(Modal, () => ({ children: this.link() }));",
    ],
    ["a cast constant of the props", "const rest = this.props as any; if (rest.href) return <a {...rest} />;"],
    ["a second name for the props", "const one = this.props; const two = one; if (two.href) return <a {...two} />;"],
    ["the component handed to a function", "if (this.props.href) return field(this);"],
    ["what an installed base renders", "if (this.props.href) return super.render();"],
    ["a method an installed base has", "if (this.props.href) return this.link();"],
    ["the component taken apart", "const { props } = this; if (props.href) return <a {...props} />;"],
    ["a call that takes the props", "if (this.props.href) return field(this.props);"],
  ])("%s", (_, way, members?: string) => {
    const found = markupOf(`declare const field: any; declare const Modal: any;
      export class Box extends Component<Props> {
        ${members ?? ""}
        render() { ${way} return <button type="button">{this.props.children}</button>; }
      }`);
    expect(found.Box?.around).toBeUndefined();
  });

  test("a method that shows them deeper each time it calls itself", () => {
    const found = markupOf(`export class Nest extends Component<Props> {
      nest(n: number): any { return n > 0 ? <ul>{this.nest(n - 1)}</ul> : this.props.children; }
      render() { return this.nest(1); } }`);
    expect(found.Nest).toBeUndefined();
  });

  test("a method and a constant read only where they show them", () => {
    const found = markupOf(`export class Box extends Component<Props> {
      body() { return <>{this.props.children}</>; }
      onClick() { console.log(this.props.href); }
      render() { const inner = <ul>{this.body()}</ul>; return <nav onclick={this.onClick}>{inner}</nav>; } }`);
    expect(found.Box?.around).toEqual(["nav", "ul"]);
  });

  test("a hook whose props callback reads other props leaves them where they are", () => {
    const found = markupOf(`declare const Modal: any; export class Box extends Component<Props> {
      sheet = this.use(Modal, (self: any) => ({ title: self.props.href, on: self.sheet, onclose: self.close })); close() {}
      render() { return <ul>{this.props.children}</ul>; } }`);
    expect(found.Box?.around).toEqual(["ul"]);
  });

  test("and children written out beside a spread are the ones shown", () => {
    const found = markupOf(`
      export class One extends Component<Props> {
        render() { return <a {...forwarded(this, ["on"])}>{this.props.children}</a>; }
      }
      export class Two extends Component<Props> {
        render() { const { children, ...rest } = this.props; return <a {...rest}>{children}</a>; }
      }`);
    expect([found.One?.around, found.Two?.around]).toEqual([["a"], ["a"]]);
  });
});

test("a row handed to a component that shows more than its children is not all it gives", () => {
  const found = markupOf(`
    export class Words extends Component<Props> { render() { return <>words{this.props.children}</>; } }
    export class Box extends Component<Props> { render() { return <Words rows={[]}>{this.props.on && <tr />}</Words>; } }`);
  expect(found.Box).toEqual({ sometimes: [{ tag: "tr", when: [{ prop: "on", set: true }] }] });
});

describe("a render whose end is not reached", () => {
  test.each([
    ["if (this.props.on) { return <tr />; } else { return <tr className='x' />; }"],
    ["switch (this.props.href) { case 'a': return <tr />; default: return <tr />; }"],
    ["try { return <tr />; } catch { return <tr />; }"],
    ["{ return <tr />; }"],
  ])("%s surely gives a row", (body) => {
    expect(markupOf(`export class Box extends Component<Props> { render() { ${body} } }`).Box).toEqual({
      outermost: ["tr"],
    });
  });

  test.each([
    ["if (this.props.on) { return <tr />; }"],
    ["switch (this.props.href) { case 'a': return <tr />; }"],
    ["switch (this.props.href) { case 'a': break; default: return <tr />; }"],
    ["try { return <tr />; } catch {}"],
  ])("%s may give nothing", (body) => {
    expect(markupOf(`export class Box extends Component<Props> { render() { ${body} } }`).Box).toMatchObject({
      outermost: ["tr"],
      mayBeNothing: true,
    });
  });
});

test("what is filled or written again after it is made is not what was written first", () => {
  const found = markupOf(`declare const fill: any; export const items: any[] = [];
    export class Filled extends Component<Props> {
      render() {
        const out: any[] = [];
        for (const row of this.props.rows) out.push(<tr key={row.id} />);
        if (this.props.on) return out;
        return <li>none</li>;
      } }
    export class Chosen extends Component<Props> {
      render() { const out: any[] = this.props.on ? [<li />] : []; out.push(<tr />); return out; } }
    export class Given extends Component<Props> {
      render() { const out = [<li />]; fill(out); return out; } }
    export class Mapped extends Component<Props> {
      render() { const out = this.props.rows.map((row) => <li key={row.id} />); return out; } }
    export class Parts extends Component<Props> {
      render() { const out = [<td />, <th />]; return out; } }
    export class Cast extends Component<Props> {
      render() { const out: any = []; (out as any[]).push(<tr />); if (this.props.on) return out; return <li />; } }
    export class Short extends Component<Props> {
      render() { const out: any = []; fill({ out }); if (this.props.on) return out; return <li />; } }
    export class Shared extends Component<Props> { render() { return this.props.on ? items : <li />; } }
    export class Replaced extends Component<Props> {
      row(): any { return <tr />; } plain() { this.row = () => <li />; } render() { return this.row(); } }
    export class Hidden extends Component<Props> {
      #row: any = () => <tr />; plain() { this.#row = () => <li />; } render() { return this.#row(); } }
    export class Columns extends Component<Props> {
      render() {
        const left: any[] = [], right: any[] = [];
        this.props.rows.forEach((row, at) => (at % 2 ? left : right).push(<p key={row.id} />));
        if (this.props.on) return left;
        return <li />;
      } }
    export class Written extends Component<Props> {
      view: any = () => <tr />;
      open() { this.view = () => <div />; }
      render() { return this.view(); } }
    export class Kept extends Component<Props> { view = () => <tr />; render() { return this.view(); } }`);
  const li = { sometimes: [{ tag: "li", when: [{ prop: "on", set: false }] }] };
  expect(found).toEqual({
    Filled: li,
    Chosen: undefined,
    Given: undefined,
    Mapped: {
      outermost: ["li"],
      mayBeNothing: true,
      sometimes: [{ tag: "li", when: [{ prop: "rows", set: true, rows: true }] }],
    },
    Parts: { outermost: ["td", "th"] },
    Written: undefined,
    Columns: li,
    Cast: li,
    Short: li,
    Shared: li,
    Replaced: undefined,
    Hidden: undefined,
    Kept: { outermost: ["tr"] },
  });
});

test("a second name for the children is followed", () => {
  const found = markupOf(`export class Box extends Component<Props> {
    render() { const { children } = this.props; const body = children; return <ul>{body}</ul>; } }`);
  expect(found.Box?.around).toEqual(["ul"]);
});

test("two components that show each other are read the same whichever comes first", () => {
  const item =
    "export class Item extends Component<Props> { render() { return <li><a>x</a><Menu rows={[]} /></li>; } }";
  const menu = `export class Menu extends Component<Props> {
    render() { return <ul>{list(this.props.rows, (row) => <Item key={row.id} rows={[]} />)}</ul>; } }`;
  const [one, other] = [markupOf(`${item}\n${menu}`), markupOf(`${menu}\n${item}`)];
  expect(one).toEqual(other);
  expect(one).toEqual({
    Item: { outermost: ["li"], inside: ["a"] },
    Menu: {
      outermost: ["ul"],
      sometimes: [{ tag: "a", inside: true, when: [{ prop: "rows", set: true, rows: true }] }],
    },
  });
});

test("of two members of one name the one a render reads is read", () => {
  const found = markupOf(`
    export class Static extends Component<Props> {
      static row() { return <li />; } row() { return <tr />; } render() { return this.row(); } }
    export class Setter extends Component<Props> {
      set body(value: any) {} get body() { return <tr />; } render() { return this.body; } }
    export class Overload extends Component<Props> {
      row(a: string): any; row(a: number): any; row() { return <tr />; } render() { return this.row(1); } }`);
  const row = { outermost: ["tr"] };
  expect(found).toEqual({ Static: row, Setter: row, Overload: row });
});

test("a certificate counts a class given out as a constant, by the name an app imports", () => {
  const files = {
    "package.json": '{ "name": "@acme/kit", "types": "index.d.ts" }',
    "a.tsx": `import { Component } from "@ramonda/core";
      class ChartImpl extends Component { render() { return <p>{window.innerWidth}</p>; } }
      export const Chart = ChartImpl as any;`,
  };
  const run = project(files);
  const { covers, onAServer } = certify(run, made.at(-1)!, { name: "@acme/kit", version: "1.0.0" });
  expect(covers.exported).toBe(1);
  expect(onAServer?.browserOnly.map((one) => one.name)).toEqual(["Chart"]);
});

test("an element handed to a function stands where the function puts it", () => {
  const run = project({
    "app.tsx": `import { Component, bootstrap, list } from "@ramonda/core";
      class Row extends Component { render() { return <tr />; } }
      class App extends Component {
        rows = [{ id: "a" }];
        frame(row: any) { return <table><tbody>{row}</tbody></table>; }
        render() {
          return <div>{this.frame(<Row />)}{this.frame(<tr />)}{this.rows.map((row) => <Row key={row.id} />)}</div>;
        }
      }
      bootstrap(<App />, null);`,
  });
  expect(run.findings["tag-needs-its-parent"].map((one) => one.givenBy)).toEqual(["Row"]);
});

/** What asks whether anything is around an element at all still looks through the call it is handed to. */
test("a field handed to a function between the tags of a label is in the label", () => {
  const run = project({
    "app.tsx": `import { Component, bootstrap } from "@ramonda/core";
      class App extends Component {
        hint(field: any) { return <span>{field}</span>; }
        render() { return <label>Name {this.hint(<input name="n" />)}</label>; }
      }
      bootstrap(<App />, null);`,
  });
  expect(run.findings["control-with-no-label"]).toEqual([]);
});

test("a row built in a callback stands where the callback's answer does, when that is known", () => {
  const run = project({
    "app.tsx": `import { Component, bootstrap, list } from "@ramonda/core";
      class Row extends Component { render() { return <tr />; } }
      class App extends Component {
        rows = [{ id: "a" }]; isShort = false;
        table(row: any) { return <table><tbody>{this.rows.map(row)}</tbody></table>; }
        map(row: any) { return this.table(row); }
        render() {
          return (
            <div>
              {this.table((row: any) => <Row key={row.id} />)}
              {this.map((row: any) => <Row key={row.id} />)}
              <p>{list(this.rows, this.isShort ? (row) => <tr key={row.id} /> : (row) => <Row key={row.id} />)}</p>
              <h1>{this.rows.flatMap((row) => [<Row key={row.id} />])}</h1>
            </div>
          );
        }
      }
      bootstrap(<App />, null);`,
  });
  expect(run.findings["tag-needs-its-parent"].map((one) => one.found)).toEqual(["p", "p", "h1"]);
});
