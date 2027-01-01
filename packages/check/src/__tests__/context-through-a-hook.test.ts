import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { analyzeProject } from "../analyze";

/**
 * A context read through a hook, as an app reads `@ramonda/query`'s: it never touches the pair, only `Query`
 * and `QueryClientProvider`, the hooks that hold its halves.
 *
 * Each case is an app of its own, since the question is asked of a whole app: does anything mounted publish it?
 */
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const SHARED = `
import { AsyncLoad, bootstrap, Component, createContext, Hook } from "@ramonda/core";
const [ClientProvider, ClientConsumer] = createContext({ client: 0 }, { label: "Client" });
const [ParamsProvider, ParamsConsumer] = createContext({ id: "" }, { label: "Params", optional: true });
class QueryClientProvider extends Hook { provider = this.use(ClientProvider, () => ({ client: 1 })); }
class Query extends Hook { context = this.use(ClientConsumer); params = this.use(ParamsConsumer); }
class Todos extends Hook { query = this.use(Query); }
class Page extends Component { todos = this.use(Todos); render() { return <p>page</p>; } }
class Providers extends Component {
  client = this.use(QueryClientProvider);
  render() { return <div>{this.props.children}</div>; }
}
declare const Kit: (props: { children?: unknown }) => unknown;
declare const KitProviders: typeof QueryClientProvider;
declare function __h(tag: unknown, props: unknown, ...children: unknown[]): unknown;
declare function wrap(page: unknown): unknown;
declare function mixin(base: typeof Hook): typeof Hook;
`;

function missing(app: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "ramonda-hook-context-"));
  made.push(dir);
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "package.json"), '{"name":"app"}');
  writeFileSync(join(dir, "src", "app.tsx"), `${SHARED}${app}\nbootstrap(<App />, document.body);\n`);
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      extends: join(fixtures, "tsconfig.base.json"),
      compilerOptions: { paths: { "@ramonda/core": [join(fixtures, "framework.ts")] } },
      files: ["src/app.tsx", join(fixtures, "framework.ts"), join(fixtures, "jsx-runtime.ts")],
    }),
  );
  return analyzeProject(join(dir, "tsconfig.json")).issues.map(
    (issue) => `${issue.path.join(" > ")}: ${issue.context}`,
  );
}

const app = (render: string, more = "") => `class App extends Component { ${more} render() { return ${render}; } }`;

describe("reported, where nothing in the app publishes it", () => {
  test.each([
    ["a page whose hook is built on the hook that reads", app("<Page />"), "App > Page: Client"],
    ["a component that only inherits the read", `class Own extends Page {} ${app("<Own />")}`, "App > Own: Client"],
    [
      "one beside a hook whose base class publishes nothing, as `Interval`'s in core",
      `abstract class Scheduled extends Hook {} class Interval extends Scheduled {} ${app("<Page />", "tick = this.use(Interval);")}`,
      "App > Page: Client",
    ],
    [
      "one handed to a function that puts nothing around it",
      `function plain(page: unknown) { return <div>{page}</div>; } ${app("<div>{plain(<Page />)}</div>")}`,
      "App > Page: Client",
    ],
    [
      "one in an app whose only provider is never mounted",
      `class Unused extends Component { render() { return <Providers />; } } ${app("<Page />")}`,
      "App > Page: Client",
    ],
  ])("%s", (_what, source, expected) => {
    expect(missing(source)).toEqual([expected]);
  });
});

describe("not reported, where the provider is there or may be", () => {
  test.each([
    ["above it", app("<Providers><Page /></Providers>")],
    ["in the component itself", app("<Page />", "client = this.use(QueryClientProvider);")],
    [
      "on a base class",
      `abstract class Base extends Component { client = this.use(QueryClientProvider); } class Own extends Base { t = this.use(Todos); render() { return <p>x</p>; } } ${app("<Own />")}`,
    ],
    [
      "a provider extended by the app",
      `class Own extends QueryClientProvider {} ${app("<Page />", "client = this.use(Own);")}`,
    ],
    [
      "a wrapper handed what a method writes",
      app("<Providers>{this.page()}</Providers>", "page() { return <Page />; }"),
    ],
    [
      "a wrapper that forwards its children to another",
      `class Layout extends Component { render() { return <Providers>{this.props.children}</Providers>; } } ${app("<Layout><Page /></Layout>")}`,
    ],
    ["a wrapper called through the factory", app("__h(Providers, null, <Page />)")],
    ["a tag nothing resolves", app("<Kit>{this.page()}</Kit>", "page() { return <Page />; }")],
    [
      "a wrapper in the render of a base class",
      `abstract class Layout extends Component { render() { return <Providers>{this.props.children}</Providers>; } } class Own extends Layout {} ${app("<Own><Page /></Own>")}`,
    ],
    ["a function from a package, handed the page", app("<div>{wrap(<Page />)}</div>")],
    ["a factory call nothing resolves", app("__h(Kit, null, <Page />)")],
    ["a hook from a package with no graph", app("<Page />", "kit = this.use(KitProviders);")],
    ["a hook chosen at runtime", app("<Page />", "kit = this.use(this.props.provider);")],
    ["a base class made by a call", `class Own extends mixin(Hook) {} ${app("<Page />", "own = this.use(Own);")}`],
  ])("%s", (_what, source) => {
    expect(missing(source)).toEqual([]);
  });

  test("a context declared optional, read by the same hook", () => {
    expect(missing(app("<Page />")).join()).not.toContain("Params");
  });
});
