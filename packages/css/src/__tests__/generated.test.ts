import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { builtFromThisSource } from "./built";
import { PACKAGE, project, removeProjects } from "./generatedFixture";

/** The generated module is IMPORTED, so a stale `dist` would measure a previous version. */
beforeAll(builtFromThisSource);
afterEach(removeProjects);

/**
 * The generated module, RUN and TYPE-CHECKED rather than read.
 *
 * **This file exists because its absence shipped a broken module.** `codegen.test.ts` asserts the
 * text codegen produces, and every one of those assertions passed while the module imported a
 * binding the package did not export — so a project following the documented steps got
 * `TS2307: Cannot find module '@ramonda/css'` and no `$` at all. Text is not behaviour, and the
 * distinction is the whole reason this is separate.
 */

describe("the generated module", () => {
  test("imports nothing at runtime, which is what `$` costs to use", () => {
    const text = readFileSync(join(project(), join("css-system", "index.ts")), "utf8");
    const imports = [...text.matchAll(/^import .*$/gm)].map((one) => one[0]);

    // Every import is type-only, so the whole module erases to an object of strings.
    expect(imports).not.toEqual([]);
    for (const line of imports) expect(line.startsWith("import type ")).toBe(true);
  });

  test("and the type it does import is really exported", async () => {
    const text = readFileSync(join(project(), join("css-system", "index.ts")), "utf8");

    // Asked of the built declarations rather than of the source, because that is what a project
    // resolves. A type that is not exported is `TS2307` in somebody else's editor.
    const declarations = readFileSync(join(PACKAGE, "dist", "index.d.ts"), "utf8");
    for (const [, bindings] of text.matchAll(/import type \{([^}]*)\} from "@ramonda\/css"/g)) {
      for (const binding of bindings.split(",").map((one) => one.trim())) {
        expect({ binding, exported: declarations.includes(binding) }).toEqual({ binding, exported: true });
      }
    }
  });

  test("runs, and every variable is the `var()` that reads it", async () => {
    const root = project();
    // Rewritten to import the built package by path, so this measures the module rather than the
    // resolver — what the import SAYS is the test above.
    const text = readFileSync(join(root, join("css-system", "index.ts")), "utf8").replace(
      `"@ramonda/css"`,
      JSON.stringify(join(PACKAGE, "dist", "index.js")),
    );
    // Written as `.ts` and imported as one: Node strips the types, so the module runs exactly as
    // written rather than as something this test rewrote.
    writeFileSync(join(root, "ran.ts"), text);

    const out = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { $color, $size, $space } = await import(${JSON.stringify(join(root, "ran.ts"))});
         console.log(JSON.stringify({
           colour: String($color.primary.main),
           length: String($size.control.md),
           nested: String($size.weight.bold),
           digits: String($space.inline["2xl"]),
         }));`,
      ],
      { encoding: "utf8" },
    );

    expect(JSON.parse(out)).toEqual({
      colour: "var(--color-primary-main)",
      length: "var(--size-control-md)",
      nested: "var(--size-weight-bold)",
      digits: "var(--space-inline-2xl)",
    });
  });

  test("type-checks, and a block using `$` type-checks with it", () => {
    const root = project();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "src", "jsx.d.ts"),
      `declare namespace JSX {\n  interface IntrinsicElements { div: { id?: string; className?: string; children?: unknown } }\n  interface Element { readonly _brand: unique symbol }\n}\n`,
    );
    writeFileSync(
      join(root, "src", "Card.tsx"),
      `import { read, toStyle } from "@ramonda/css";
import { $color, $size, type Value } from "../css-system";

export const good = <div className={@@( color: $color.primary.main; )}>x</div>;
export const inACall = <div className={@@( width: calc($size.control.md * 2); )}>x</div>;
export const digits = <div className={@@( padding: $space.inline.2xl; )}>x</div>;
export const outside: string = $color.primary.main;

// The two things a project does with a variable outside a block, against the real generated object.
export const theme = toStyle([
  [$color.primary.main, "#7c3aed"],
  [$size.control.md, "24px"],
]);
export const now: string = read($color.primary.main, document.documentElement);

// A value made outside a block, annotated with what the property accepts — the reason Value exists.
// It does not go INTO a block: a runtime value in a declaration is refused.
export const gap: Value<"padding-left"> = "8px";
`,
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

    expect(output).not.toContain("TS2307");
    expect(output).not.toContain("unknown-token");
    expect(output).not.toMatch(/problem\(s\)/);
    expect(output).toContain("type-check");
  });

  /**
   * A mistyped `$` path, reported ONCE.
   *
   * The rule and the types both see it, and measured, both spoke — two squiggles at two columns,
   * with the same suggestion in each:
   *
   *     unknown-token  `$size.control.mdd` is not a variable this project declares.
   *                       Did you mean `$size.control.md`?
   *     TS2551            Property 'mdd' does not exist on type
   *                       'Readonly<{ md: Token<"length", "30px">; }>'. Did you mean 'md'?
   *
   * One typo is one fault. Ours is the message kept, because it names the whole path the author
   * wrote and says *this project* — the compiler's names the last segment and a generated type.
   *
   * **The rule is not deleted, which was the first idea.** It is the only thing that speaks in the
   * BUILD: vite and esbuild run these rules over a block and never run TypeScript over it, so
   * dropping the rule would leave a `var()` into a name nothing sets compiling clean. What was
   * wrong was only that two consumers both spoke where one fault existed.
   */
  test.each([
    ["a mistyped leaf", "$size.control.mdd"],
    ["a path naming nothing at all", "$nothing.like.it"],
    ["a group, which is a path with no value", "$size.control"],
  ])("%s is reported once, by the rule that names the project", (_what, path) => {
    const root = project();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "src", "jsx.d.ts"),
      `declare namespace JSX {\n  interface IntrinsicElements { div: { id?: string; className?: string; children?: unknown } }\n  interface Element { readonly _brand: unique symbol }\n}\n`,
    );
    writeFileSync(
      join(root, "src", "Card.tsx"),
      `export const a = <div className={@@( padding-left: ${path}; )}>x</div>;\n`,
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

    expect(output).toContain("unknown-token");
    expect(output).toMatch(/1 problem\(s\)/);
    // The compiler's word about the same path is gone, whichever shape it took.
    expect(output).not.toMatch(/TS2551|TS2339|TS2322/);
  });
});

/**
 * The kind check at the USE SITE, which is the reason ninety-six properties were narrowed.
 *
 * A token is a branded string, so every property accepting `string` accepts all of them — which is
 * why this could not work until a property said what it takes. `padding-left` takes a length now,
 * and a colour is not one.
 */
/**
 * The NAMED blocks, in a project that has a config — which is every project using `$`.
 *
 * A generated `css-system/index.ts` REPLACES the shipped property map for every file under it, and
 * a virtual file reads the shapes of `@@property`, `@@keyframes` and `@@font-face` from that module.
 * The generated one defined what it narrowed and re-exported none of the rest, so all three stopped
 * type-checking the moment a project declared its first variable:
 *
 *     TS2694: Namespace '…/css-system/index' has no exported member 'CssPropertyDescriptors'
 *     TS2694: … 'CssKeyframesShape'
 *     TS2694: … 'CssFontFaceDescriptors'
 *
 * Measured against the same file with no config: no problems at all. So it was not the blocks — it
 * was declaring a variable, which is the one thing this whole feature asks people to do.
 *
 * Found while writing the documentation, which is the reader this is for: `variables.md` is 218
 * lines about exactly these three shapes.
 */
describe("a named block in a project that declares variables", () => {
  test.each([
    [
      "`@@property`",
      `export const accent = @@property( syntax: "<color>"; inherits: true; initial-value: #10b981; );\n`,
    ],
    ["`@@keyframes`", `export const slide = @@keyframes( from { opacity: 0; } to { opacity: 1; } );\n`],
    ["`@@font-face`", `export const face = @@font-face( font-family: "Inter"; src: url("/i.woff2"); );\n`],
  ])("%s type-checks", (_what, source) => {
    const root = project();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "Named.tsx"), source);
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

    expect(output).not.toContain("TS2694");
    expect(output).not.toMatch(/problem\(s\)/);
  });
});

describe("a variable of the wrong kind", () => {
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

  test("a colour in a length slot is refused, and the message names both kinds", () => {
    const output = checkedWith(`export const a = <div className={@@( padding-left: $color.primary.main; )}>x</div>;\n`);

    expect(output).toContain("problem");
    expect(output).toMatch(/"color"/);
    expect(output).toMatch(/"length"/);
  });

  test("a length in a colour slot is refused", () => {
    const output = checkedWith(
      `export const b = <div className={@@( background-color: $size.control.md; )}>x</div>;\n`,
    );

    expect(output).toContain("problem");
    expect(output).toMatch(/CssColor|"color"/);
  });

  /**
   * TWO faults on ONE line, and the second one is the compiler's alone.
   *
   * The drops above are keyed on the LINE, which was right while a line held one declaration. It
   * does not, and measured, `padding-left: $size.control.mdd; color: $size.control.md;` reported
   * ONE problem: the typo. The kind mismatch beside it vanished — and nothing else catches it,
   * because a kind is a TYPE, not a rule the build runs, so the fault left the tool entirely.
   *
   * A declaration is the fault's extent, not the line. Both of ours sit inside one — ours on the
   * value, the compiler's on the property — and a second declaration on the same line is a second
   * fault that has to survive.
   */
  test.each([
    ["a mistyped path beside it", `padding-left: $size.control.mdd; background-color: $size.control.md;`],
    ["a quoted value beside it", `z-index: "1"; background-color: $size.control.md;`],
    ["a property typo beside it", `dsiplay: flex; background-color: $size.control.md;`],
  ])("%s is one fault, and the kind mismatch sharing its line is another", (_what, block) => {
    const output = checkedWith(`export const d = <div className={@@( ${block} )}>x</div>;\n`);

    expect(output).toMatch(/2 problem\(s\)/);
    expect(output).toMatch(/CssColor|"color"/);
  });

  test("and the matching kinds still go in, which is the half that must not regress", () => {
    const output = checkedWith(
      `export const c = <div className={@@( padding-left: $size.control.md; background-color: $color.primary.main; )}>x</div>;\n`,
    );

    expect(output).not.toContain("problem");
  });
});

/**
 * What narrowing costs, asserted where it applies — in a project that HAS a config.
 *
 * `check.test.ts` has the other half: its probes have no `ramonda.css.ts`, so nothing is narrowed
 * there and a bare `string` goes in. The two files together are the whole claim, which is the point
 * of the correction that put the narrowing here: it is the project's, not everybody's.
 */
describe("a value made outside a block", () => {
  const checkedWith = (card: string): string => {
    const root = project();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "src", "jsx.d.ts"),
      `declare namespace JSX {\n  interface IntrinsicElements { div: { id?: string; className?: string; children?: unknown } }\n  interface Element { readonly _brand: unique symbol }\n}\n`,
    );
    writeFileSync(join(root, "src", "Card.tsx"), `import { type Value } from "../css-system";\n\n${card}`);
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

  /**
   * **The block is no longer where these are met.** A runtime value in a declaration is refused, so
   * a value made outside a block does not go INTO one — it is annotated where it is made, and what
   * `Value<K>` owes is that the annotation says what that property takes in THIS project.
   *
   * That is the same promise it always made; only the place it is checked moved, from the hole to
   * the declaration. Measured through the real bin, against a real generated module.
   */
  test("`Value` narrows to what this project's config allows", () => {
    const output = checkedWith(`export const spacing: Value<"letter-spacing"> = "0.05em";\n`);

    expect(output).not.toContain("problem");
  });

  test("and refuses a bare `string`, which is what narrowing means", () => {
    const output = checkedWith(`declare const s: string;\nexport const spacing: Value<"letter-spacing"> = s;\n`);

    expect(output).toContain("problem");
  });

  test("a property nothing narrowed still takes a string, because its grammar is composite", () => {
    const output = checkedWith(`declare const s: string;\nexport const c: Value<"border-left"> = s;\n`);

    expect(output).not.toContain("problem");
  });
});
