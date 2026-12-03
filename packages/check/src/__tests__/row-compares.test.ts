import { describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";
import { rowComparesASharedValue } from "../rules";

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
      "InASwitch.row: this.selected == row.id",
      "Inline.(inline) (inline): this.selected == row.id",
      "TwoListsOneRow.row: this.selected == row.id",
      "ArrowRow.row: this.selected == row.id",
      "FromABase.row: this.selected == row.id",
      "APlainHookField.row: this.live.current == row.id",
      "ThroughAnAppBase.row: this.props.current == row.id",
      "ListBase.row: this.selected == row.id",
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
});
