import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, expect, test } from "vitest";
import { checkProject, overlaying } from "../adapters/check";
import { writeGenerated } from "../config/generate";

/**
 * The app's type check, over a block that lives in a workspace package it imports (DESIGN.md, "A
 * block in a package", step 2).
 *
 * Measured 2026-12-11: the check overlaid only the files its `tsconfig` includes, so the package's
 * file reached the program by import and was read raw — `TS1005` at the `@@(`, while the package's own
 * check passed. Each such file is compiled now, with ITS config: the package's `needs`.
 */

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONFIG = JSON.stringify(join(PACKAGE, "dist", "config.js"));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ramonda-package-check-"));
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (name: string, text: string) => {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
};

const JSX = `declare namespace JSX {
  interface IntrinsicElements { div: { className?: string } }
  interface Element { readonly _brand: unique symbol }
}
`;

/** An app that imports one component from `packages/league`, whose block is `block`. */
function monorepo(block: string, how: { generate?: boolean; through?: "path" | "node_modules" } = {}): string {
  write(
    "app/ramonda.css.ts",
    `import { kind } from ${CONFIG};\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
  );
  write("app/src/jsx.d.ts", JSX);
  write(
    "app/src/main.tsx",
    how.through === "node_modules"
      ? `import { Card } from "@league/ui/src/Card";\nexport const app = <Card />;\n`
      : `import { Card } from "../../packages/league/src/Card";\nexport const app = <Card />;\n`,
  );
  if (how.through === "node_modules") {
    mkdirSync(join(root, "app", "node_modules", "@league"), { recursive: true });
    symlinkSync(join(root, "packages", "league"), join(root, "app", "node_modules", "@league", "ui"));
  }
  write(
    "packages/league/ramonda.css.ts",
    `import { kind } from ${CONFIG};\nexport default { needs: { $color: kind("color", ["surface"]), $space: kind("length", ["gap"]) } };\n`,
  );
  write("packages/league/src/Card.tsx", `export const Card = () => <div className={@@( ${block} )} />;\n`);
  write(
    "app/tsconfig.json",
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
        ...(how.through === "node_modules" ? { preserveSymlinks: true } : {}),
      },
      include: ["src"],
    }),
  );
  // What a build or `ramonda-css codegen` does first, in each: without it there are no `$` types.
  writeGenerated(join(root, "app"), ts);
  if (how.generate !== false) writeGenerated(join(root, "packages", "league"), ts);
  return join(root, "app", "tsconfig.json");
}

const findings = (tsconfig: string) =>
  checkProject(tsconfig).findings.map((one) => `${one.file.slice(root.length + 1)} ${one.code}: ${one.message}`);

test("a package's block the app imports is compiled, not read raw", () => {
  expect(findings(monorepo("background: $color.surface;"))).toEqual([]);
});

test("and checked with the package's own config: a need of the wrong kind is reported, in the package", () => {
  const [only, ...rest] = findings(monorepo("padding: $color.surface;"));
  expect(rest).toEqual([]);
  expect(only).toMatch(/^packages\/league\/src\/Card\.tsx 2322: Type 'Token<"color", SetByTheApp<CssColor>>'/);
});

/**
 * A file reached through `node_modules` — a workspace package with `preserveSymlinks`, or one that
 * ships source — is compiled too, as the editor and `ramonda-check` compile it (review round 1).
 */
test("a package's block reached through node_modules is compiled too, with the PACKAGE's config", () => {
  // `$space` is a need of the package's and the app has no such token: the app's config refuses it.
  expect(findings(monorepo("padding: $space.gap;", { through: "node_modules" }))).toEqual([]);
});

/**
 * The package's generated module is made by the check's own codegen, not assumed: without it a need
 * of the wrong kind read as "declare your tokens" (review round 1).
 */
test("the check runs codegen for the package it reaches", () => {
  const tsconfig = monorepo("padding: $color.surface;", { generate: false });
  const [only, ...rest] = checkProject(tsconfig, {
    generate: (directory) => writeGenerated(directory, ts),
  }).findings.map((one) => `${one.code}: ${one.message}`);
  expect(rest).toEqual([]);
  expect(only).toMatch(/^2322: Type 'Token<"color", SetByTheApp<CssColor>>'/);
  expect(readFileSync(join(root, "packages", "league", "css-system", "index.ts"), "utf8")).toContain("$color");
});

/**
 * A second program — after a reached file is overlaid — parses only what changed: the host hands back
 * the SAME source file for a name whose text did not change, which is what lets `oldProgram` reuse it.
 * Made fresh each call, every lib file was parsed again (review round 1).
 */
test("the host hands back one source file per unchanged file", () => {
  const tsconfig = monorepo("background: $color.surface;");
  const parsed = ts.getParsedCommandLineOfConfigFile(
    tsconfig,
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  );
  const host = overlaying(parsed!, new Map());
  const name = join(root, "app", "src", "main.tsx");
  const first = host.getSourceFile(name, ts.ScriptTarget.ES2022);
  expect(first).toBeDefined();
  expect(host.getSourceFile(name, ts.ScriptTarget.ES2022)).toBe(first);
});

/**
 * A module the first program loaded, rewritten by codegen before the second, is read again: the host
 * keyed it on "the disk" and handed the old one back (review round 2).
 */
test("a module codegen rewrites during the check is read again", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  // Stale: generated from a config that did not need `$space` yet.
  const config = join(root, "packages", "league", "ramonda.css.ts");
  const needs = readFileSync(config, "utf8");
  writeFileSync(config, needs.replace(', $space: kind("length", ["gap"])', ""));
  writeGenerated(join(root, "packages", "league"), ts);
  writeFileSync(config, needs);
  // A file without a block that loads the module in the FIRST program, before the block is reached.
  write("packages/league/src/types.ts", `import "../css-system";\nexport {};\n`);
  write(
    "app/src/main.tsx",
    `import "../../packages/league/src/types";\nimport { Card } from "../../packages/league/src/Card";\nexport const app = <Card />;\n`,
  );
  const found = checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) }).findings;
  expect(found.map((one) => `${one.code}: ${one.message}`)).toEqual([]);
});

/**
 * A caller that writes nothing — the MCP's check — is told when a reached package's generated module
 * is not what its config says, rather than checking against it in silence (review round 2).
 */
test("a check that writes nothing says when a reached package's module is stale", () => {
  const found = checkProject(monorepo("padding: $space.gap;", { generate: false })).findings;
  const stale = found.filter((one) => one.code === "generated-module-stale");
  expect(stale.map((one) => one.file)).toEqual([join(root, "packages", "league", "ramonda.css.ts")]);
});
