import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, expect, test } from "vitest";
import { checkProject } from "../adapters/check";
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
function monorepo(block: string): string {
  write(
    "app/ramonda.css.ts",
    `import { kind } from ${CONFIG};\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
  );
  write("app/src/jsx.d.ts", JSX);
  write("app/src/main.tsx", `import { Card } from "../../packages/league/src/Card";\nexport const app = <Card />;\n`);
  write(
    "packages/league/ramonda.css.ts",
    `import { kind } from ${CONFIG};\nexport default { needs: { $color: kind("color", ["surface"]) } };\n`,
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
      },
      include: ["src"],
    }),
  );
  // What a build or `ramonda-css codegen` does first, in each: without it there are no `$` types.
  writeGenerated(join(root, "app"), ts);
  writeGenerated(join(root, "packages", "league"), ts);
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
