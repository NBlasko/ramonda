import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { writeGenerated } from "../config/generate";
import { builtFromThisSource } from "./built";
import { PACKAGE, REPO, project, projects, removeProjects } from "./generatedFixture";

/**
 * The generated module, run against a project's own rules.
 *
 * Split from `generated.test.ts` by subject; what the files share is `generatedFixture.ts`.
 */

/** The generated module is IMPORTED, so a stale `dist` would measure a previous version. */
beforeAll(builtFromThisSource);
afterEach(removeProjects);

/**
 * The config's property rules, end to end — written, generated, and met by a real `tsc`.
 *
 * This is the claim the whole design rests on and the one a person will check first: what they put
 * in `ramonda.css.ts` is what their editor and their build enforce. Each case writes a config,
 * generates, and reads what the real bin says about a real block.
 */
describe("what a project's property rules do", () => {
  const withRules = (rules: string, card: string): string => {
    const root = mkdtempSync(join(tmpdir(), "ramonda-rules-"));
    projects.push(root);
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "probe", type: "module", version: "0.0.0" }));
    writeFileSync(join(root, "ramonda.css.ts"), `export default { properties: ${rules} };\n`);
    writeGenerated(root, ts);

    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "src", "jsx.d.ts"),
      `declare namespace JSX {\n  interface IntrinsicElements { div: { id?: string; className?: string; children?: unknown } }\n  interface Element { readonly _brand: unique symbol }\n}\n`,
    );
    writeFileSync(join(root, "src", "Card.tsx"), card);
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          jsx: "preserve",
          types: [],
        },
        include: ["src", join("css-system", "index.ts")],
      }),
    );

    try {
      return execFileSync(process.execPath, [join(PACKAGE, "bin.mjs"), "tsconfig.json"], {
        cwd: root,
        encoding: "utf8",
      });
    } catch (error) {
      const failed = error as { stdout?: string; stderr?: string };
      return `${failed.stdout ?? ""}${failed.stderr ?? ""}`;
    }
  };

  test("a shorthand switched off no longer exists, and writing one is reported", () => {
    const output = withRules(
      `{ "*": { shorthand: false } }`,
      `export const a = <div className={@@( padding: 8px; )}>x</div>;\n`,
    );

    expect(output).toMatch(/padding/);
    expect(output).not.toContain("TS2304");
    expect(output).toContain("problem");
  });

  test("and its longhand still goes in, which is what switching it off is FOR", () => {
    const output = withRules(
      `{ "*": { shorthand: false } }`,
      `export const b = <div className={@@( padding-left: 8px; )}>x</div>;\n`,
    );

    expect(output).not.toContain("problem");
  });

  test("one shorthand may be brought back by name", () => {
    const output = withRules(
      `{ "*": { shorthand: false }, margin: { shorthand: true } }`,
      `export const c = <div className={@@( margin: 8px; )}>x</div>;\n`,
    );

    expect(output).not.toContain("problem");
  });

  /**
   * `Value<K>` is a value made outside a block, and outside a block it goes onto an ELEMENT — a
   * `style` object, or a registered property's value — where every value is a string. Built from
   * the block's shape it held `0` and a numeric list as NUMBERS, so a value typed with it did not
   * fit the one place it exists to go.
   */
  test("`Value` is what an element takes: a string, numbers written as text", () => {
    const gap = withRules(
      `{ "z-index": { values: [1, 2, 5, 10] } }`,
      `import type { Value } from "../css-system";\n` +
        `export const onElement = (g: Value<"gap">): Record<string, string | undefined> => ({ gap: g });\n`,
    );
    const layer = withRules(
      `{ "z-index": { values: [1, 2, 5, 10] } }`,
      `import type { Value } from "../css-system";\nexport const ok: Value<"z-index"> = "10";\nexport const no: Value<"z-index"> = "3";\n`,
    );

    expect(gap).not.toContain("problem");
    expect(layer).toContain("problem");
    expect(layer).not.toMatch(/Card\.tsx:2:/);
  });

  /**
   * Where a `Value` meets a REGISTERED property, the registration has to take everything the
   * property does. `gap` also takes `normal`, a CSS-wide keyword and a `var()`, so no `syntax` but
   * `*` holds them — and `toStyle`, which checks a value against the `syntax`, says exactly that.
   */
  test("a `Value` goes into a registered property only one that takes everything the property does", () => {
    const into = (syntax: string) =>
      withRules(
        `{ "z-index": { values: [1, 2] } }`,
        `import { toStyle } from "@ramonda/css";\nimport type { Value } from "../css-system";\n` +
          `const space = @@property( syntax: "${syntax}"; initial-value: 8px; inherits: false; );\n` +
          `export const set = (gap: Value<"gap">) => toStyle([[space, gap]]);\n`,
      );

    expect(into("*")).not.toContain("problem");
    expect(into("<length-percentage>")).toContain("problem");
  });

  test("a closed list of values refuses everything else", () => {
    const refused = withRules(
      `{ "z-index": { values: [1, 2, 5, 10] } }`,
      `export const d = <div className={@@( z-index: 3; )}>x</div>;\n`,
    );
    const accepted = withRules(
      `{ "z-index": { values: [1, 2, 5, 10] } }`,
      `export const e = <div className={@@( z-index: 5; )}>x</div>;\n`,
    );

    // The message has to be ABOUT the value. A generated module that does not compile would also
    // report a problem, and did once — `CssGlobal` was used and not imported, so this passed while
    // saying `Cannot find name`. A count is not a reason.
    //
    // It is the RULE's message since review pass 4, which gave `values` a rule so the BUILD sees it
    // too — vite and esbuild never type-check a block. `inOrder` drops the compiler's `TS2322` on
    // the line, so an author meets one report rather than two.
    expect(refused).toContain("value-not-allowed");
    expect(refused).toMatch(/takes only 1, 2, 5, 10/);
    expect(refused).toContain("`3`");
    expect(refused).not.toContain("TS2304");
    expect(refused).not.toContain("TS2322");
    expect(accepted).not.toContain("problem");
  });

  test("a unit list refuses a unit outside it, and the property still takes the ones in it", () => {
    const refused = withRules(
      `{ "*": { units: ["px"] } }`,
      `export const f = <div className={@@( letter-spacing: 0.05em; )}>x</div>;\n`,
    );
    const accepted = withRules(
      `{ "*": { units: ["px"] } }`,
      `export const g = <div className={@@( letter-spacing: 2px; )}>x</div>;\n`,
    );

    // The RULE's message since review pass 4, for the reason above: a unit said on a property
    // reaches the build now, and the compiler's word on that line is dropped.
    expect(refused).toContain("unit-not-allowed");
    expect(refused).toMatch(/0\.05em|`em`/);
    expect(refused).not.toContain("TS2304");
    expect(accepted).not.toContain("problem");
  });

  test("a project with rules and NO variables still gets its module", () => {
    const output = withRules(
      `{ "z-index": { values: [1] } }`,
      `export const h = <div className={@@( z-index: 9; )}>x</div>;\n`,
    );

    expect(output).toContain("problem");
  });
});

/**
 * Two levels of nesting, which is ordinary CSS and which a parameterised shape could not do.
 *
 * `&:hover { & .title { … } }` is written in this repository's own playground, and it is what found
 * the fault: `BlockShapeOf<P>` accepted one level and refused two, because a generic recursive type
 * alias stops expanding at depth. The generated module now writes the shape concretely, and this is
 * the depth that proves it.
 */
describe("a block nested more than once", () => {
  test("two levels are accepted, in a project with its own property map", () => {
    const root = mkdtempSync(join(tmpdir(), "ramonda-nested-"));
    projects.push(root);
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "probe", type: "module", version: "0.0.0" }));
    writeFileSync(join(root, "ramonda.css.ts"), `export default { properties: { "z-index": { values: [1] } } };\n`);
    writeGenerated(root, ts);

    writeFileSync(
      join(root, "src", "jsx.d.ts"),
      `declare namespace JSX {\n  interface IntrinsicElements { div: { id?: string; className?: string; children?: unknown } }\n  interface Element { readonly _brand: unique symbol }\n}\n`,
    );
    writeFileSync(
      join(root, "src", "Card.tsx"),
      `export const a = <div className={@@(\n  color: red;\n  &:hover {\n    & .title {\n      color: blue;\n      &::after { content: ""; }\n    }\n  }\n)}>x</div>;\n`,
    );
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          jsx: "preserve",
          types: [],
        },
        include: ["src", join("css-system", "index.ts")],
      }),
    );

    let output: string;
    try {
      output = execFileSync(process.execPath, [join(PACKAGE, "bin.mjs"), "tsconfig.json"], {
        cwd: root,
        encoding: "utf8",
      });
    } catch (error) {
      const failed = error as { stdout?: string; stderr?: string };
      output = `${failed.stdout ?? ""}${failed.stderr ?? ""}`;
    }

    expect(output).not.toContain("problem");
  });
});

/**
 * **The config is type-checked, which needs it to be in the PROGRAM — and a tsconfig will not be.**
 *
 * `defineConfig` exists so a config is checked as it is written, and none of it runs if the file is
 * not compiled. A config sits at the project root and an ordinary `include` is `["src"]`, so four
 * deliberately wrong configs were written against this repository's own playground and every one
 * compiled. Reported by the user: they wanted the typing they had asked for, rather than writing a
 * config from memory.
 */
describe("a wrong config", () => {
  const checkedWithConfig = (config: string): string => {
    const root = mkdtempSync(join(tmpdir(), "ramonda-badconfig-"));
    projects.push(root);
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "probe", type: "module", version: "0.0.0" }));
    writeFileSync(join(root, "ramonda.css.ts"), config);
    writeFileSync(join(root, "src", "a.ts"), `export const a = 1;\n`);
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          types: [],
        },
        // `src` only — which is the ordinary shape, and the reason this was silent.
        include: ["src"],
      }),
    );

    try {
      return execFileSync(process.execPath, [join(PACKAGE, "bin.mjs"), "tsconfig.json"], {
        cwd: root,
        encoding: "utf8",
      });
    } catch (error) {
      const failed = error as { stdout?: string; stderr?: string };
      return `${failed.stdout ?? ""}${failed.stderr ?? ""}`;
    }
  };

  const wrap = (rules: string) =>
    `import { defineConfig } from "@ramonda/css/config";\nexport default defineConfig({ properties: ${rules} });\n`;

  /**
   * Reported — by whichever half gets there first, which is the point of asserting the WORD.
   *
   * Two of these used to come back as a type error on `defineConfig`, and review pass 8 moved them
   * earlier: the config validator now walks inside a `properties` entry, so a key that is not a
   * property and an arity CSS does not give are REFUSED before anything is generated. That is the
   * better half to be caught by — a refusal names the file and says what to write, and it reaches
   * the BUILD, which type-checks no config at all. So the assertion is the fault's own word rather
   * than the shape of the report carrying it.
   */
  test.each([
    ["a property CSS does not have", `{ "z-indx": { values: [1] } }`, "z-indx"],
    ["`shorthand` on a longhand", `{ color: { shorthand: false } }`, "shorthand"],
    ["an arity CSS does not give", `{ padding: { arity: 7 } }`, "arity"],
    ["a unit that is not one", `{ "*": { units: ["pxx"] } }`, "pxx"],
  ])("%s is reported", (_what, rules, expected) => {
    const output = checkedWithConfig(wrap(rules));

    expect(output).toContain(expected);
    // Reported at all, rather than run with: either a problem count or a refusal naming the config.
    expect(output).toMatch(/problem|ramonda\.css\.ts/);
  });

  test("and a config that is right is silent, which is the control", () => {
    expect(checkedWithConfig(wrap(`{ "z-index": { values: [1, 2] }, padding: { arity: 2 } }`))).not.toContain(
      "problem",
    );
  });
});

/**
 * A variable of the wrong kind in a SHORTHAND, which was accepted.
 *
 * Reported by the user: `gap: $color.accent.main` compiled. `gap` was unclassified, so it was
 * `string | number`, and a token is a branded string. Two things in the grammar walk had to change —
 * `<'row-gap'>` references are followed now, and a functional type like `<anchor-size()>` no longer
 * counts as a second primitive — which took the classified set from 96 properties to 149.
 */
describe("a shorthand's kind", () => {
  const checkedWith = (card: string): string => {
    const root = project();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "src", "jsx.d.ts"),
      `declare namespace JSX {\n  interface IntrinsicElements { div: { id?: string; className?: string; children?: unknown } }\n  interface Element { readonly _brand: unique symbol }\n}\n`,
    );
    writeFileSync(join(root, "src", "Card.tsx"), card);
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          jsx: "preserve",
          types: [],
        },
        include: ["src", join("css-system", "index.ts")],
      }),
    );

    try {
      return execFileSync(process.execPath, [join(PACKAGE, "bin.mjs"), "tsconfig.json"], {
        cwd: root,
        encoding: "utf8",
      });
    } catch (error) {
      const failed = error as { stdout?: string; stderr?: string };
      return `${failed.stdout ?? ""}${failed.stderr ?? ""}`;
    }
  };

  test("a colour in a `gap` is refused, naming both kinds", () => {
    const output = checkedWith(`export const a = <div className={@@( gap: $color.primary.main; )}>x</div>;\n`);

    expect(output).toMatch(/"color"/);
    expect(output).toMatch(/"length"/);
  });

  test("a length in a `gap` goes in", () => {
    expect(checkedWith(`export const b = <div className={@@( gap: $size.control.md; )}>x</div>;\n`)).not.toContain(
      "problem",
    );
  });

  /**
   * **The multi-value half, which classifying a shorthand broke before it was finished.**
   *
   * Narrowed to ONE value, `padding: 8px 12px` — correct CSS — was refused. Writing the repeat out
   * as `` `${V} ${V}` `` cannot ship: measured, at 49 units by four positions TypeScript silently
   * stops checking. So the type admits a multi-value string, which still refuses a token of the
   * wrong kind.
   */
  test("several values go in where CSS gives several", () => {
    expect(checkedWith(`export const c = <div className={@@( padding: 8px 12px; )}>x</div>;\n`)).not.toContain(
      "problem",
    );
    expect(checkedWith(`export const d = <div className={@@( gap: 4px 8px; )}>x</div>;\n`)).not.toContain("problem");
  });

  /**
   * A space at a text run's BOUNDARY is meaning, and the virtual file was trimming it: `gap: 4px
   * $space.gutter.tight` became `` `4px${…}` ``, one value rather than two. The emitted CSS was
   * always right; nothing read the virtual file's shape until a multi-value type did.
   */
  test("a value mixing text and a variable keeps the space between them", () => {
    expect(checkedWith(`export const e = <div className={@@( gap: 4px $size.control.md; )}>x</div>;\n`)).not.toContain(
      "problem",
    );
  });
});
