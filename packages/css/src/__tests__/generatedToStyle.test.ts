import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { builtFromThisSource } from "./built";
import { removeProjects, withBoth } from "./generatedFixture";

/**
 * What `toStyle` and `AnyToken` say about a variable's range.
 *
 * Split from `generated.test.ts` by subject; what the files share is `generatedFixture.ts`.
 */

/** The generated module is IMPORTED, so a stale `dist` would measure a previous version. */
beforeAll(builtFromThisSource);
afterEach(removeProjects);

describe("a variable against a property's range", () => {
  describe("`hardcoded: false` as a selector inside `properties`", () => {
    /**
     * What `toStyle` says when a value does not suit the variable — which was `never`, twice.
     *
     * The user asked what `Token<"length", "16px">` shows, since an initial value is not a range. The
     * answer is that it IS the range: a variable declared with a bare value never changes, and one
     * declared `{ value, range }` carries the range instead. The premise was right and the design
     * already agreed with it.
     *
     * **But asking exposed the message.** Measured, every refused setting came back the same way:
     *
     *     toStyle([[$space.gutter, "24px"]])
     *     TS2322: Type 'Token<"length", "16px">' is not assignable to type 'never'.
     *     TS2322: Type 'string' is not assignable to type 'never'.
     *
     * Two errors, neither naming the variable, the range, or what to do. And not only for the fixed
     * case — a variable with a real range said `never` too, so the range check worked and could not
     * be read. `Permitted` intersected the pair with the permitted pair, and an intersection of two
     * different literals is `never`.
     *
     * The message is the TYPE'S NAME now, which is the one thing TypeScript prints verbatim. It looks
     * odd in the source and it is deliberate: this is the only channel a type has.
     */
    describe("what `toStyle` says when the value does not suit the variable", () => {
      const CONFIG = `import { kind } from "@ramonda/css/config";
export default {
  tokens: {
    $fixed: kind("length", { gutter: "16px" }),
    $themed: kind("length", { gutter: { value: "16px", range: ["8px", "16px"] } }),
    $open: kind("length", { gutter: { value: "16px", range: "any" } }),
  },
};
`;
      /**
       * A group needs importing here: outside a block this is ordinary TypeScript, not our grammar —
       * and the import names the group, as the block does.
       */
      const head = (group: string) =>
        `import { toStyle } from "@ramonda/css";\nimport { ${group} } from "../css-system";\n`;
      const setting = (path: string, value: string) =>
        withBoth(
          CONFIG,
          `${head(path.split(".")[0])}export const t = toStyle([[${path}, ${JSON.stringify(value)}]]);\n`,
        );

      test("a variable declared with ONE value says so, and says what to do about it", () => {
        const output = setting("$fixed.gutter", "24px");

        expect(output).toContain("this_variable_was_declared_with_one_value");
        expect(output).toContain("give_it_a_range");
        expect(output).not.toMatch(/assignable to type 'never'/);
      });

      test("one with a range names the values it may take", () => {
        const output = setting("$themed.gutter", "24px");

        expect(output).toContain("this_variable_may_only_be");
        expect(output).toContain('"16px"');
        expect(output).toContain('"8px"');
        expect(output).not.toMatch(/assignable to type 'never'/);
      });

      test.each([
        ["a value inside the range", "$themed.gutter", "16px"],
        ["any value, where the range is open", "$open.gutter", "99px"],
      ])("%s is set without complaint", (_what, path, value) => {
        expect(setting(path, value)).not.toContain("problem");
      });

      /** The kind is still checked, which is what `toStyle` did before a range existed at all. */
      test("and a value of the wrong KIND is still refused", () => {
        const config = CONFIG.replace(
          'open: kind("length", { gutter: { value: "16px", range: "any" } }),',
          'brand: kind("color", { main: { value: "#10b981", range: "any" } }),',
        );
        const output = withBoth(config, `${head("$brand")}export const t = toStyle([[$brand.main, "30px"]]);\n`);

        expect(output).toContain("problem");
      });

      /** A marked token is still a token: it goes into a block exactly as it did. */
      test("a fixed variable still goes into a block", () => {
        expect(
          withBoth(CONFIG, `export const a = <div className={@@( padding-left: $fixed.gutter; )}>x</div>;\n`),
        ).not.toContain("problem");
      });
    });

    /**
     * `AnyToken<K>` — a type for "any variable of this kind", which a project needs and could not write.
     *
     * **Asked for by the user**, in their words: *"zapravo ideja je da toggleujem token na osnovu
     * neke vrednosti i da ga spustim u rupu posle … `const colorVal: Token<"color", Fixed<"Ne znam
     * sta ovde">>`"*. The annotation they were reaching for cannot be written: the second parameter
     * is the variable's RANGE, and a value toggled between two variables has two ranges, neither of
     * which the author should have to name.
     *
     * Inference already handles the local case — `const tone = toggle ? $a : $b` needs no
     * annotation and goes into a hole. `AnyToken<K>` is for the places inference cannot reach: a class
     * field, a function parameter, a return type.
     *
     * Written as an interface keyed by kind rather than a conditional over a union, so hovering it
     * shows the variables themselves.
     */
    describe("`AnyToken<K>`, for a value toggled between variables", () => {
      const CONFIG = `import { kind } from "@ramonda/css/config";
export default {
  tokens: {
    $color: kind("color", { accent: { main: "#10b981", quiet: "#00b37e" } }),
    $size: kind("length", { radius: { pill: "999px" } }),
  },
};
`;
      const HEAD = `import { $color, $size, type AnyToken } from "../css-system";\ndeclare const toggle: boolean;\n`;

      test("a value toggled between two variables of a kind", () => {
        const output = withBoth(
          CONFIG,
          `${HEAD}export const tone: AnyToken<"color"> = toggle ? $color.accent.quiet : $color.accent.main;\n`,
        );

        expect(output).not.toContain("problem");
      });

      /**
       * **And where that value now goes, which is a `match` rather than a hole.**
       *
       * Toggling between two variables used to mean computing one in TypeScript and putting it in a
       * hole. A runtime value in a declaration is refused, so the choice is written in the block —
       * where each arm is its own class and nothing is decided while the page renders. The arms are
       * `$` paths, which is what makes this a replacement rather than a loss.
       */
      test("and the block writes the choice out, with a `$` token in each arm", () => {
        const output = withBoth(
          CONFIG,
          `declare const tone: "loud" | "quiet";\n` +
            `export const a = <div className={@@( color: match $(tone) { loud => $color.accent.main; _ => $color.accent.quiet; }; )}>x</div>;\n`,
        );

        expect(output).not.toContain("problem");
      });

      /** Asserted on the REASON: both of these were refused before `Var` existed, for not existing. */
      test("and a variable of the WRONG kind is refused by it, as a kind", () => {
        const output = withBoth(CONFIG, `${HEAD}const tone: AnyToken<"color"> = $size.radius.pill;\n`);

        expect(output).toMatch(/Type '"length"' is not assignable to type '"color"'/);
      });

      /**
       * **The message is the product here, and it was unreadable.** A kind's variables are a union
       * of branded tokens, and a union alias EXPANDS where it is printed — so refusing one colour
       * printed six `Token<"color", Fixed<"#10b981">>` and then `… 5 more …`, and a reader could
       * not find the property name in it.
       *
       * Measured against the shape the package already relies on: `Keyword<…>` prints by name
       * because `K` stands naked in its union, while `TokenByKind[K]` is an indexed access that
       * TypeScript resolves on sight. A NAMED alias per kind prints by name through both.
       */
      test("a kind's variables print under one name rather than expanding", () => {
        const output = withBoth(CONFIG, `${HEAD}const tone: AnyToken<"color"> = "#ff0055";\n`);

        expect(output).toContain("ColorToken");
        expect(output).not.toContain('Token<"color"');
      });

      test("a kind this project declares nothing of is not a key", () => {
        const output = withBoth(CONFIG, `${HEAD}const t: AnyToken<"time"> = $color.accent.main;\n`);

        expect(output).toMatch(/'"time"'.*(?:not assignable|does not satisfy)/);
      });

      test("it survives a class field, which is where inference cannot help", () => {
        const output = withBoth(
          CONFIG,
          `${HEAD}export class Box {\n  tone: AnyToken<"color"> = $color.accent.main;\n}\n`,
        );

        expect(output).not.toContain("problem");
      });

      /** And the plain case still needs no annotation at all, which is the advice to give first. */
      test("inference alone carries the local case", () => {
        const output = withBoth(
          CONFIG,
          `import { $color, type AnyToken } from "../css-system";\ndeclare const toggle: boolean;\n` +
            `const tone = toggle ? $color.accent.quiet : $color.accent.main;\n` +
            `export const held: AnyToken<"color"> = tone;\n`,
        );

        expect(output).not.toContain("problem");
      });
    });
  });
});
