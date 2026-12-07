import { describe, expect, test } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";
import { rowComparesASharedValue } from "../rules";
import { CORE_COMPONENTS } from "../rules/core-classes";

const here = dirname(fileURLToPath(import.meta.url));
const run = () => analyzeProject(join(here, "fixtures", "row-compares", "tsconfig.json"));

/**
 * A row comparing its key with one value of the component — every row reads the value, so every row
 * runs again when it moves. `Active` runs the two whose answer changed.
 *
 * Half of the fixture is the SILENCES: a comparison the row takes no part in, one with nothing shared,
 * a value no read of is recorded, an order or a set (which `Active` does not answer), a handler.
 */
describe("a row compares a shared value", () => {
  test("reports every shape, each with the two sides as written", () => {
    const found = run().findings["row-compares-a-shared-value"];
    expect(
      found.map(
        (issue) =>
          `${issue.component}.${issue.through}${issue.kind === "inline" ? " (inline)" : ""}: ${issue.value} ${issue.negated ? "!=" : "=="} ${issue.key}`,
      ),
    ).toEqual([
      "Selected.row: this.selected == row.id",
      "EveryEquality.row: this.editing == row.id",
      "EveryEquality.row: this.editing != row.id",
      "ThroughAField.row: this.picked?.id == row.id",
      "ThroughAField.row: this.focused.id == row.id",
      "AProp.row: this.props.current == row.id",
      "ComputeAndGetter.row: this.pickedId == row.id",
      "ComputeAndGetter.row: this.firstId == row.id",
      "AHook.row: this.route.path == row.label",
      "ThroughALocal.row: this.selected == key",
      "ThroughAMethod.isSelected: this.selected == id",
      "ThroughAMemo.onOff: this.selected == id",
      "ThroughAMemoOnward.isOn: this.selected == id",
      "ThroughAMemoAndStraight.isOn: this.selected == id",
      "InASwitch.row: this.selected == row.id",
      "Inline.(inline) (inline): this.selected == row.id",
      "TwoListsOneRow.row: this.selected == row.id",
      "ArrowRow.row: this.selected == row.id",
      "FromABase.row: this.selected == row.id",
      "APlainHookField.row: this.live.current == row.id",
      "ThroughAnAppBase.row: this.props.current == row.id",
      "ListBase.row: this.selected == row.id",
      "ThroughErrorBoundary.row: this.selected == row.id",
      "AStateFromACall.row: this.picked.id == row.id",
      "LocalDestructure.row: this.selected == row.id",
      "LocalAlias.row: this.selected == row.id",
      "InArrayCallback.row: this.selected == tag",
      "Bound.row: this.selected == row.id",
      "Bracket.row: this.selected == row.id",
      "ThisParam.row: this.selected == row.id",
      "Overloaded.isSel: this.selected == id",
      "SuperCall.isPicked: this.picked == id",
      "LocalFromProps.row: this.props.current == row.id",
    ]);
  });

  test("says what to write, and for an inline row, to make it a method", () => {
    const found = run().findings["row-compares-a-shared-value"];
    const negated = found.find((issue) => issue.component === "EveryEquality" && issue.negated);
    const inline = found.find((issue) => issue.kind === "inline");
    expect(negated && rowComparesASharedValue.report.lines(negated).join("\n")).toContain(
      "`private <name> = this.use(Active, () => ({ value: this.editing }))` and `!this.<name>.is(row.id)`",
    );
    expect(inline && rowComparesASharedValue.report.lines(inline).join("\n")).toContain("make the row a method");
  });

  /**
   * In a `@memoized` helper, `is` gains nothing: measured on 100 rows, a move runs all 100 with the
   * comparison in the memo and all 100 with `is` in it, and 2 with `is` asked in the row — or in a
   * helper that is not memoized — and the answer handed to the memo (bug list #7).
   */
  test("through a @memoized helper, says to ask in the row and hand the answer on", () => {
    const found = run().findings["row-compares-a-shared-value"];
    const memo = found.find((issue) => issue.component === "ThroughAMemo");
    const plain = found.find((issue) => issue.component === "ThroughAMethod");
    expect(memo?.memoized).toBe("onOff");
    expect(found.find((issue) => issue.component === "ThroughAMemoOnward")?.memoized).toBe("classFor");
    // Reached straight from the row as well, and written first: the memo's road is still said.
    expect(found.find((issue) => issue.component === "ThroughAMemoAndStraight")?.memoized).toBe("classFor");
    expect(plain?.memoized).toBeUndefined();
    const said = memo && rowComparesASharedValue.report.lines(memo).join("\n");
    expect(said).toContain("`onOff` is `@memoized`");
    expect(said).toContain("Ask `this.<name>.is(id)` in the row");
    expect(plain && rowComparesASharedValue.report.lines(plain).join("\n")).not.toContain("@memoized");
  });
});

/**
 * The list the rule tells a component by. Read from core's source, because a component core adds and the
 * list leaves out would make the rule silent on every app class extending it.
 */
test("the components the rule knows are the ones core exports", () => {
  const base = join(here, "..", "..", "..", "core", "src", "base");
  const exported = new Set(["Component"]);
  for (const name of readdirSync(base)) {
    if (!/\.tsx?$/.test(name)) continue;
    for (const match of readFileSync(join(base, name), "utf8").matchAll(
      /export class (\w+)(?:<[^>]*>)? extends Component\b/g,
    )) {
      exported.add(match[1] as string);
    }
  }
  expect([...CORE_COMPONENTS].sort()).toEqual([...exported].sort());
});
