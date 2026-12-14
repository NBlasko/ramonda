import { describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const run = () => analyzeProject(join(here, "fixtures", "row-keys", "tsconfig.json"));

describe("a row built from data with no key", () => {
  test("is reported from both ways of building rows, and a keyed one is not", () => {
    const found = run().findings["row-without-a-key"];
    expect(found.map((issue) => `${issue.tag}/${issue.via}`)).toEqual([
      "li/map",
      "li/list",
      "tr/map",
      "li/map",
      "li/map",
      "Panel/list",
      "li/list",
      "li/list",
      "li/list",
      "li/list",
      "li/list",
      "li/list",
    ]);
  });

  /**
   * `list(rows, this.renderRow)` is the shape the framework's own examples write — an arrow in the markup is a new
   * function every render — and a row there with no key throws in every build. The walk stopped at a `const`, so
   * a method's row and a field's were never asked.
   */
  test("a row built by a method or a field handed over as `this.name` is asked too", () => {
    const found = run().findings["row-without-a-key"];
    expect(found.slice(-6).map((issue) => issue.line)).toEqual([135, 142, 151, 161, 170, 178]);
  });

  /** `this.#renderRow` — a private method, handed over as a public one is. It throws in every build all the same. */
  test("a row built by a private method handed over as `this.#name` is asked too", () => {
    const found = run().findings["row-without-a-key"];
    expect(found.map((issue) => issue.line)).toContain(178);
  });

  /**
   * Every `return` of a row callback hands back a row — from inside an `if` or a `case` as well as at the end — and a
   * function declared by name is handed over as a method is. The walk stopped at the first statement above the
   * `return`, so a row returned from a branch was never asked, and it throws in every build.
   */
  test("a row returned from an `if` or a `case`, or by a declared function, is asked too", () => {
    const found = run().findings["row-without-a-key"];
    const lines = found.map((issue) => issue.line);
    expect(lines).toEqual(expect.arrayContaining([135, 161, 170]));
    // The keyed `return` after each branch is not.
    expect(lines.filter((line) => line > 161 && line < 175)).toEqual([170]);
  });

  /**
   * The precision the rule turns on: in `rows.map((row) => <tr><td /></tr>)` the `<tr>` is the row
   * and the `<td>` is not. Asking the `<td>` for a key would be asking for one on every element
   * inside every row, which is advice nobody can follow.
   */
  test("only the element the callback returns is a row", () => {
    const found = run().findings["row-without-a-key"];
    expect(found.some((issue) => issue.tag === "td")).toBe(false);
  });

  /** `(row) => wide ? <li /> : <li />` is two rows, not none. */
  test("both branches of a conditional are rows", () => {
    const found = run().findings["row-without-a-key"];
    expect(found.filter((issue) => issue.tag === "li" && issue.via === "map")).toHaveLength(3);
  });

  /**
   * A COMPONENT row is asked for a key too, unlike every other rule in this family, which ignores
   * components because it is asking about markup. Here the component is what holds the state that
   * goes to the wrong row.
   */
  test("a component row is asked for one as well", () => {
    const found = run().findings["row-without-a-key"];
    expect(found.some((issue) => issue.tag === "Panel")).toBe(true);
  });

  test("an element that is not built from data is left alone", () => {
    const found = run().findings["row-without-a-key"];
    // The fixture writes a lone `<li>` twice, once from a method nothing hands to a list; twelve reports means
    // neither was one of them.
    expect(found).toHaveLength(12);
  });
});

describe("`class` where `className` was meant", () => {
  /**
   * A COMPONENT is reported too, and it used to be skipped — on the reasoning that `<Panel class=…>`
   * is a prop that component declared and its own business. Measured against the framework: the
   * `class` → `className` rename runs for every tag, so the component never receives `class` at all
   * and a `class` prop it declared reads `undefined` on every render.
   */
  test("is reported on a host element and on a component alike", () => {
    const found = run().findings["class-instead-of-classname"];
    expect(found.map((issue) => `${issue.tag}${issue.onComponent ? " (component)" : ""}`)).toEqual([
      "span",
      "span",
      "Panel (component)",
    ]);
  });

  /** The one case that loses something: the rename cannot happen, so the `class` goes nowhere. */
  test("the element carrying `className` as well is marked as dropped, and it alone", () => {
    const found = run().findings["class-instead-of-classname"];
    expect(found.map((issue) => issue.dropped)).toEqual([false, true, false]);
  });
});

describe("two siblings claiming the same key", () => {
  test("the second is reported, and a literal number compares like a string", () => {
    const found = run().findings["duplicate-key-among-siblings"];
    expect(found.map((issue) => `${issue.tag} ${issue.key}`)).toEqual(['li "a"', "li 1"]);
  });

  /**
   * The two silences that make "among siblings" exact rather than approximate: a key under a
   * DIFFERENT parent is a different key, and a key this cannot read is never compared at all —
   * `key={row.id}` may well collide, and deciding that needs the data.
   */
  test("a nested namesake and a key it cannot read are left alone", () => {
    expect(run().findings["duplicate-key-among-siblings"]).toHaveLength(2);
  });
});

test("none of them fails the run", () => {
  const result = run();
  for (const id of ["row-without-a-key", "class-instead-of-classname", "duplicate-key-among-siblings"] as const) {
    expect(result.findings[id].length, id).toBeGreaterThan(0);
  }
  expect(result.issues).toEqual([]);
});
