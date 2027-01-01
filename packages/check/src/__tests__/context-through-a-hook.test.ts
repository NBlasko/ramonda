import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { analyzeProject } from "../analyze";

/**
 * A package's context read through the package's hook, as an app reads `@ramonda/query`'s: it never touches the
 * pair, only `Query` and `QueryClientProvider`. Each case is an app of its own, with the package installed.
 */
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const PACKAGE = `
import { Component, createContext, Hook } from "@ramonda/core";
const [ClientProvider, ClientConsumer] = createContext({ client: 0 }, { label: "Client" });
const [ParamsProvider, ParamsConsumer] = createContext({ id: "" }, { label: "Params", optional: true });
export class QueryClientProvider extends Hook { provider = this.use(ClientProvider, () => ({ client: 1 })); }
export class TracedProvider extends QueryClientProvider {}
export class QueryRoot extends Component { c = this.use(QueryClientProvider); render() { return <div>{this.props.children}</div>; } }
export class Query extends Hook { context = this.use(ClientConsumer); params = this.use(ParamsConsumer); }
export class Pages extends Hook { query = this.use(Query); }
class ReadsImpl extends Hook { query = this.use(Query); }
export const Reads = ReadsImpl;
export class Infinite extends Query {}
export class TracedRoot extends Component { c = this.use(TracedProvider); render() { return <div>{this.props.children}</div>; } }
class TracedImpl extends QueryClientProvider {}
export const Traced = TracedImpl;
class Internal extends Component { render() { return <p>x</p>; } }
declare function clientOnly(of: unknown): typeof QueryRoot;
const Holder = clientOnly(QueryRoot);
export class Shell extends Component { render() { return <Holder>{this.props.children}</Holder>; } }
export { QueryRoot as Root, QueryClientProvider as default };
`;
const DECLARED = `
import { Component, Hook } from "@ramonda/core";
export declare class QueryClientProvider extends Hook {}
export declare class TracedProvider extends QueryClientProvider {}
export declare class QueryRoot extends Component { render(): unknown; }
export declare class Query extends Hook {}
export declare class Pages extends Hook {}
export declare const Made: typeof QueryRoot;
export declare const providers: { Client: typeof QueryRoot };
export declare const shell: { wrap(page: unknown): unknown };
export declare function withClient(page: unknown): unknown;
declare const Mixed_base: typeof QueryClientProvider;
export declare class Mixed extends Mixed_base {}
declare class Renamed$1 extends QueryClientProvider {}
export { Renamed$1 as Renamed };
export declare const Internal: typeof QueryRoot;
export declare class TracedRoot extends Component { render(): unknown; }
declare class TracedImpl extends QueryClientProvider {}
export declare const Traced: typeof TracedImpl;
export declare class QueryError extends Error {}
export declare class Infinite extends Query {}
export declare function open(page: unknown): void;
export declare const LIMIT = 6;
export declare const mark: unique symbol;
export declare const Reads: typeof ReadsImpl;
declare class ReadsImpl extends Hook {}
declare const attach: { one: unknown };
export { defineThing } from "./chunk";
export declare class Shell extends Component { render(): unknown; }
export declare function traced(): typeof QueryClientProvider;
export { QueryRoot as Root, QueryClientProvider as default };
`;
const config = (...files: string[]) =>
  JSON.stringify({
    extends: join(fixtures, "tsconfig.base.json"),
    compilerOptions: { paths: { "@ramonda/core": [join(fixtures, "framework.ts")] } },
    files: [...files, join(fixtures, "framework.ts"), join(fixtures, "jsx-runtime.ts")],
  });

function folder(files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ramonda-hook-context-")));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const own = folder({
  "package.json": '{"name":"@acme/query","version":"1.0.0"}',
  "src/index.tsx": PACKAGE,
  "tsconfig.json": config("src/index.tsx"),
});
const GRAPH_FILE = "node_modules/@acme/query/ramonda-graph.json";
const graph = analyzeProject(join(own, "tsconfig.json")).graph;
const graphFor = (declared: string) =>
  JSON.stringify({
    ...graph,
    describes: { file: "index.d.ts", hash: `sha256:${createHash("sha256").update(declared).digest("hex")}` },
  });

function missing(
  source: string,
  more: Record<string, string> = {},
  dependencies: Record<string, string> = {},
): string[] {
  const dir = folder({
    "package.json": JSON.stringify({ name: "app", dependencies: { "@acme/query": "1.0.0", ...dependencies } }),
    "node_modules/@acme/query/package.json": JSON.stringify({
      name: "@acme/query",
      version: "1.0.0",
      types: "index.d.ts",
      ramonda: { graph: "ramonda-graph.json" },
    }),
    "node_modules/@acme/query/index.d.ts": DECLARED,
    "node_modules/@acme/query/chunk.d.ts":
      "declare function defineThing(of: unknown): unknown;\nexport { defineThing as e, defineThing };",
    [GRAPH_FILE]: graphFor(DECLARED),
    "src/kit.ts": "export {};",
    "tsconfig.json": config("src/app.tsx", "src/kit.ts"),
    "src/app.tsx": `
import { AsyncLoad, bootstrap, Component, Hook } from "@ramonda/core";
import { Query } from "@acme/query";
class Todos extends Hook { query = this.use(Query); }
class Page extends Component {
  todos = this.use(Todos);
  render() { return <p>page</p>; }
}
${source}
bootstrap(<App />, document.body);
`,
    ...more,
  });
  const { issues, notes } = analyzeProject(join(dir, "tsconfig.json"));
  // A graph that was refused would make every quiet case below pass for nothing.
  expect(notes.filter((note) => note.includes("@acme/query"))).toEqual([]);
  return issues.map((issue) => `${issue.path.join(" > ")}: ${issue.context} at ${issue.line}`);
}

const app = (render: string, more = "") => `class App extends Component { ${more} render() { return ${render}; } }`;
const KIT = (dependsOn: object) => ({
  "node_modules/kit/package.json": JSON.stringify({ name: "kit", version: "1.0.0", types: "index.d.ts", ...dependsOn }),
  "node_modules/kit/index.d.ts": "export declare function wrap(page: unknown): unknown;",
});

describe("reported, where the app names nothing that publishes it", () => {
  test.each([
    ["through a hook of the app's own, at the line that uses it", app("<Page />"), "App > Page: Client at 6"],
    [
      "through a package's hook built on another",
      `import { Pages } from "@acme/query"; class Own extends Component { p = this.use(Pages); render() { return <p>x</p>; } } ${app("<Own />")}`,
      "App > Own: Client at 9",
    ],
  ])("%s", (_what, source, expected) => {
    expect(missing(source)).toEqual([expected]);
  });

  test.each([
    ["a constant of the package that its graph knows", `import { Reads } from "@acme/query";`, "r = this.use(Reads);"],
    [
      "an error of the package",
      `import { QueryError } from "@acme/query";`,
      "is = (e: unknown) => e instanceof QueryError;",
    ],
    ["a hook that extends one that only reads", `import { Infinite } from "@acme/query";`, "i = Infinite;"],
    ["its types, passed on", `export type * from "@acme/query";`, ""],
    ["a plain value of the package", `import { LIMIT, mark } from "@acme/query";`, "all = [LIMIT, mark];"],
    ["a word that is a private name in the package", "", "attach() {}"],
    ["a letter its bundler gave an export of an inner file", "", "on = (e: unknown) => e;"],
  ])("beside %s", (_what, imported, member) => {
    expect(missing(`${imported} ${app("<Page />", member)}`)).toContain("App > Page: Client at 6");
  });

  test("beside a package that does not use the one it comes from", () => {
    const source = `import { wrap } from "kit"; ${app("<div>{wrap(<Page />)}</div>")}`;
    expect(missing(source, KIT({}), { kit: "1.0.0" })).toEqual(["App > Page: Client at 6"]);
  });
});

describe("not reported, where the provider may be there", () => {
  const provider = 'import { QueryClientProvider } from "@acme/query";';
  const providers = `${provider} class Providers extends Component { c = this.use(QueryClientProvider); render() { return <div>{this.props.children}</div>; } }`;
  test.each([
    ["in the component above", `${provider} ${app("<Page />", "c = this.use(QueryClientProvider);")}`],
    [
      "under another name",
      `import { QueryClientProvider as Q } from "@acme/query"; ${app("<Page />", "c = this.use(Q);")}`,
    ],
    ["the default export", `import Whatever from "@acme/query"; ${app("<Page />", "c = this.use(Whatever);")}`],
    [
      "a hook made by a call to the package",
      `import { traced } from "@acme/query"; const Client = traced(); ${app("<Page />", "c = this.use(Client);")}`,
    ],
    [
      "a constant of the package",
      `import { Made } from "@acme/query"; ${app("(\n// ramonda-check-ignore it holds the provider\n<Made><Page /></Made>)")}`,
    ],
    [
      "a member of its object",
      `import { providers } from "@acme/query"; ${app("<providers.Client><Page /></providers.Client>")}`,
    ],
    ["a method of its object", `import { shell } from "@acme/query"; ${app("<div>{shell.wrap(<Page />)}</div>")}`],
    [
      "its function that gives nothing back",
      `import { open } from "@acme/query"; ${app("<p onclick={() => open(<Page />)}>x</p>")}`,
    ],
    ["its function", `import { withClient } from "@acme/query"; ${app("<div>{withClient(<Page />)}</div>")}`],
    [
      "its component with a tag its own run could not follow",
      `import { Shell } from "@acme/query"; ${app("<Shell><Page /></Shell>")}`,
    ],
    ["its class built on a mixin", `import { Mixed } from "@acme/query"; ${app("<Page />", "c = this.use(Mixed);")}`],
    [
      "its class a bundler renamed",
      `import { Renamed } from "@acme/query"; ${app("<Page />", "c = this.use(Renamed);")}`,
    ],
    [
      "its constant named as a private class of it",
      `import { Internal } from "@acme/query"; ${app("<Internal><Page /></Internal>")}`,
    ],
    [
      "the default export, by name",
      `import { default as Q } from "@acme/query"; ${app("<Page />", "c = this.use(Q);")}`,
    ],
    [
      "its component that uses a class extending the provider",
      `import { TracedRoot } from "@acme/query"; ${app("<TracedRoot><Page /></TracedRoot>")}`,
    ],
    [
      "its constant for such a class",
      `import { Traced } from "@acme/query"; ${app("<Page />", "c = this.use(Traced);")}`,
    ],
    ["a name its export gives it", `import { Root } from "@acme/query"; ${app("<Root><Page /></Root>")}`],
    [
      "that name, handed on as a value",
      `import { Root } from "@acme/query"; declare function show(...all: unknown[]): unknown; ${app("<div>{show(Root, <Page />)}</div>")}`,
    ],
    [
      "through a namespace",
      `import * as q from "@acme/query"; ${app("<Page />", "c = this.use(q.QueryClientProvider);")}`,
    ],
    [
      "a wrapper handed what a method writes",
      `${providers} ${app("<Providers>{this.page()}</Providers>", "page() { return <Page />; }")}`,
    ],
    [
      "a wrapper in a base class's render",
      `${providers} abstract class Layout extends Component { render() { return <Providers>{this.props.children}</Providers>; } } class Own extends Layout {} ${app("<Own><Page /></Own>")}`,
    ],
    [
      "a method of an object",
      `${providers} const shell = { wrap(page: unknown) { return <Providers>{page}</Providers>; } }; ${app("<div>{shell.wrap(<Page />)}</div>")}`,
    ],
    [
      "a class of the package that extends the provider",
      `import { TracedProvider } from "@acme/query"; ${app("<Page />", "c = this.use(TracedProvider);")}`,
    ],
    [
      "a component of the package that holds the provider",
      `import { QueryRoot } from "@acme/query"; ${app("<QueryRoot><Page /></QueryRoot>")}`,
    ],
    [
      "a lazy load that names it in a string",
      app(
        '<AsyncLoad lazy={this.load} namedExport="QueryRoot" loadedProps={{ children: <Page /> }} />',
        "load = () => import(String(this));",
      ),
    ],
  ])("%s", (_what, source) => {
    expect(missing(source)).toEqual([]);
  });

  test("a component of the package, as its default export", () => {
    const shell = "node_modules/@acme/query/index.d.ts";
    const source = `import Shell from "@acme/query"; ${app("<Shell><Page /></Shell>")}`;
    const declared = DECLARED.replace("QueryClientProvider as default", "QueryRoot as default");
    expect(missing(source, { [shell]: declared, [GRAPH_FILE]: graphFor(declared) })).toEqual([]);
  });

  test("the package under another name", () => {
    const source = `import { withClient } from "query"; ${app("<div>{withClient(<Page />)}</div>")}`;
    const alias = {
      "node_modules/query/package.json": '{"name":"@acme/query","version":"1.0.0","types":"index.d.ts"}',
    };
    expect(missing(source, { ...alias, "node_modules/query/index.d.ts": DECLARED })).toEqual([]);
  });

  test.each([
    ["by name", 'export * from "@acme/query";', 'import { Root } from "./kit";', "<Root><Page /></Root>"],
    ["whole", 'export * from "@acme/query";', 'import * as kit from "./kit";', "<div>{kit.withClient(<Page />)}</div>"],
    [
      "under a name",
      'export * as q from "@acme/query";',
      'import { q } from "./kit";',
      "<div>{q.withClient(<Page />)}</div>",
    ],
  ])("a file of the app that passes the package on, %s", (_how, kit, imported, render) => {
    expect(missing(`${imported} ${app(render)}`, { "src/kit.ts": kit })).toEqual([]);
  });

  test.each([
    ["a function", "export declare function Sub(page: unknown): unknown;"],
    [
      "a component its graph does not have",
      'import { Component } from "@ramonda/core"; export declare class Sub extends Component { render(): unknown; }',
    ],
  ])("a second entry of the package, %s", (_what, declared) => {
    const source = `import { Sub } from "@acme/query/sub"; declare const show: (...of: unknown[]) => unknown; ${app("<div>{show(Sub, <Page />)}</div>")}`;
    const sub = {
      "node_modules/@acme/query/sub/package.json": '{"type":"module","types":"index.d.ts"}',
      "node_modules/@acme/query/sub/index.d.ts": declared,
    };
    expect(missing(source, sub)).toEqual([]);
  });

  test("a package that an installed package depends on uses it", () => {
    const source = `import { wrap } from "kit"; ${app("<div>{wrap(<Page />)}</div>")}`;
    const core = { name: "kit-core", version: "1.0.0", dependencies: { "@acme/query": "^1.0.0" } };
    const kit = {
      ...KIT({ dependencies: { "kit-core": "1.0.0" } }),
      "node_modules/kit-core/package.json": JSON.stringify(core),
    };
    expect(missing(source, kit, { kit: "1.0.0" })).toEqual([]);
  });

  test("another installed package uses the one it comes from", () => {
    const source = `import { wrap } from "kit"; ${app("<div>{wrap(<Page />)}</div>")}`;
    const kit = KIT({ peerDependencies: { "@acme/query": "^1.0.0" } });
    expect(missing(source, kit, { kit: "1.0.0" })).toEqual([]);
  });
});
