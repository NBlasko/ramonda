import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterAll, describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";
import { certify, renderCertificate } from "../certify";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures");
const run = (name: string) => analyzeProject(join(fixtures, name, "tsconfig.json"));

/**
 * What an installed package's component reads from the browser, across the package boundary.
 *
 * The package's own run reports nothing: a chart made for a browser is no fault there. Its graph says what
 * the first render surely reads, and the app that renders on a server is told at its own tag.
 */
describe("what a package's first render does, written in its graph", () => {
  const vendor = run("vendor-charts");
  const facts = Object.fromEntries(vendor.graph.nodes.map((node) => [node.name, node.firstRender]));
  const id = (name: string) => `@acme/charts/src/index.tsx#${name}`;

  test("the reads, what it builds and whether it shows its children", () => {
    expect(facts.Chart).toEqual({
      reads: [{ read: "window.innerWidth", absent: true, at: "@acme/charts/src/index.tsx:5:11" }],
    });
    expect(facts.Frame).toEqual({ builds: [id("Chart")] });
    expect(facts.Board).toEqual({ builds: [id("Frame")] });
    expect(facts.SafeChart).toEqual({});
    expect(facts.Panel).toEqual({ showsChildren: true });
    expect(facts.Card).toEqual({ builds: [id("Panel")], showsChildren: true });
    expect(facts.Drawer).toEqual({});
    expect(facts.Themed).toEqual({ builds: [id("Media")] });
    expect(facts.Media).toMatchObject({ reads: [{ read: "window.matchMedia" }] });
  });

  test("the package itself is not told off for it", () => {
    expect(vendor.findings["browser-read-in-the-first-render"]).toEqual([]);
    expect(vendor.findings["installed-component-reads-the-browser"]).toEqual([]);
  });

  test("and the graph it published is the one this run writes", () => {
    const published = JSON.parse(readFileSync(join(fixtures, "vendor-charts/published/ramonda-graph.json"), "utf8"));
    expect(published).toEqual(JSON.parse(JSON.stringify(vendor.graph)));
  });

  test("an app's own graph carries none of it", () => {
    const own = run("installed-browser-read").graph.nodes.filter((node) => !node.id.startsWith("@acme/charts"));
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter((node) => node.firstRender !== undefined)).toEqual([]);
  });
});

describe("an installed component that reads the browser", () => {
  const app = run("installed-browser-read");
  const found = app.findings["installed-component-reads-the-browser"];
  const source = readFileSync(join(fixtures, "installed-browser-read/app.tsx"), "utf8").split("\n");
  const linesWith = (mark: string) => source.flatMap((line, at) => (line.includes(mark) ? [at + 1] : []));

  test("is reported where the app surely shows it on a server, and nowhere else", () => {
    // One stands in the text above.
    const marked = linesWith("REPORT").filter((line) => line > 12);
    expect(marked).toHaveLength(7);
    expect(found.map((issue) => issue.line).sort((a, b) => a - b)).toEqual(marked);
  });

  test("names the way to the read inside the package", () => {
    const board = found.find((issue) => issue.component === "Board");
    expect(board).toMatchObject({
      kind: "component",
      read: "window.innerWidth",
      absent: true,
      through: ["Board", "Frame", "Chart"],
      readAt: "@acme/charts/src/index.tsx:5:11",
      others: 0,
    });
    expect(found.find((issue) => issue.kind === "hook")?.component).toBe("Media");
  });

  /** An installed wrapper was taken to keep its children, so nothing between its tags was looked at. */
  test("what the app hands a wrapper that shows its children is on the page too", () => {
    const own = app.findings["browser-read-in-the-first-render"];
    expect(own.map((issue) => [issue.component, issue.line])).toEqual([["Size", linesWith("OWN")[0]]]);
  });

  test("a written reason is heard", () => {
    expect(app.annotated.map((site) => site.what)).toEqual(["installed-component-reads-the-browser"]);
  });

  test("a graph that does not say is a note, and not an error", () => {
    expect(app.notes.filter((note) => note.includes("a server may render"))).toHaveLength(1);
    expect(app.notes.join("\n")).toContain("@acme/hooks");
  });

  test("an app only a browser runs is told nothing", () => {
    const spa = run("installed-browser-read-spa");
    expect(spa.findings["installed-component-reads-the-browser"]).toEqual([]);
    expect(spa.notes).toEqual([]);
  });
});

describe("the certificate of a package", () => {
  test("names what a server cannot render, and makes no fault of it", () => {
    const certificate = certify(run("vendor-charts"), join(fixtures, "vendor-charts"), {
      name: "@acme/charts",
      version: "1.0.0",
    });
    expect(certificate.onAServer?.browserOnly.map((one) => one.name).sort()).toEqual([
      "Board",
      "Chart",
      "Media",
      "Themed",
    ]);
    const said = renderCertificate(certificate);
    expect(said).toContain("On a server: 4 of the 8 exported surely read the browser");
    expect(said).toContain("Board — `window.innerWidth` through Board → Frame → Chart");
    expect(said).toContain("Every claim holds");
  });
});

/** Packages written to disk and installed the way a package manager does it, each with a graph of its own. */
describe("packages found in node_modules", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ramonda-installed-")));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const write = (path: string, text: string): string => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };

  interface Package {
    name: string;
    /** What its entry says, by default a declaration of `exports`. */
    entry?: string;
    exports?: string;
    /** `index.tsx` for a package whose types are its source. */
    types?: string;
    nodes: object[];
    dependencies?: Record<string, string>;
    /** For one that ships no graph. */
    graphless?: boolean;
    /** For one with no name of its own: what its graph calls it. */
    unnamed?: boolean;
  }
  const install = (at: string, { name, entry, exports, types = "index.d.ts", nodes, ...rest }: Package): void => {
    const text = entry ?? declared(exports ?? "");
    const hash = createHash("sha256").update(text).digest("hex");
    const graph = {
      schema: 1,
      scope: "library",
      package: { name, version: "1.0.0" },
      hash: "",
      describes: { file: types, hash: `sha256:${hash}` },
      nodes,
      edges: [],
    };
    const about = {
      ...(rest.unnamed ? {} : { name }),
      version: "1.0.0",
      types,
      dependencies: rest.dependencies,
      ...(rest.graphless ? {} : { ramonda: { graph: "graph.json" } }),
    };
    write(`${at}/package.json`, JSON.stringify(about));
    write(`${at}/${types}`, text);
    write(`${at}/graph.json`, JSON.stringify(graph));
  };
  const declared = (name: string) =>
    `import { Component } from "@ramonda/core";\nexport declare class ${name} extends Component {}\n`;
  const node = (id: string, firstRender?: object, exported = true) => ({
    id,
    kind: "component",
    name: id.split("#")[1],
    at: `${id.split("#")[0]}:1:1`,
    ...(exported ? { exported: true } : {}),
    ...(firstRender === undefined ? {} : { firstRender }),
  });
  const reading = (read: string) => ({ reads: [{ read, absent: true, at: "somewhere:4:9" }] });

  const chart = node("@acme/charts/src/Chart.tsx#Chart", reading("window.innerWidth"));

  const project = (at: string, files: string[], paths: object): string => {
    const base = JSON.parse(readFileSync(join(fixtures, "tsconfig.base.json"), "utf8")) as { compilerOptions: object };
    return write(
      at,
      JSON.stringify({
        compilerOptions: {
          ...base.compilerOptions,
          paths: { "@ramonda/core": [join(fixtures, "framework.ts")], ...paths },
        },
        files: [...files, join(fixtures, "framework.ts"), join(fixtures, "jsx-runtime.ts")],
      }),
    );
  };

  /** Runs an app that shows `tag` of what `imports` brings, with these packages installed at these places. */
  const app = (packages: Record<string, Package>, imports: string, tag: string, paths = {}) => {
    rmSync(join(root, "node_modules"), { recursive: true, force: true });
    for (const [at, one] of Object.entries(packages)) install(at, one);
    write("package.json", JSON.stringify({ name: "app", version: "1.0.0" }));
    write(
      "app.tsx",
      `import { Component, renderPage } from "@ramonda/core";
${imports}
class Page extends Component { render() { return <main><${tag} /></main>; } }
export const answer = renderPage(<Page />);
`,
    );
    const { findings, notes } = analyzeProject(project("tsconfig.json", ["app.tsx"], paths));
    const found = findings["installed-component-reads-the-browser"];
    return {
      reads: found.map((one) => `${one.through.join(" → ")}: ${one.read}`),
      own: findings["browser-read-in-the-first-render"].map((one) => `${one.component}: ${one.read}`),
      notes,
    };
  };

  /**
   * A graph names what it builds in another package and does not repeat what that reads, so an app hears of
   * the version INSTALLED. It is looked for from the package that uses it: the app may not have it itself.
   */
  describe("one that builds another's component", () => {
    const meter = "@acme/inner/src/Meter.tsx#Meter";
    const outer = {
      name: "@acme/outer",
      exports: "Dash",
      dependencies: { "@acme/inner": "1", "@acme/old": "1" },
      nodes: [node("@acme/outer/src/Dash.tsx#Dash", { builds: [meter] })],
    };
    const withInner = (nodes?: object[]) =>
      app(
        {
          "node_modules/@acme/outer": outer,
          ...(nodes && {
            "node_modules/@acme/outer/node_modules/@acme/inner": { name: "@acme/inner", exports: "Meter", nodes },
          }),
        },
        `import { Dash } from "@acme/outer";`,
        "Dash",
      );

    test("is reported through both", () => {
      expect(withInner([node(meter, reading("localStorage"))]).reads).toEqual(["Dash → Meter: localStorage"]);
    });

    test("also where the other has moved the file since", () => {
      const moved = node("@acme/inner/src/meters/Meter.tsx#Meter", reading("localStorage"));
      expect(withInner([moved]).reads).toEqual(["Dash → Meter: localStorage"]);
    });

    test("is not known where the other's graph is of an older run, or is not there", () => {
      for (const inner of [[node(meter)], undefined]) {
        const { reads, notes } = withInner(inner);
        expect(reads).toEqual([]);
        expect(notes.filter((note) => note.includes("of @acme/inner is not known"))).toHaveLength(1);
      }
    });

    test("and two versions of the other are two components", () => {
      const old = node("@acme/old/src/Legacy.tsx#Legacy", { builds: [meter] });
      const both = node("@acme/outer/src/Dash.tsx#Dash", { builds: [meter, "@acme/old/src/Legacy.tsx#Legacy"] });
      const at = "node_modules/@acme/outer";
      const { reads } = app(
        {
          [at]: { ...outer, nodes: [both] },
          [`${at}/node_modules/@acme/inner`]: { name: "@acme/inner", exports: "Meter", nodes: [node(meter, {})] },
          "node_modules/@acme/old": {
            name: "@acme/old",
            exports: "Legacy",
            dependencies: { "@acme/inner": "1" },
            nodes: [old],
          },
          "node_modules/@acme/old/node_modules/@acme/inner": {
            name: "@acme/inner",
            exports: "Meter",
            nodes: [node(meter, reading("localStorage"))],
          },
        },
        `import { Dash } from "@acme/outer";`,
        "Dash",
      );
      expect(reads).toEqual(["Dash → Legacy → Meter: localStorage"]);
    });
  });

  /** `"inner-v1": "npm:@acme/inner@1"`, with another version higher up that is not the one used. */
  test("a dependency under another name is found by that name", () => {
    const meter = "@acme/inner/src/Meter.tsx#Meter";
    const inner = (nodes: object[]) => ({ name: "@acme/inner", exports: "Meter", nodes });
    const { reads, notes } = app(
      {
        "node_modules/@acme/outer": {
          name: "@acme/outer",
          exports: "Dash",
          dependencies: { "inner-v1": "npm:@acme/inner@1" },
          nodes: [node("@acme/outer/src/Dash.tsx#Dash", { builds: [meter] })],
        },
        "node_modules/@acme/outer/node_modules/inner-v1": inner([node(meter, {})]),
        "node_modules/@acme/inner": inner([node(meter, reading("localStorage"))]),
      },
      `import { Dash } from "@acme/outer";`,
      "Dash",
    );
    expect(reads).toEqual([]);
    expect(notes).toEqual([]);
  });

  test("nothing is said of two versions a package has under two names", () => {
    const meter = "@acme/inner/src/Meter.tsx#Meter";
    const inner = (nodes: object[]) => ({ name: "@acme/inner", exports: "Meter", nodes });
    const { reads, notes } = app(
      {
        "node_modules/@acme/outer": {
          name: "@acme/outer",
          exports: "Dash",
          dependencies: { "@acme/inner": "2", "inner-v1": "npm:@acme/inner@1" },
          nodes: [node("@acme/outer/src/Dash.tsx#Dash", { builds: [meter] })],
        },
        "node_modules/@acme/inner": inner([node(meter, {})]),
        "node_modules/inner-v1": inner([node(meter, reading("localStorage"))]),
      },
      `import { Dash } from "@acme/outer";`,
      "Dash",
    );
    expect(reads).toEqual([]);
    expect(notes.join()).toContain("of @acme/inner is not known");
  });

  /** What a component does with a prop is in its source alone, and an older graph has nothing on children. */
  test("a package installed as source is read where its graph does not say", () => {
    const entry = `import { Component } from "@ramonda/core";
export class Card extends Component { render() { return <section>{this.props.children}</section>; } }
export class Label extends Component<{ text: unknown }> { render() { return <p>{this.props.text}</p>; } }
`;
    const nodes = ["Card", "Label"].map((name) => node(`@acme/cards/index.tsx#${name}`));
    const { own } = app(
      { "node_modules/@acme/cards": { name: "@acme/cards", entry, types: "index.tsx", nodes } },
      `import { Card, Label } from "@acme/cards";
class Size extends Component { render() { return <p>{window.innerWidth}</p>; } }
class Boxed extends Component { render() { return <Card><Size /><Label text={window.innerHeight} /></Card>; } }`,
      "Boxed",
    );
    expect(own.sort()).toEqual(["Boxed: window.innerHeight", "Size: window.innerWidth"]);
  });

  /** Bundled in from `node_modules`, where nothing but the package's own build ever sees it. */
  test("what a package bundles of an installed one is read, or said not to be known", () => {
    rmSync(join(root, "node_modules"), { recursive: true, force: true });
    const entry = `import { Component } from "@ramonda/core";
export class Meter extends Component { render() { return <p>{window.innerWidth}</p>; } }
`;
    const meters = { name: "@acme/meters", entry, types: "index.tsx", nodes: [], graphless: true };
    install("node_modules/@acme/meters", meters);
    install("node_modules/@acme/older", {
      name: "@acme/older",
      exports: "Old",
      nodes: [node("@acme/older/a.tsx#Old")],
    });
    write("lib/package.json", JSON.stringify({ name: "@acme/lib", version: "1.0.0" }));
    write(
      "lib/index.tsx",
      `import { Component } from "@ramonda/core";
import { Meter } from "@acme/meters";
import { Old } from "@acme/older";
export class Dash extends Component { render() { return <Meter />; } }
export class Other extends Component { render() { return <Old />; } }
import { Typed } from "@acme/typed";
export class Third extends Component { render() { return <main><Typed /></main>; } }
import { Twice } from "@acme/twice";
export class Both extends Component { render() { return <main><Twice /><Twice /></main>; } }
`,
    );
    install("node_modules/@acme/typed", { name: "@acme/typed", exports: "Typed", nodes: [], graphless: true });
    install("node_modules/@acme/twice", {
      name: "@acme/twice",
      exports: "Twice",
      nodes: [node("@acme/twice/a.tsx#Twice", reading("localStorage"))],
    });
    const at = project("lib/tsconfig.json", ["index.tsx"], {});
    const result = analyzeProject(at);
    const facts = Object.fromEntries(result.graph.nodes.map((one) => [one.name, one.firstRender]));
    expect(facts.Dash).toMatchObject({ reads: [{ read: "window.innerWidth" }] });
    // What it inherits or calls in its own package is not walked, so this may not be all.
    expect(facts.Dash).toMatchObject({ unjudged: ["@acme/meters"] });
    expect(facts.Other).toEqual({ unjudged: ["@acme/older"] });
    expect(facts.Third).toEqual({ unjudged: ["@acme/typed"] });
    expect(facts.Both).toEqual(reading("localStorage"));
    const said = renderCertificate(certify(result, join(root, "lib"), { name: "@acme/lib", version: "1.0.0" }));
    expect(said).toContain("Not known for what it builds of @acme/meters, @acme/older, @acme/typed");
  });

  /** Nobody can change a line there, or write a reason beside it. */
  test("nothing is reported inside node_modules", () => {
    const entry = `import { Component } from "@ramonda/core";
import { Chart } from "@acme/charts";
export class Card extends Component { render() { return <Chart />; } }
`;
    const { reads } = app(
      {
        "node_modules/@acme/cards": { name: "@acme/cards", entry, types: "index.tsx", nodes: [], graphless: true },
        "node_modules/@acme/charts": { name: "@acme/charts", exports: "Chart", nodes: [chart] },
      },
      `import { Card } from "@acme/cards";`,
      "Card",
    );
    expect(reads).toEqual([]);
  });

  /** With no graph to ask, its source is still there to read, and the app's own markup is inside it. */
  test("a wrapper installed as source, with no graph, is read from its source", () => {
    const entry = `import { Component } from "@ramonda/core";
export class Card extends Component { render() { return <section>{this.props.children}</section>; } }
`;
    const cards = { name: "@acme/cards", entry, types: "index.tsx", nodes: [], graphless: true };
    const { own } = app(
      { "node_modules/@acme/cards": cards },
      `import { Card } from "@acme/cards";
class Size extends Component { render() { return <p>{window.innerWidth}</p>; } }
class Boxed extends Component { render() { return <Card><Size /></Card>; } }`,
      "Boxed",
    );
    expect(own).toEqual(["Size: window.innerWidth"]);
  });

  /** A private package of the same repository is bundled in, and no app has it installed to ask. */
  test("what a package bundles of another's source is its own", () => {
    write(
      "ui/package.json",
      JSON.stringify({ name: "@acme/ui", version: "1.0.0", dependencies: { "@acme/kept": "1" } }),
    );
    for (const name of ["internal", "kept"]) {
      write(`${name}/package.json`, JSON.stringify({ name: `@acme/${name}`, version: "1.0.0" }));
      write(
        `${name}/index.tsx`,
        `import { Component } from "@ramonda/core";
class Inside extends Component { render() { return <p>{window.innerWidth}</p>; } }
export class Meter extends Component { render() { return <Inside />; } }
`,
      );
    }
    write(
      "ui/index.tsx",
      `import { Component } from "@ramonda/core";
import { Meter } from "@acme/internal";
import { Meter as Kept } from "@acme/kept";
export class Dash extends Component { render() { return <Meter />; } }
export class Other extends Component { render() { return <Kept />; } }
`,
    );
    const { graph } = analyzeProject(
      project("ui/tsconfig.json", ["index.tsx"], {
        "@acme/internal": [join(root, "internal/index.tsx")],
        "@acme/kept": [join(root, "kept/index.tsx")],
      }),
    );
    const facts = Object.fromEntries(graph.nodes.map((one) => [one.name, one.firstRender]));
    expect(facts).toEqual({
      Dash: { reads: [{ read: "window.innerWidth", absent: true, at: "@acme/internal/index.tsx:2:56" }] },
      Other: { builds: ["@acme/kept/index.tsx#Meter"] },
    });
  });

  test("a default export is known by the name of its class", () => {
    const entry = `import { Component } from "@ramonda/core";\nexport default class Chart extends Component {}\n`;
    const charts = { name: "@acme/charts", entry, nodes: [chart] };
    const { reads } = app({ "node_modules/@acme/charts": charts }, `import Graph from "@acme/charts";`, "Graph");
    expect(reads).toEqual(["Chart: window.innerWidth"]);
  });

  /** A bundler of declarations renames a class whose name something else in the file has. */
  test("a class the declaration file calls Chart$1 is the graph's Chart", () => {
    const entry = `import { Component } from "@ramonda/core";
declare class Chart$1 extends Component {}
export { Chart$1 as Chart };
`;
    const charts = { name: "@acme/charts", entry, nodes: [chart] };
    const { reads } = app({ "node_modules/@acme/charts": charts }, `import { Chart } from "@acme/charts";`, "Chart");
    expect(reads).toEqual(["Chart: window.innerWidth"]);
  });

  test("but not where the file has a Chart of its own beside it", () => {
    const entry = `import { Component } from "@ramonda/core";
export declare class Chart extends Component {}
declare class Chart$1 extends Component {}
export { Chart$1 as Graph };
`;
    const charts = { name: "@acme/charts", entry, nodes: [chart] };
    const { reads } = app({ "node_modules/@acme/charts": charts }, `import { Graph } from "@acme/charts";`, "Graph");
    expect(reads).toEqual([]);
  });

  /** `export const Chart = clientOnly(ChartImpl)` may stand beside a class of that name, and wait for the browser. */
  test("a constant is not taken for the class of its name", () => {
    const entry = `import { ComponentClassKind } from "@ramonda/core";\nexport declare const Chart: ComponentClassKind;\n`;
    const charts = { name: "@acme/charts", entry, nodes: [chart] };
    const { reads } = app({ "node_modules/@acme/charts": charts }, `import { Chart } from "@acme/charts";`, "Chart");
    expect(reads).toEqual([]);
  });

  describe("a class that extends an installed one", () => {
    const shown = (body: string, more = "") =>
      app(
        { "node_modules/@acme/charts": { name: "@acme/charts", exports: "Chart", nodes: [chart] } },
        `import { Chart } from "@acme/charts";
class Sales extends Chart {${body}}${more}`,
        "Sales",
      );

    test("and writes nothing of its own reads what that one reads", () => {
      expect(shown("")).toMatchObject({ reads: ["Chart: window.innerWidth"], notes: [] });
    });

    test("and may have replaced the part that reads is not reported", () => {
      expect(shown(" width = 800; ").reads).toEqual([]);
      expect(shown(" measure() { return 800; } ").reads).toEqual([]);
      expect(shown(" render() { return <p />; } ").reads).toEqual([]);
    });

    test("shows its children where that one does", () => {
      const card = node("@acme/cards/src/Card.tsx#Card", { showsChildren: true });
      const { own } = app(
        { "node_modules/@acme/cards": { name: "@acme/cards", exports: "Card", nodes: [card] } },
        `import { Card } from "@acme/cards";
class Box extends Card {}
class Size extends Component { render() { return <p>{window.innerWidth}</p>; } }
class Boxed extends Component { render() { return <Box><Size /></Box>; } }`,
        "Boxed",
      );
      expect(own).toEqual(["Size: window.innerWidth"]);
    });
  });

  test("a package whose types are its source is known by its graph all the same", () => {
    const entry = `import { Component } from "@ramonda/core";
export class Chart extends Component { width = window.innerWidth; render() { return <p>{this.width}</p>; } }
`;
    const charts = { name: "@acme/charts", entry, types: "index.tsx", nodes: [chart] };
    const { reads } = app({ "node_modules/@acme/charts": charts }, `import { Chart } from "@acme/charts";`, "Chart");
    expect(reads).toEqual(["Chart: window.innerWidth"]);
  });

  test("a package with no name goes by its folder's, as its graph does", () => {
    const ui = {
      name: "ui",
      exports: "Chart",
      unnamed: true,
      nodes: [node("ui/src/Chart.tsx#Chart", chart.firstRender)],
    };
    const { reads, notes } = app({ ui }, `import { Chart } from "ui";`, "Chart", { ui: ["./ui/index.d.ts"] });
    expect(notes).toEqual([]);
    expect(reads).toEqual(["Chart: window.innerWidth"]);
  });

  /** A mark says that a file exports the class, and not that the package does. */
  test("two of one name are told apart by nothing, so neither is reported and a note says so", () => {
    const plain = node("@acme/charts/src/plain/Chart.tsx#Chart", {}, false);
    const charts = { name: "@acme/charts", exports: "Chart", nodes: [chart, plain] };
    const { reads, notes } = app(
      { "node_modules/@acme/charts": charts },
      `import { Chart } from "@acme/charts";`,
      "Chart",
    );
    expect(reads).toEqual([]);
    expect(notes.join()).toContain("of @acme/charts is not known");
  });

  test("a component its package's graph does not have is a note", () => {
    const charts = { name: "@acme/charts", exports: "Chart", nodes: [] };
    const { reads, notes } = app(
      { "node_modules/@acme/charts": charts },
      `import { Chart } from "@acme/charts";`,
      "Chart",
    );
    expect(reads).toEqual([]);
    expect(notes.join()).toContain("of @acme/charts is not known");
  });

  test("a component built of what nobody knows is a note as well", () => {
    const charts = {
      name: "@acme/charts",
      exports: "Chart",
      nodes: [node("@acme/charts/src/Chart.tsx#Chart", { unjudged: ["@acme/internal"] })],
    };
    const { notes } = app({ "node_modules/@acme/charts": charts }, `import { Chart } from "@acme/charts";`, "Chart");
    expect(notes.join()).toContain("of @acme/internal is not known");
  });
});
