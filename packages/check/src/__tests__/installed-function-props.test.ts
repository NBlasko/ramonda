import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";
import { project } from "./projectInAFolder";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const run = (name: string) => analyzeProject(join(fixtures, name, "tsconfig.json"));

/** `<Grid row={this.row} />`, with `Grid` of an installed package: its graph says that it calls `row`. */
describe("what a package's component calls of what it is handed, written in its graph", () => {
  const vendor = run("vendor-grid");
  const nodes = Object.fromEntries(vendor.graph.nodes.map((node) => [node.name, node]));

  test("the props it calls while it renders, on any branch", () => {
    expect(Object.fromEntries(vendor.graph.nodes.map((node) => [node.name, node.calls]))).toEqual({
      Between: ["cell"],
      Framed: ["cell", "foot", "head"],
      Grid: ["row"],
      Perhaps: ["each", "later", "measure", "safe"],
      Press: undefined,
      Eager: undefined,
      Sized: ["size"],
      Loader: undefined,
      Listed: ["cells"],
      Footed: ["footer"],
    });
  });

  test("the ones its first render surely calls, and whether it shows what they answer", () => {
    expect(nodes.Grid?.firstRender).toEqual({ calls: ["row"], showsAnswerOf: ["row"], placesAnswerOf: ["row"] });
    expect(nodes.Between?.firstRender).toMatchObject({ calls: ["cell"], showsAnswerOf: ["cell"] });
    expect(nodes.Framed?.firstRender).toMatchObject({
      calls: ["cell", "foot", "head"],
      showsAnswerOf: ["cell", "foot", "head"],
    });
    expect(nodes.Perhaps?.firstRender).toEqual({ calls: ["measure"] });
    expect(nodes.Press?.firstRender).toEqual({});
    expect(nodes.Eager?.firstRender).toEqual({
      calls: ["measure"],
      showsAnswerOf: ["measure"],
      placesAnswerOf: ["measure"],
    });
    expect(nodes.Listed?.firstRender).toMatchObject({ placesAnswerOf: ["cells"] });
    expect(nodes.Loader?.firstRender).toEqual({ calls: ["load"] });
    expect(nodes.Footed?.firstRender).toEqual({ calls: ["footer"], showsAnswerOf: ["footer"] });
  });

  test("and the graph it published is the one this run writes", () => {
    const published = JSON.parse(readFileSync(join(fixtures, "vendor-grid/published/ramonda-graph.json"), "utf8"));
    expect(published).toEqual(JSON.parse(JSON.stringify(vendor.graph)));
  });
});

/** `class MyGrid extends Grid {}` in a library, with `Grid` of another: its own graph has to say it. */
test("a component by another name says what the one under it calls", () => {
  const { graph } = project({
    "tsconfig.json": JSON.stringify({
      extends: join(fixtures, "tsconfig.base.json"),
      compilerOptions: {
        paths: {
          "@acme/grid": [join(fixtures, "vendor-grid/published/index.d.ts")],
          "@ramonda/core": [join(fixtures, "framework.ts")],
        },
      },
      files: ["index.tsx", join(fixtures, "framework.ts"), join(fixtures, "jsx-runtime.ts")],
    }),
    "index.tsx": `import { Grid } from "@acme/grid";\nexport class MyGrid extends Grid {}\n`,
  });
  const own = graph.nodes.find((node) => node.name === "MyGrid");
  expect(own?.calls).toEqual(["row"]);
  expect(own?.firstRender).toMatchObject({ calls: ["row"], showsAnswerOf: ["row"], placesAnswerOf: ["row"] });
});

describe("an app that hands it functions", () => {
  const { findings, notes } = run("installed-function-props");
  const marked = (mark: string) =>
    ["app.tsx", "receivers.tsx", "round.tsx", "slots.tsx"].flatMap((name) => {
      const source = readFileSync(join(fixtures, "installed-function-props", name), "utf8").split("\n");
      // The three stand in the text above as well.
      return source.flatMap((line, at) => (at > 9 && line.includes(mark) ? [`${name}:${at + 1}`] : []));
    });
  const lines = (found: readonly { file: string; line: number }[]) => {
    const places = found.map(({ file, line }) => ({ name: file.slice(file.lastIndexOf("/") + 1), line }));
    return places
      .sort((a, b) => a.name.localeCompare(b.name) || a.line - b.line)
      .map(({ name, line }) => `${name}:${line}`);
  };

  test("is told of a clock and of a write in one", () => {
    expect(lines(findings["clock-read-while-rendering"])).toEqual(marked("CLOCK"));
    expect(lines(findings["state-written-while-rendering"])).toEqual(marked("WRITE"));
  });

  test("and of a read of the browser, where a server surely calls it", () => {
    expect(lines(findings["browser-read-in-the-first-render"])).toEqual(marked("BROWSER"));
  });

  test("by the way to it", () => {
    const said = [...findings["clock-read-while-rendering"], ...findings["browser-read-in-the-first-render"]].map(
      (issue) => `${issue.component}: ${issue.through.join(" → ")}`,
    );
    expect(said).toContain("Page: Grid.render → clock");
    expect(said).toContain("Page: Grid.render → width");
    expect(said).toContain("Page: Table.render → scrolled → offset");
    expect(said).toContain("Wide: render");
  });

  test("and nothing is noted", () => {
    expect(notes).toEqual([]);
  });
});
