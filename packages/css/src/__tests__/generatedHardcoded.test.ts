import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { readBlock } from "../compiler/read";
import { checkBlock } from "../compiler/rules";
import { findBlocks } from "../compiler/scan";
import { writeGenerated } from "../config/generate";
import { builtFromThisSource } from "./built";
import { REPO, projects, removeProjects, withBoth } from "./generatedFixture";

/**
 * `hardcoded: false` as a selector, and a closed list.
 *
 * Split from `generated.test.ts` by subject; what the files share is `generatedFixture.ts`.
 */

/** The generated module is IMPORTED, so a stale `dist` would measure a previous version. */
beforeAll(builtFromThisSource);
afterEach(removeProjects);

describe("a variable against a property's range", () => {
  /**
   * `hardcoded: false` said as a SELECTOR inside `properties`, which is where it belongs.
   *
   * It was a top-level key listing kinds — `variablesOnly: ["length"]` — which made it the one
   * setting keyed by kind while every other was keyed by property. The user asked whether it could
   * live beside `values` and `arity` instead, and named the cost themselves: a colour reaches 40
   * properties and a length 127, so writing it per property is not a thing anybody will do.
   *
   * A third selector answers both. `properties` already had one — `"*"` is not a property name, it
   * is *every property* — so the map is keyed by three things now, in order of how tightly each
   * binds:
   *
   *     "*"              every property
   *     "<length>"       every property whose value IS that kind
   *     "padding-left"   that property
   *
   * Nothing new to learn: `<length>` is the same word already written in `kind("length", …)`, and
   * the merge is the key-by-key merge presets already depend on. What it buys that the top-level
   * key could not is the EXEMPTION — `hardcoded: false` was all-or-nothing per kind, so a project
   * could not say *lengths from variables, except `border-radius`*.
   */
  describe("`hardcoded: false` as a selector inside `properties`", () => {
    const CONFIG = `import { kind } from "@ramonda/css/config";
export default {
  tokens: { $space: kind("length", { sm: "8px" }) },
  properties: {
    "<length>": { hardcoded: false },
    "border-radius": { hardcoded: true },
  },
};
`;

    test.each([
      ["a length written out", "padding-left: 8px;", true],
      ["another, reached only by the kind", "max-width: 320px;", true],
      ["the variable it wanted", "padding-left: $space.sm;", false],
      ["a dimensionless zero", "padding-left: 0;", false],
      ["the property exempted by name", "border-radius: 4px;", false],
    ])("%s", (_what, css, refused) => {
      const output = withBoth(CONFIG, `export const a = <div className={@@( ${css} )}>x</div>;\n`);

      expect(output.includes("problem")).toBe(refused);
    });

    /**
     * One report per fault, and it is OURS — the sentence, not `Narrowed<never, Token<…>>`.
     *
     * Both machineries speak here and both must. The TYPE is what an editor squiggles as you type;
     * the RULE is the only one the BUILD runs, since vite and esbuild never type-check a block.
     * Measured before this: twelve reports for six faults, and the compiler's was the worse one.
     */
    test("a refused literal is reported once, by the rule that names the project", () => {
      const output = withBoth(CONFIG, `export const a = <div className={@@( padding-left: 8px; )}>x</div>;\n`);

      expect(output).toMatch(/1 problem\(s\)/);
      expect(output).toContain("hardcoded-not-allowed");
      expect(output).toContain("ramonda.css.ts");
      expect(output).not.toContain("TS2322");
    });

    /** By the property's name and by `"*"` too, once, by the rule — the build served both (2026-12-23). */
    test.each(["color", "*"])("`%s: { hardcoded: false }` refuses `color: red` once, by the rule", (selector) => {
      const config = `import { kind } from "@ramonda/css/config";
export default {
  tokens: { $brand: kind("color", { main: "#10b981" }) },
  properties: { ${JSON.stringify(selector)}: { hardcoded: false } },
};
`;
      const output = withBoth(config, `export const a = <div className={@@( color: red; )}>x</div>;\n`);

      expect(output).toMatch(/1 problem\(s\)/);
      expect(output).toContain("hardcoded-not-allowed");
      expect(output).not.toContain("TS2322");
    });

    /** And the build alone — which runs no TypeScript at all — still catches it. */
    test("the rules alone catch it, which is all the build ever runs", () => {
      const source = `<div className={@@(\n  padding-left: 8px;\n)}>x</div>`;
      const [site] = findBlocks(source);
      const read = readBlock(source, site.open, "Card.tsx", { tolerant: true });
      const found = checkBlock(read.block, {
        config: { properties: { "<length>": { hardcoded: false } } },
      });

      expect(found.map((one) => one.rule)).toEqual(["hardcoded-not-allowed"]);
    });

    /** A colour reaches composite shorthands no type describes, which is the rule's half. */
    test("a kind selector drives the RULE too, where a property has no type to narrow", () => {
      const config = `import { kind } from "@ramonda/css/config";
export default {
  tokens: { $brand: kind("color", { main: "#10b981" }) },
  properties: { "<color>": { hardcoded: false } },
};
`;
      const output = withBoth(config, `export const a = <div className={@@( border: 1px solid red; )}>x</div>;\n`);

      expect(output).toContain("hardcoded-not-allowed");
    });

    /** One fault, one report: the compiler's *did you mean* goes where the rule spoke (2026-12-21). */
    test("a colour reference in another spelling is refused once, by the rule, in the command", () => {
      const config = `import { kind } from "@ramonda/css/config";
export default {
  tokens: { $brand: kind("color", { main: "#10b981" }) },
  properties: { "<color>": { hardcoded: false } },
};
`;
      const output = withBoth(
        config,
        `export const a = <div className={@@( background-color: Transparent; )}>x</div>;\n`,
      );

      expect(output).toContain("`Transparent` is written `transparent`");
      expect(output).not.toContain("Did you mean");
    });

    test("and a composite property exempted by name is left alone", () => {
      const config = `import { kind } from "@ramonda/css/config";
export default {
  tokens: { $brand: kind("color", { main: "#10b981" }) },
  properties: { "<color>": { hardcoded: false }, border: { hardcoded: true } },
};
`;
      const output = withBoth(config, `export const a = <div className={@@( border: 1px solid red; )}>x</div>;\n`);

      expect(output).not.toContain("problem");
    });

    /** The three selectors on one property, each overriding the one before. */
    test("`*` is overridden by the kind, and the kind by the property's own name", () => {
      const config = `import { kind } from "@ramonda/css/config";
export default {
  tokens: { $space: kind("length", { sm: "8px" }) },
  properties: {
    "*": { hardcoded: true },
    "<length>": { hardcoded: false },
    "padding-left": { hardcoded: true },
  },
};
`;

      // `*` says no and the kind says yes: the kind binds more tightly.
      expect(withBoth(config, `export const a = <div className={@@( margin-top: 8px; )}>x</div>;\n`)).toContain(
        "problem",
      );
      // the kind says yes and the name says no: the name binds more tightly still.
      expect(withBoth(config, `export const b = <div className={@@( padding-left: 8px; )}>x</div>;\n`)).not.toContain(
        "problem",
      );
    });

    /**
     * A closed `values` list, asked per PROPERTY rather than per config key.
     *
     * The branch that writes a closed list walked `Object.entries(rules)` — the keys somebody typed —
     * while every other setting asks `ruleFor(property)`. That was invisible while the only keys were
     * property names and `"*"`. Three faults fell out of it the moment a user asked what
     * `hardcoded: false` means beside a range:
     *
     *     values + variablesOnly      the literal went in anyway; `hardcoded: false` was never consulted
     *     "<time>": { values: [...] } emitted a row literally NAMED `"<time>"`, constraining nothing
     *     "*": { values: [...] }      silently did nothing at all
     *
     * The user's own position settled the first, and it was already the behaviour everywhere else:
     * *"variabla takodje mora da postuje range. Ako im se ne svidja, pa onda prosiri range."* A
     * variable is checked against the list by its declared value — `Token<kind, permitted>` — so
     * `hardcoded: false` only ever removes the LITERAL spelling. It is not a way around a range.
     */
    describe("a closed list, and what a variable owes it", () => {
      const CONFIG = `import { kind } from "@ramonda/css/config";
export default {
  tokens: { $s: kind("length", { ok: "8px", big: "30px" }) },
  properties: { "padding-left": { values: ["4px", "8px"] } },
};
`;

      test.each([
        ["a value from the list", "padding-left: 8px;", false],
        ["one outside it", "padding-left: 12px;", true],
        ["a variable whose value is in the list", "padding-left: $s.ok;", false],
        ["a variable whose value is NOT", "padding-left: $s.big;", true],
      ])("%s", (_what, css, refused) => {
        expect(withBoth(CONFIG, `export const a = <div className={@@( ${css} )}>x</div>;\n`).includes("problem")).toBe(
          refused,
        );
      });

      /** `hardcoded: false` removes the literal spelling and nothing else. The range still binds. */
      test.each([
        ["the literal, which the list permits but the project does not write", "padding-left: 8px;", true],
        ["the variable, whose value the list permits", "padding-left: $s.ok;", false],
        ["the variable whose value it does not", "padding-left: $s.big;", true],
      ])("with `hardcoded: false` beside the list: %s", (_what, css, refused) => {
        const config = CONFIG.replace('{ values: ["4px", "8px"] }', '{ values: ["4px", "8px"], hardcoded: false }');

        expect(withBoth(config, `export const a = <div className={@@( ${css} )}>x</div>;\n`).includes("problem")).toBe(
          refused,
        );
      });

      test("a closed list said on a KIND reaches every property of that kind", () => {
        const config = `export default { properties: { "<time>": { values: ["120ms", "400ms"] } } };\n`;

        expect(
          withBoth(config, `export const a = <div className={@@( transition-duration: 300ms; )}>x</div>;\n`),
        ).toContain("problem");
        expect(
          withBoth(config, `export const b = <div className={@@( transition-duration: 120ms; )}>x</div>;\n`),
        ).not.toContain("problem");
      });

      /** And it must not leave a row named after the selector, which is not a property. */
      test("and writes no property called `<time>`", () => {
        const root = mkdtempSync(join(tmpdir(), "ramonda-closed-"));
        projects.push(root);
        symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
        writeFileSync(join(root, "package.json"), JSON.stringify({ name: "probe", type: "module", version: "0.0.0" }));
        writeFileSync(
          join(root, "ramonda.css.ts"),
          `export default { properties: { "<time>": { values: ["120ms"] } } };\n`,
        );
        writeGenerated(root, ts);

        expect(readFileSync(join(root, join("css-system", "index.ts")), "utf8")).not.toContain('"<time>":');
      });
    });
  });
});
