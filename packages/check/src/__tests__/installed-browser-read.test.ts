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

/**
 * A package built on another package. Its graph names what it builds there and does not repeat what that
 * reads, so an app hears of the version of it that is INSTALLED. That one is found the way a module is: from
 * the package that uses it, as the app may not have it among its own.
 */
describe("a package that builds another package's component", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ramonda-installed-")));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const write = (path: string, text: string): string => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  const install = (at: string, name: string, dts: string, nodes: object[]): void => {
    const hash = createHash("sha256").update(dts).digest("hex");
    const graph = {
      schema: 1,
      scope: "library",
      package: { name, version: "1.0.0" },
      hash: "",
      describes: { file: "index.d.ts", hash: `sha256:${hash}` },
      nodes,
      edges: [],
    };
    const about = { name, version: "1.0.0", types: "index.d.ts", ramonda: { graph: "graph.json" } };
    write(`${at}/package.json`, JSON.stringify(about));
    write(`${at}/index.d.ts`, dts);
    write(`${at}/graph.json`, JSON.stringify(graph));
  };
  const declared = (name: string) =>
    `import { Component } from "@ramonda/core";\nexport declare class ${name} extends Component {}\n`;
  const node = (id: string, name: string, firstRender?: object) => ({
    id,
    kind: "component",
    name,
    at: `${id.split("#")[0]}:1:1`,
    exported: true,
    ...(firstRender === undefined ? {} : { firstRender }),
  });

  const app = (inner: object[] | undefined) => {
    rmSync(join(root, "node_modules"), { recursive: true, force: true });
    const builds = ["@acme/inner/src/Meter.tsx#Meter"];
    install("node_modules/@acme/outer", "@acme/outer", declared("Dash"), [
      node("@acme/outer/src/Dash.tsx#Dash", "Dash", { builds }),
    ]);
    if (inner !== undefined) {
      install("node_modules/@acme/outer/node_modules/@acme/inner", "@acme/inner", declared("Meter"), inner);
    }
    write("package.json", JSON.stringify({ name: "app", version: "1.0.0" }));
    write(
      "app.tsx",
      `import { Component, renderPage } from "@ramonda/core";
import { Dash } from "@acme/outer";
class Page extends Component { render() { return <main><Dash /></main>; } }
export const answer = renderPage(<Page />);
`,
    );
    const base = JSON.parse(readFileSync(join(fixtures, "tsconfig.base.json"), "utf8")) as { compilerOptions: object };
    const tsconfig = write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: { ...base.compilerOptions, paths: { "@ramonda/core": [join(fixtures, "framework.ts")] } },
        files: ["app.tsx", join(fixtures, "framework.ts"), join(fixtures, "jsx-runtime.ts")],
      }),
    );
    return analyzeProject(tsconfig);
  };
  const meter = "@acme/inner/src/Meter.tsx#Meter";

  test("is reported through both", () => {
    const reads = [{ read: "localStorage", absent: true, at: "@acme/inner/src/Meter.tsx:4:9" }];
    const { findings } = app([node(meter, "Meter", { reads })]);
    expect(
      findings["installed-component-reads-the-browser"].map((one) => [one.component, one.through, one.readAt]),
    ).toEqual([["Dash", ["Dash", "Meter"], "@acme/inner/src/Meter.tsx:4:9"]]);
  });

  test("is not known where the other's graph is of an older run, or is not there", () => {
    for (const inner of [[node(meter, "Meter")], undefined]) {
      const { findings, notes } = app(inner);
      expect(findings["installed-component-reads-the-browser"]).toEqual([]);
      expect(notes.filter((note) => note.includes("of @acme/inner is not known"))).toHaveLength(1);
    }
  });
});
