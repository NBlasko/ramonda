import { describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const { findings } = analyzeProject(join(here, "fixtures", "function-props", "tsconfig.json"));
const said = (found: readonly { component: string; through: readonly string[] }[]) =>
  found.map((issue) => `${issue.component}: ${issue.through.join(" → ")}`).sort();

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
});
