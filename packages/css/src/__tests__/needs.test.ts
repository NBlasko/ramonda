import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { checkProject } from "../adapters/check";
import { configReader, readConfig } from "../config/config";
import { isTokenDeclaration, kind } from "../config/declared";
import { unknownMessage } from "../compiler/declaredSet";
import { generate } from "../config/codegen";
import { propertiesFor, variablesSheetFor, writeGenerated } from "../config/generate";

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
    $layer: kind("integer", ["modal"]),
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

  /**
   * An app's object holding `value` is ONE token in its long form, so no app could declare a need with
   * `value` anywhere in its path — the last segment included (review round 4).
   */
  test.each([["value.main"], ["brand.value"], ["value"]])("refuses %s, which no app could declare", (name) => {
    expect(() => kind("color", [name])).toThrow("no app could declare this");
  });

  /** And `range` is not reserved: an app writes `{ range: { x: "#fff" } }` and declares `range.x`. */
  test("needs `range.x`, which an app can declare", () => {
    expect(isTokenDeclaration(kind("color", ["range.x"]).range.x)).toBe(true);
    expect(isTokenDeclaration((kind("color", { range: { x: "#fff" } }) as { range: { x: unknown } }).range.x)).toBe(
      true,
    );
  });

  /** `"__proto__":` in the generated module would set a prototype, so it is refused on both sides. */
  test("refuses `__proto__`, in a need and in an app's token", () => {
    expect(() => kind("color", ["__proto__.main"])).toThrow("`__proto__` cannot be a token's name");
    expect(() => kind("color", { ["__proto__"]: "#fff" })).toThrow("`__proto__` cannot be a token's name");
    expect(({} as Record<string, unknown>).main).toBeUndefined();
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
    expect(Object.keys(config.needs ?? {})).toEqual(["$color", "$space", "$layer"]);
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

describe("an app's token", () => {
  /**
   * A token in `tokens` has a value. One without — `{ value: process.env.BRAND }` with the variable
   * unset — was taken for a package's need, and the app lost its whole stylesheet.
   */
  test("without a value is refused, and the stylesheet is never dropped for it", () => {
    expect(() => kind("color", { brand: { value: undefined as never, range: "any" }, surface: "#fff" })).toThrow(
      "`brand` has no value",
    );
  });

  /** A token as the long form's value is not a group: said as what it is (review round 5). */
  test("a token as a long form's value is told why", () => {
    expect(() => kind("color", { a: { value: kind("color", { value: "#fff" } as never) } } as never)).toThrow(
      "`a.value` is a token made by `kind`",
    );
  });

  /** Keys beside `value` were dropped without a word (review round 8). */
  test("a long form with other keys beside `value` is refused", () => {
    expect(() => kind("color", { main: "#fff", value: "#000" })).toThrow("so `main` beside it would be lost");
  });

  /** And its first token replaces it, rather than being refused as somebody's file (review round 9). */
  test("a first token replaces the empty sheet an older version wrote", () => {
    write("css-system/tokens.css", "");
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    expect(readFileSync(join(project, "css-system", "tokens.css"), "utf8")).toContain("--color-surface");
  });

  /**
   * An empty module an older version wrote for `properties: {}` is never imported (round 13) — and
   * never removed, since under `outDir: "src"` an empty `index.ts` is a package's entry (round 14).
   */
  test("an empty file at a generated name is not imported, and not removed", () => {
    write("ramonda.css.ts", `export default { outDir: "src", unknownCustomProperties: false };\n`);
    write("src/index.ts", "");
    write("src/variables.css", "");
    expect(propertiesFor(join(project, "src", "Card.tsx"))).toBeUndefined();

    expect(writeGenerated(project, ts).files).toEqual([]);
    expect(existsSync(join(project, "src", "index.ts"))).toBe(true);
    expect(existsSync(join(project, "src", "variables.css"))).toBe(true);
  });

  /** And never written over: an empty `src/index.ts` is a package's entry (review round 15). */
  test("an empty index.ts at a generated name is refused, as any file codegen did not write", () => {
    write("ramonda.css.ts", NEEDS.replace("export default {", 'export default {\n  outDir: "src",'));
    write("src/index.ts", "");
    expect(() => writeGenerated(project, ts)).toThrow("was not written by this package");
    expect(readFileSync(join(project, "src", "index.ts"), "utf8")).toBe("");
  });

  /** An unreadable folder is "not there", not an EACCES out of the editor (review round 18). */
  test.skipIf(process.getuid?.() === 0)(
    "a generated folder nobody may read imports nothing, and nothing throws",
    () => {
      write(
        "ramonda.css.ts",
        `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
      );
      writeGenerated(project, ts);
      chmodSync(join(project, "css-system"), 0o000);
      try {
        const block = join(project, "src", "Card.tsx");
        expect(propertiesFor(block)).toBeUndefined();
        expect(variablesSheetFor(block, configReader(ts), project)).toBeUndefined();
      } finally {
        chmodSync(join(project, "css-system"), 0o755);
      }
    },
  );

  /**
   * In `css-system`, a folder codegen owns, an empty module an older version wrote is codegen's: the
   * first token replaces it, and a config with nothing removes it (review round 19).
   */
  test("an empty module in css-system is replaced by the first token, and removed when nothing is left", () => {
    write("ramonda.css.ts", `export default { properties: {} };\n`);
    write("css-system/index.ts", "");
    expect(writeGenerated(project, ts, { write: false }).files).toEqual([
      { path: join(project, "css-system", "index.ts"), changed: true, removed: true },
    ]);

    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { a: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    expect(readFileSync(join(project, "css-system", "index.ts"), "utf8")).toContain("$color");
  });

  /** An older version wrote an empty sheet for a config with no tokens: nothing to import (round 8). */
  test("an empty sheet is not imported", () => {
    write("ramonda.css.ts", `export default { properties: { "<color>": { hardcoded: false } } };\n`);
    write("css-system/tokens.css", "");
    expect(variablesSheetFor(join(project, "src", "Card.tsx"), configReader(ts), project)).toBeUndefined();
  });

  /** A group called `value` is the cause, not a missing value: the message names it (review round 4). */
  test("a group called `value` is told why", () => {
    expect(() => kind("color", { value: { main: "#fff" } } as never)).toThrow(
      "`value` is a group, and a key called `value` makes the object holding it ONE token",
    );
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
    // Fixed: a package reads the app's token and never sets it, so `toStyle` refuses it as it refuses
    // an app's fixed one (review round 1: `range: "any"` let a package override the app silently).
    expect(module).toContain(`Token<"color", SetByTheApp<ValueByKind["color"]>>`);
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

  test("removes it even when the package needs no names yet", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    write("ramonda.css.ts", `export default { needs: {} };\n`);
    writeGenerated(project, ts);
    expect(existsSync(join(project, "css-system", "tokens.css"))).toBe(false);
  });

  /** `ramonda-css codegen --check` writes nothing: a committed stale sheet must still read as a change. */
  test("a check that writes nothing reports the stale stylesheet", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    write("ramonda.css.ts", NEEDS);
    writeGenerated(project, ts);
    // The sheet put back, as a commit that missed its deletion would have it.
    write("css-system/tokens.css", "/* Generated by @ramonda/css from ramonda.css.ts. Do not edit. */\n:root {}\n");

    const result = writeGenerated(project, ts, { write: false });
    expect(result.files.filter((one) => one.changed).map((one) => one.path)).toEqual([
      join(project, "css-system", "tokens.css"),
    ]);
    expect(existsSync(join(project, "css-system", "tokens.css"))).toBe(true);
  });

  /**
   * A name an object already has is a key like any other: an app declares `constructor` as an own key,
   * so a package may need it — and codegen's walk once wrote it onto `Object` instead (round 2).
   */
  test("a token called `constructor` or `valueOf` is written as one", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { needs: { $color: kind("color", ["constructor", "primary.valueOf"]) } };\n`,
    );
    writeGenerated(project, ts);
    const module = readFileSync(join(project, "css-system", "index.ts"), "utf8");
    expect(module).toContain(`"constructor": "var(--color-constructor)"`);
    expect(module).toContain(`"valueOf": "var(--color-primary-valueOf)"`);
    expect(Object.hasOwn(Object, "primary")).toBe(false);
  });

  /** Removing is stricter than overwriting: a file that only MENTIONS the package is somebody's (round 4). */
  test("a hand-written file that mentions the package is never removed", () => {
    write("ramonda.css.ts", `export default { needs: {} };\n`);
    write("css-system/index.ts", `export { kind } from "@ramonda/css";\n`);
    write("css-system/tokens.css", `/* themed for @ramonda/css */\n:root {}\n`);

    expect(writeGenerated(project, ts).files).toEqual([]);
    expect(existsSync(join(project, "css-system", "index.ts"))).toBe(true);
    expect(existsSync(join(project, "css-system", "tokens.css"))).toBe(true);
  });

  /** An app that dropped its `tokens` kept its old `:root` imported beside every block (round 4). */
  test("a config that declares nothing any more removes the pair it wrote", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    write("ramonda.css.ts", `export default {};\n`);

    expect(
      writeGenerated(project, ts, { write: false })
        .files.map((one) => one.path)
        .sort(),
    ).toEqual([join(project, "css-system", "index.ts"), join(project, "css-system", "tokens.css")].sort());
    writeGenerated(project, ts);
    expect(existsSync(join(project, "css-system", "tokens.css"))).toBe(false);
    expect(existsSync(join(project, "css-system", "index.ts"))).toBe(false);
  });

  /** The sheet's name before tokens were called tokens: `--check` reports it too (round 4). */
  test("a check reports the old `variables.css`", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    write("css-system/variables.css", "/* Generated by @ramonda/css from ramonda.css.ts. Do not edit. */\n:root {}\n");

    expect(writeGenerated(project, ts, { write: false }).files.filter((one) => one.changed)).toEqual([
      { path: join(project, "css-system", "variables.css"), changed: true, removed: true },
    ]);
  });

  /**
   * A package that moved to `needs` without running codegen there still has its old sheet, and the
   * app's build imported it beside every one of its blocks (review round 5). Asked of the config.
   */
  test("a package's leftover sheet is never imported by a build", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    const block = join(project, "src", "Card.tsx");
    expect(variablesSheetFor(block, configReader(ts), project)).toBe(join(project, "css-system", "tokens.css"));

    write("ramonda.css.ts", NEEDS);
    expect(variablesSheetFor(block, configReader(ts), project)).toBeUndefined();
  });

  /**
   * A package's blocks read the APP's tokens, so they import the app's sheet. With none, an app whose
   * every block lives in a package loaded no tokens anywhere and rendered unthemed (review round 6).
   */
  test("a package's block imports the sheet of the app being built", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    write("packages/league/ramonda.css.ts", NEEDS);
    // Left from before the package moved to `needs`: never the one imported.
    write("packages/league/css-system/tokens.css", "/* Generated by @ramonda/css */\n:root {}\n");
    const block = join(project, "packages", "league", "src", "Card.tsx");

    expect(variablesSheetFor(block, configReader(ts), project)).toBe(join(project, "css-system", "tokens.css"));
    // Vite's `root` may be relative: the sheet is still an absolute path, never a bare specifier (round 7).
    const cwd = process.cwd();
    process.chdir(dirname(project));
    try {
      expect(variablesSheetFor(block, configReader(ts), basename(project))).toBe(
        join(realpathSync(project), "css-system", "tokens.css"),
      );
    } finally {
      process.chdir(cwd);
    }
    // No app found from where the build runs: nothing is imported, and it is said once (review round 9).
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Outside the project: from inside, the walk up finds the app, which is what it is for.
      const nowhere = mkdtempSync(join(tmpdir(), "ramonda-no-app-"));
      expect(variablesSheetFor(block, configReader(ts), nowhere)).toBeUndefined();
      expect(variablesSheetFor(block, configReader(ts), nowhere)).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("no app's `ramonda.css.ts`");

      // Found, with nothing to import — an app with only `properties` — is said too (review round 18).
      const bare = mkdtempSync(join(tmpdir(), "ramonda-bare-app-"));
      writeFileSync(
        join(bare, "ramonda.css.ts"),
        `export default { properties: { "<color>": { hardcoded: false } } };\n`,
      );
      expect(variablesSheetFor(block, configReader(ts), bare)).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(2);
      expect(String(warn.mock.calls[1]?.[0])).toContain("has no generated `tokens.css`");
      rmSync(bare, { recursive: true, force: true });
      rmSync(nowhere, { recursive: true, force: true });
    } finally {
      warn.mockRestore();
    }
    // Built on its own, a package has no app: nothing is imported.
    expect(variablesSheetFor(block, configReader(ts), join(project, "packages", "league"))).toBeUndefined();
  });

  /** An editor that cached "it exists" imported a removed module until a restart (review round 11). */
  test("a module codegen removed is no longer imported, with no cache to clear", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    const block = join(project, "src", "Card.tsx");
    expect(propertiesFor(block)).toBe("../css-system/index");

    write("ramonda.css.ts", `export default { needs: {} };\n`);
    writeGenerated(project, ts);
    expect(propertiesFor(block)).toBeUndefined();
  });

  /** `properties: {}` constrains nothing, and wrote an empty module (review round 6). */
  test("a config whose rules constrain nothing writes nothing", () => {
    write("ramonda.css.ts", `export default { properties: {} };\n`);
    expect(writeGenerated(project, ts).files).toEqual([]);
    expect(existsSync(join(project, "css-system", "index.ts"))).toBe(false);
  });

  /** A sheet with nothing to set was imported beside every block, and never cleaned up (round 5). */
  test("a config with rules and no tokens writes no stylesheet", () => {
    write("ramonda.css.ts", `export default { properties: { "<color>": { hardcoded: false } } };\n`);
    expect(writeGenerated(project, ts).files.map((one) => one.path)).toEqual([join(project, "css-system", "index.ts")]);
    expect(existsSync(join(project, "css-system", "tokens.css"))).toBe(false);
  });

  /** Package or not is the config's answer, passed in — not guessed from the leaves (round 5). */
  test("generate keeps an app's tokens unless it is told it is a package", () => {
    const mixed = { $c: kind("color", ["a"]), $s: kind("length", { b: "1px" }) };
    expect(generate(mixed).css).toContain("--s-b: 1px");
    expect(generate(mixed, undefined, undefined, true).css).toBe("");
  });

  /** A need has no value, so a package is not told to put a design value in it (review round 5). */
  test("an unknown custom property in a package is told to name the app's token", () => {
    const said = unknownMessage("--brand", { needs: {} });
    expect(said).toContain("Name the app's token in `needs`");
    expect(said).not.toContain("design value");
    // A sentence of its own, so `@@property` is not read as going in `needs` (review round 9).
    expect(said).toContain('`kind("…", ["name"])`. Or put a value from code in `@@property( … )`');
  });

  /** A package never sets a need, so a name it SETS is not sent there (review round 6). */
  test("a custom property a package sets is not told to go in `needs`", () => {
    const said = unknownMessage("--brand", { needs: {}, unknownCustomProperties: "same-block" }, "set");
    expect(said).not.toContain("`needs`");
    expect(said).toContain("`@@property( … )`");
  });

  /** Two needs that spell one custom property are refused, as two app tokens are (review round 2). */
  test("two names that spell one custom property stop the run, and nothing is removed", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { needs: { $color: kind("color", ["a-b.c", "a.b-c"]) } };\n`,
    );
    expect(() => writeGenerated(project, ts)).toThrow("two tokens spell one custom property");
    // A run that fails removes nothing.
    expect(existsSync(join(project, "css-system", "tokens.css"))).toBe(true);
  });

  /** A module left from `tokens` typed `$color.surface` the checker calls unknown (review round 2). */
  test("with no names left, the old module goes too", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    write("ramonda.css.ts", `export default { needs: {} };\n`);
    const result = writeGenerated(project, ts);
    expect(existsSync(join(project, "css-system", "index.ts"))).toBe(false);
    expect(result.files.map((one) => one.path).sort()).toEqual(
      [join(project, "css-system", "index.ts"), join(project, "css-system", "tokens.css")].sort(),
    );
  });

  /** Removed only once the new module is written: a run that fails removes nothing (review round 3). */
  test("a run that fails on the module keeps the old stylesheet", () => {
    write(
      "ramonda.css.ts",
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    writeGenerated(project, ts);
    write("css-system/index.ts", "export const mine = 1;\n");
    write("ramonda.css.ts", NEEDS);

    expect(() => writeGenerated(project, ts)).toThrow("was not written by this package");
    expect(existsSync(join(project, "css-system", "tokens.css"))).toBe(true);
  });

  /**
   * A group holding a token CALLED `name` was taken for a token itself, and written as
   * `var([object Object])` — on main for an app's `tokens`, and easy to reach with a list.
   */
  test.each([
    ["a package's needs", `needs: { $font: kind("length", ["main.name", "main.size"]) }`],
    ["an app's tokens", `tokens: { $font: kind("length", { main: { name: "1px", size: "2px" } }) }`],
  ])("a token called `name` is a token in %s", (_what, body) => {
    write("ramonda.css.ts", `import { kind } from "@ramonda/css/config";\nexport default { ${body} };\n`);
    writeGenerated(project, ts);
    const module = readFileSync(join(project, "css-system", "index.ts"), "utf8");
    expect(module).toContain(`"var(--font-main-name)"`);
    expect(module).toContain(`"var(--font-main-size)"`);
    expect(module).not.toContain("[object Object]");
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

  const checked = (block: string, properties = "") => {
    write("src/jsx.d.ts", JSX);
    write(
      "src/ramonda.css.ts",
      NEEDS.replace(`"@ramonda/css/config"`, JSON.stringify(join(PACKAGE, "dist", "config.js"))).replace(
        "  needs: {",
        `  ${properties}\n  needs: {`,
      ),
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

  /** A need's value is the app's: a row narrowed to `px` took no need at all (review round 8). */
  test("a need goes into a property narrowed by units", () => {
    expect(checked("padding: $space.gutter;", 'properties: { padding: { units: ["px"] } },')).toEqual([]);
  });

  /** A name under a listed need would be refused as "a token and a group": said, not advised (round 10). */
  test("a name under a need is told the need holds no names", () => {
    expect(checked("background: $color.surface.x;")).toEqual([
      expect.stringContaining("`$color.surface` is one token in `needs`, and a token holds no names."),
    ]);
  });

  /** And into a closed list of values — the other slot that gave a token a range (review round 12). */
  test("a need goes into a property with a closed list of values", () => {
    expect(checked("z-index: $layer.modal;", 'properties: { "z-index": { values: [1, 10, 100] } },')).toEqual([]);
  });

  /** In a package, the advice names the group, and a group that is one token is said as the limit. */
  test("an unknown token's advice names the group", () => {
    expect(checked("margin: $size.md;")).toEqual([
      expect.stringContaining('list it in `needs`: $size: kind("…", ["md"])'),
    ]);
  });

  test("checks its kind as an app's token is checked", () => {
    const [only, ...rest] = checked("padding: $color.surface;");
    expect(rest).toEqual([]);
    expect(only).toMatch(/^2322: Type 'Token<"color", SetByTheApp<CssColor>>' is not assignable/);
  });

  test("never sets one: the app's value is the app's", () => {
    const [only, ...rest] = checked("--color-surface: red;");
    expect(rest).toEqual([]);
    expect(only).toMatch(/^token-set-against-its-declaration: `\$color.surface` is a token this package needs/);
  });

  test("and a name it does not need is unknown", () => {
    expect(checked("background: $color.brand;")).toEqual([
      // The way out for a package is its own list (review round 7).
      // The group is already listed: add the name to it, not a second `$color` (review round 9).
      'unknown-token: `$color.brand` is not a token this project declares. If the app declares it, add "brand" to the `$color` list in `needs`.',
    ]);
  });
});
