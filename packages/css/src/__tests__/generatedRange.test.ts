import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { builtFromThisSource } from "./built";
import { removeProjects, withBoth } from "./generatedFixture";

/**
 * A variable against a property's range.
 *
 * Split from `generated.test.ts` by subject; what the files share is `generatedFixture.ts`.
 */

/** The generated module is IMPORTED, so a stale `dist` would measure a previous version. */
beforeAll(builtFromThisSource);
afterEach(removeProjects);

/**
 * A variable's VALUE against the range a property permits — a capability this had and did not use.
 *
 * The emitted slot wrote `Token<"length">`, leaving the value unconstrained, so a variable declared
 * `30px` went into a property narrowed to four values. The user pushed back on my claim that a range
 * over a variable is impossible: for the TYPE it is not, measured. For the browser it is — the
 * spec restricts `@property`'s `syntax` to data type names and custom idents, so `4px | 8px` cannot
 * be written there at all.
 *
 * What it checks is the DECLARED value, which under a theme is the fallback rather than what the
 * browser will use. That limit is narrow and is the honest one: a variable themed into a different
 * range is a different variable.
 */
describe("a variable against a property's range", () => {
  const CONFIG = `import { defineConfig, kind } from "@ramonda/css/config";
export default defineConfig({
  tokens: { $size: kind("length", { big: "30px", small: "8px" }) },
  properties: { "letter-spacing": { values: ["4px", "8px"] }, "z-index": { values: [1, 2] } },
});
`;

  test("a variable outside the list is refused, and the message names the VALUE", () => {
    const output = withBoth(CONFIG, `export const a = <div className={@@( letter-spacing: $size.big; )}>x</div>;\n`);

    // `Fixed<…>` because this variable was declared bare — the mark that it never changes. The
    // claim is unchanged: the message names the VALUE and the list it failed against, not the kind.
    expect(output).toMatch(/Fixed<"30px">' is not assignable to type '"8px" \| "4px"'/);
  });

  /**
   * **A closed list had no `Token` in it at all**, so no variable went in — however right. The user
   * met it: `z-index: $layer.modal` refused with the project's own list in the message.
   */
  test("a variable INSIDE the list goes in, which no variable did", () => {
    const output = withBoth(CONFIG, `export const b = <div className={@@( letter-spacing: $size.small; )}>x</div>;\n`);

    expect(output).not.toContain("problem");
  });

  test("the value written out is unaffected", () => {
    const output = withBoth(CONFIG, `export const c = <div className={@@( letter-spacing: 8px; )}>x</div>;\n`);

    expect(output).not.toContain("problem");
  });

  test("and the wrong KIND is still refused by its kind, not by its value", () => {
    const config = CONFIG.replace(
      'size: kind("length", { big: "30px", small: "8px" })',
      'c: kind("color", { a: "#fff" })',
    );
    const output = withBoth(config, `export const d = <div className={@@( letter-spacing: $c.a; )}>x</div>;\n`);

    expect(output).toMatch(/'"color"' is not assignable/);
  });

  /**
   * `units` narrows the UNIT, not the value set — so `30px` in a `px`-only property is right and
   * passes. Asserted because the two read alike and do different things.
   */
  test("`units` is not a range: a px value goes into a px-only property", () => {
    const config = `import { defineConfig, kind } from "@ramonda/css/config";
export default defineConfig({
  tokens: { $size: kind("length", { big: "30px" }) },
  properties: { "letter-spacing": { units: ["px"] } },
});
`;
    const output = withBoth(config, `export const e = <div className={@@( letter-spacing: $size.big; )}>x</div>;\n`);

    expect(output).not.toContain("problem");
  });

  /**
   * A bare `0` under `hardcoded: false`, which is the most common declaration in CSS.
   *
   * Measured before this, a variables-only `<length>` refused `padding-left: 0`:
   *
   *     Type '"0"' is not assignable to type
   *     'Narrowed<never, Token<"length" | "length-percentage" | "percentage">>'
   *
   * **`0` is not a hardcoded length.** CSS lets a zero length go without a unit, `CssDimension` holds
   * `0 | "0"` for exactly that reason, and a project saying *lengths come from variables* is not
   * saying it wants `$space.none`. The narrowing threw the dimensionless zero out with the literals
   * because they lived in one type.
   *
   * The two spellings both arrive: a block is CSS, so `padding-left: 0` reaches the type as `"0"`,
   * while a hole can hand it the number.
   *
   * Note the other narrowing never had this fault — `units` leaves the literal type in place and only
   * swaps the unit parameter, so `0` survived it. Two settings, one question, two answers, which is
   * the shape this review kept finding.
   */
  describe("a dimensionless zero, where a kind is variables-only", () => {
    const CONFIG = `import { kind } from "@ramonda/css/config";
  export default {
    tokens: { $space: kind("length", { gutter: { normal: "16px" } }) },
    properties: { "<length>": { hardcoded: false } },
  };
  `;

    test.each([
      ["a longhand", "padding-left: 0;"],
      ["another", "margin-top: 0;"],
      ["an inset", "top: 0;"],
      ["beside a variable", "padding-left: $space.gutter.normal; top: 0;"],
    ])("%s takes a bare zero", (_what, css) => {
      expect(withBoth(CONFIG, `export const a = <div className={@@( ${css} )}>x</div>;\n`)).not.toContain("problem");
    });

    test("and a length written out is still refused, which is the whole setting", () => {
      const output = withBoth(CONFIG, `export const b = <div className={@@( padding-left: 8px; )}>x</div>;\n`);

      expect(output).toContain("problem");
    });

    /** A zero is dimensionless; a number this project wants from a variable is not. */
    test("a variables-only NUMBER still refuses a written-out zero", () => {
      const config = CONFIG.replace('"<length>"', '"<number>"').replace(
        'kind("length", { gutter: { normal: "16px" } })',
        'kind("number", { weight: { bold: 700 } })',
      );
      const output = withBoth(config, `export const c = <div className={@@( flex-grow: 0; )}>x</div>;\n`);

      expect(output).toContain("problem");
    });
  });

  /**
   * Percentages set free on their own selector — in the types as in the rule.
   *
   * `width` takes a length or a percentage, and the type was narrowed per property: with `<length>`
   * locked and `<percentage>` free it either refused `100%` or accepted `12px`, whichever selector
   * the merge ended on. The literal half the project set free stays in the type now, and only it.
   */
  describe("`<percentage>` free beside a locked `<length>`", () => {
    const CONFIG = `import { kind } from "@ramonda/css/config";
export default {
  tokens: { $space: kind("length", { sm: "8px" }) },
  properties: {
    "<length>": { hardcoded: false },
    "<percentage>": { hardcoded: true },
  },
};
`;

    test.each([
      ["a percentage", "width: 100%;", false],
      ["a length written out", "width: 12px;", true],
      ["the token", "width: $space.sm;", false],
      ["a zero", "width: 0;", false],
    ])("%s", (_what, css, refused) => {
      const output = withBoth(CONFIG, `export const a = <div className={@@( ${css} )}>x</div>;\n`);

      expect(output.includes("problem"), output).toBe(refused);
    });

    /** And the other way round, where a type merged per property was STRICTER than the rule. */
    test.each([
      ["a length written out", "width: 12px;", false],
      ["a percentage", "width: 100%;", true],
    ])("with only `<percentage>` locked, %s", (_what, css, refused) => {
      const config = CONFIG.replace('"<length>": { hardcoded: false }', '"<length>": { hardcoded: true }').replace(
        '"<percentage>": { hardcoded: true }',
        '"<percentage>": { hardcoded: false }',
      );
      const output = withBoth(config, `export const a = <div className={@@( ${css} )}>x</div>;\n`);

      expect(output.includes("problem"), output).toBe(refused);
      // One voice: the type and the rule agree, so a refusal is never the compiler's alone.
      expect(output).not.toContain("TS2322");
    });
  });
});
