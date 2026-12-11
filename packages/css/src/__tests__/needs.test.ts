import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { checkProject } from "../adapters/check";
import { readConfig } from "../config/config";
import { isTokenDeclaration, kind } from "../config/declared";
import { writeGenerated } from "../config/generate";

/**
 * A package's `ramonda.css.ts` says what it NEEDS: a token's name and kind, and never its value.
 *
 * Measured 2026-12-11 (DESIGN.md, "A block in a package, and whose tokens it reads"): a package that
 * declared its own `tokens` had its names checked against them while its values went nowhere, and a
 * package built on its own shipped a `:root` that fought the app's over import order. Only the app can
 * say what a token IS, so a package's config holds `needs`, and the app proves each one (a later step).
 */

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "ramonda-needs-"));
  symlinkSync(join(REPO, "node_modules"), join(project, "node_modules"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

const write = (name: string, text: string) => {
  mkdirSync(dirname(join(project, name)), { recursive: true });
  writeFileSync(join(project, name), text);
};

const NEEDS = `import { kind } from "@ramonda/css/config";

export default {
  needs: {
    $color: kind("color", ["surface", "primary.main"]),
    $space: kind("length", ["gutter"]),
  },
};
`;

describe("kind() with a list of names", () => {
  test("declares each name, with the group's kind and no value", () => {
    const needed = kind("color", ["surface", "primary.main", "primary.alt"]);

    for (const leaf of [needed.surface, needed.primary.main, needed.primary.alt]) {
      expect(isTokenDeclaration(leaf)).toBe(true);
      expect(leaf.kind).toBe("color");
      expect(leaf.needed).toBe(true);
      expect("value" in leaf).toBe(false);
    }
  });

  test.each([
    ["an empty list", [], "names no token"],
    ["a name twice", ["surface", "surface"], "`surface` twice"],
    ["a name that is also a group", ["primary", "primary.main"], "`primary` is a token and a group"],
    ["an empty part", ["primary..main"], "`primary..main`"],
    ["a name that is not a string", [42], "42"],
  ])("refuses %s", (_what, names, said) => {
    expect(() => kind("color", names as never)).toThrow(said);
  });
});

describe("a config with needs", () => {
  test("is read, and declares no tokens", () => {
    write("ramonda.css.ts", NEEDS);
    const config = readConfig(join(project, "ramonda.css.ts"), ts);

    expect(config.tokens).toBeUndefined();
    expect(Object.keys(config.needs ?? {})).toEqual(["$color", "$space"]);
  });

  test.each([
    [
      "tokens beside needs",
      `tokens: { $color: kind("color", { a: "#fff" }) }, needs: { $space: kind("length", ["b"]) }`,
      "both `tokens` and `needs`",
    ],
    ["a list under tokens", `tokens: { $color: kind("color", ["a"]) }`, "put it under `needs`"],
    ["values under needs", `needs: { $color: kind("color", { a: "#fff" }) }`, "a need has no value"],
    ["a group without its $", `needs: { color: kind("color", ["a"]) }`, "`$color`"],
    ["a group not made by kind", `needs: { $color: ["a"] }`, "without `kind( … )`"],
  ])("refuses %s", (_what, body, said) => {
    write("ramonda.css.ts", `import { kind } from "@ramonda/css/config";\nexport default { ${body} };\n`);
    expect(() => readConfig(join(project, "ramonda.css.ts"), ts)).toThrow(said);
  });
});

describe("codegen for a package", () => {
  test("writes the types and no stylesheet: the app sets the values", () => {
    write("ramonda.css.ts", NEEDS);
    const result = writeGenerated(project, ts);

    expect(result.files.map((one) => one.path)).toEqual([join(project, "css-system", "index.ts")]);
    expect(existsSync(join(project, "css-system", "tokens.css"))).toBe(false);
    const module = readFileSync(join(project, "css-system", "index.ts"), "utf8");
    expect(module).toContain(`"var(--color-primary-main)"`);
    expect(module).toContain(`Token<"color", ValueByKind["color"]>`);
    expect(module).not.toContain("Starts as");
  });

  /**
   * A project that held `tokens` and now holds `needs` still had the stylesheet the first run wrote,
   * and the build plugin imports it beside every file with a block — the package's `:root` again, the
   * fault this exists to remove.
   */
  test("removes the stylesheet an earlier run wrote", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    expect(existsSync(join(project, "css-system", "tokens.css"))).toBe(true);

    write("ramonda.css.ts", NEEDS);
    writeGenerated(project, ts);
    expect(existsSync(join(project, "css-system", "tokens.css"))).toBe(false);
  });

  test("keeps a stylesheet it did not write", () => {
    write("css-system/tokens.css", ":root { --mine: 1; }\n");
    write("ramonda.css.ts", NEEDS);
    writeGenerated(project, ts);
    expect(readFileSync(join(project, "css-system", "tokens.css"), "utf8")).toBe(":root { --mine: 1; }\n");
  });
});

describe("a block in a package", () => {
  const JSX = `declare namespace JSX {
  interface IntrinsicElements { div: { className?: string } }
  interface Element { readonly _brand: unique symbol }
}
`;

  const checked = (block: string) => {
    write("src/jsx.d.ts", JSX);
    write(
      "src/ramonda.css.ts",
      NEEDS.replace(`"@ramonda/css/config"`, JSON.stringify(join(PACKAGE, "dist", "config.js"))),
    );
    write("src/Card.tsx", `export const Card = () => <div className={@@( ${block} )} />;\n`);
    write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          jsx: "preserve",
          types: [],
          skipLibCheck: true,
          paths: { "@ramonda/css/properties": [join(PACKAGE, "src", "properties.ts")] },
        },
        include: ["src"],
      }),
    );
    // What a build or `ramonda-css codegen` does first: without it there are no `$` types to read.
    writeGenerated(join(project, "src"), ts);
    return checkProject(join(project, "tsconfig.json")).findings.map((one) => `${one.code}: ${one.message}`);
  };

  test("reads a needed token as a token", () => {
    expect(checked("background: $color.surface; padding: $space.gutter;")).toEqual([]);
  });

  test("checks its kind as an app's token is checked", () => {
    const [only, ...rest] = checked("padding: $color.surface;");
    expect(rest).toEqual([]);
    expect(only).toMatch(/^2322: Type 'Token<"color", CssColor>' is not assignable/);
  });

  test("and a name it does not need is unknown", () => {
    expect(checked("background: $color.brand;")).toEqual([
      "unknown-token: `$color.brand` is not a token this project declares.",
    ]);
  });
});
