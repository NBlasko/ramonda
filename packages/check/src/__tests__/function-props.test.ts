import { describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";
import { functionsReadSoFar } from "../rules/function-props";
import { project } from "./projectInAFolder";

const here = dirname(fileURLToPath(import.meta.url));
const { findings } = analyzeProject(join(here, "fixtures", "function-props", "tsconfig.json"));
const said = (found: readonly { component: string; file: string; through: readonly string[] }[], file = "app.tsx") =>
  found
    .filter((issue) => issue.file.endsWith(file))
    .map((issue) => `${issue.component}: ${issue.through.join(" → ")}`)
    .sort();

/**
 * `<Table row={this.row} />`, where `Table` calls `this.props.row(1)` in its own render: `row` runs while a component
 * renders, as it does when its own class calls it. Measured in the runtime: a write there is RMD001, and a random
 * read RMD021.
 */
describe("a function handed as a prop, which the component given it calls while it renders", () => {
  test("a clock or a random read in it", () => {
    expect(said(findings["clock-read-while-rendering"])).toEqual([
      "Both: render → row",
      "Chosen: Table.render → broad",
      "Direct: Table.render → row",
      "Failing: ErrorBoundary.render → failed",
      "HandedOn: Framed.render → Table.render → row → cell",
      "Inherited: SubTable.render → body → row",
      "Inherited: SubTable.render → head",
      "Inherited: SubTable.sum → total",
      "Listed: Rows.render → row",
      "Module: Table.render → stamped",
      "TwoAway: Table.render → row → row",
    ]);
  });

  test("a write of the state of the component it belongs to", () => {
    expect(said(findings["state-written-while-rendering"])).toEqual([
      "Direct: Table.render → row",
      "Written: Table.render → row",
    ]);
  });

  test("a ref built in it", () => {
    expect(said(findings["ref-built-where-it-cannot-be-kept"])).toEqual(["Listed: Rows.render → foot"]);
  });

  test("however it is called, and however it is handed over", () => {
    expect(said(findings["clock-read-while-rendering"], "shapes.tsx")).toEqual([
      "AsATyped: Table.render → row",
      "Built: Table.render → rowOf",
      "ByAHelper: Table.render → row",
      "ByGetter: Table.render → row",
      "CalledEachWay: FromLength.render → cell",
      "CalledEachWay: FromMap.render → cell",
      "CalledEachWay: FromThis.render → cell",
      "CalledEachWay: FromThisDeep.render → cell",
      "CalledEachWay: OrPlain.render → cell",
      "CalledEachWay: OrPlainOn.render → Table.render → cell",
      "CalledEachWay: Table.render → row → Table.render → cell",
      "Elsewhere: render → now",
      "Elsewhere: render → row",
      "Elsewhere: render → stamp",
      "OnTheSpot: render → now",
      "OnTheSpot: render → stamp",
      "OwnCell: Table.render → row → cell",
      "OwnLeaf: Table.render → row → cell → leaf",
      "OwnSize: Table.render → row → size",
      "ShowsIt: Table.render → row",
      "Static: Table.render → row",
      "StaticArrow: Table.render → row",
      "Taken: Table.render → row",
      "WithACell: Table.render → row",
    ]);
  });

  test("correct code is left alone", () => {
    expect(said(findings["state-written-while-rendering"], "shapes.tsx")).toEqual([]);
  });

  /**
   * Three functions handed down thirty components, and twelve that all hand one to each other. Asked again on every
   * way to it, the first took three times as long for each component more: 6 s for twelve of them.
   */
  test("each function is read once, however many ways lead to it", () => {
    const component = (name: string, markup: string) => `
      export class ${name} extends Component<{ a?: () => unknown; b?: () => unknown; c?: () => unknown }> {
        x() { return this.props.a?.(); }
        y() { return this.props.b?.(); }
        z() { return Date.now(); }
        render() { return <div>${markup}</div>; }
      }`;
    const down = Array.from({ length: 30 }, (_, at) =>
      component(`L${at}`, at === 29 ? "{this.props.a?.()}" : `<L${at + 1} a={this.x} b={this.y} c={this.z} />`),
    );
    const names = Array.from({ length: 12 }, (_, at) => `M${at}`);
    const round = names.map((name) => component(name, names.map((one) => `<${one} a={this.x} />`).join("")));
    const before = functionsReadSoFar();
    const { findings: found } = project({
      "app.tsx": `import { Component } from "@ramonda/core";\n${[...down, ...round].join("\n")}`,
    });
    // A render each, and `x` of each of the thirty but the last.
    expect(functionsReadSoFar() - before).toBe(42 + 29);
    expect(found["clock-read-while-rendering"]).toEqual([]);
  });
});
