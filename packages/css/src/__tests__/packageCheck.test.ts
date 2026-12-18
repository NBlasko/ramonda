import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { checkProject, isFileSystemError, overlaying } from "../adapters/check";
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
  // A repository, as a real monorepo is: codegen writes only inside the one the tsconfig is in.
  mkdirSync(join(root, ".git"), { recursive: true });
  write(
    "app/ramonda.css.ts",
    `import { kind } from ${CONFIG};\nexport default { tokens: { $color: kind("color", { surface: "#fff" }), $space: kind("length", { gap: "8px" }) } };\n`,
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
 * A block in a file under `node_modules` is not compiled with the app's config — a dependency's own
 * config cannot be found from there — and is said once, by name, in place of seven syntax errors
 * (review round 3). Both shapes: a workspace package through a symlink with `preserveSymlinks`, and
 * a published package that ships source.
 */
test("a block in a file under node_modules is one finding, not the app's rules and not seven syntax errors", () => {
  const linked = checkProject(monorepo("padding: $space.gap;", { through: "node_modules" })).findings;
  // Said on the tsconfig (round 5), naming the file.
  expect(linked.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`)).toEqual([
    "block-in-a-dependency app/tsconfig.json",
  ]);
  expect(linked[0]?.message).toContain("app/node_modules/@league/ui/src/Card.tsx");

  write(
    "app/node_modules/dep/src/Badge.tsx",
    `export const Badge = () => <div className={@@( padding: $space.gap; )} />;\n`,
  );
  write("app/src/main.tsx", `import { Badge } from "dep/src/Badge";\nexport const app = <Badge />;\n`);
  const published = checkProject(join(root, "app", "tsconfig.json")).findings;
  expect(published.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`)).toEqual([
    "block-in-a-dependency app/tsconfig.json",
  ]);
  expect(published[0]?.message).toContain("app/node_modules/dep/src/Badge.tsx");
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
 * A caller that writes nothing — the MCP's check — is told when a reached package's generated module
 * is not what its config says, rather than checking against it in silence (review round 2).
 */
test("a check that writes nothing says when a reached package's module is stale", () => {
  const found = checkProject(monorepo("padding: $space.gap;", { generate: false })).findings;
  const stale = found.filter((one) => one.code === "generated-module-stale");
  // On the tsconfig, so a caller keeping only the files it asked about still keeps it (review round 3).
  expect(stale.map((one) => one.file)).toEqual([join(root, "app", "tsconfig.json")]);
  expect(stale[0]?.message).toContain(join(root, "packages", "league", "ramonda.css.ts"));
});

/** A config codegen cannot write from is a word about the package, not a crash of the app's check. */
test("a reached package codegen refuses is a finding, not a throw", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  write("packages/league/css-system/index.ts", "export const mine = 1;\n");
  const stale = checkProject(tsconfig).findings.filter((one) => one.code === "package-codegen-refused");
  expect(stale).toHaveLength(1);
  expect(stale[0]?.message).toContain("was not written by this package");
});

/** A dependency's block that even the tolerant reader refuses is still the one finding, not a crash (round 4). */
test("a dependency's block the reader refuses is the one finding, not a crash", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write(
    "app/node_modules/dep/src/Badge.tsx",
    "export const Badge = () => <div className={@@( padding: 1px\u0000; )} />;\n",
  );
  write("app/src/main.tsx", `import { Badge } from "dep/src/Badge";\nexport const app = <Badge />;\n`);
  const found = checkProject(tsconfig).findings;
  expect(found.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`)).toEqual([
    "block-in-a-dependency app/tsconfig.json",
  ]);
  expect(found[0]?.message).toContain("app/node_modules/dep/src/Badge.tsx");
});

/** Codegen a reached package refuses is a finding with a writing caller too — the CLI's (round 4). */
test("a reached package codegen refuses is a finding when the check writes, too", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  write("packages/league/css-system/index.ts", "export const mine = 1;\n");
  const found = checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) }).findings;
  const refused = found.filter((one) => one.code === "package-codegen-refused");
  expect(refused).toHaveLength(1);
  expect(refused[0]?.message).toContain("was not written by this package");
});

/** Said on the tsconfig, so a caller that keeps only the files it asked about keeps it (round 5). */
test("a dependency's block is said on the tsconfig", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write("app/node_modules/dep/src/Badge.tsx", "export const Badge = () => <div className={@@( padding: 1px; )} />;\n");
  write("app/src/main.tsx", `import { Badge } from "dep/src/Badge";\nexport const app = <Badge />;\n`);
  const found = checkProject(tsconfig).findings.filter((one) => one.code === "block-in-a-dependency");
  expect(found.map((one) => one.file)).toEqual([tsconfig]);
  expect(found[0]?.message).toContain("Badge.tsx");
});

/** A reached package whose config cannot be read is one finding; the app's own findings still come (round 5). */
test("a reached package with a broken config is one finding, not a crash", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write("packages/league/ramonda.css.ts", "export default { tokens: {}, needs: {} };\n");
  write("app/src/Own.tsx", "export const own: number = 'not a number';\n");
  for (const generate of [undefined, (directory: string) => writeGenerated(directory, ts)]) {
    const found = checkProject(tsconfig, { generate }).findings;
    expect(found.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`)).toEqual([
      "package-codegen-refused app/tsconfig.json",
      "2322 app/src/Own.tsx",
    ]);
  }
});

/**
 * A broken package's files are skipped by the TYPED rules too: a finding one of them made reached
 * `configFor` and threw the package's error again (review round 6).
 */
test("a broken package's file a typed rule would report is skipped, not a crash", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write("packages/league/ramonda.css.ts", "export default { tokens: {}, needs: {} };\n");
  write(
    "packages/league/src/cast.ts",
    `import type { CssBlock } from "@ramonda/css/properties";\nexport const cast = "r-g-16px" as CssBlock<{ gap?: "8px" }>;\n`,
  );
  write(
    "app/src/main.tsx",
    `import { cast } from "../../packages/league/src/cast";\nimport { Card } from "../../packages/league/src/Card";\nexport const app = <Card />;\nexport { cast };\n`,
  );
  for (const generate of [undefined, (directory: string) => writeGenerated(directory, ts)]) {
    const found = checkProject(tsconfig, { generate }).findings;
    expect(found.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`)).toEqual([
      "package-codegen-refused app/tsconfig.json",
    ]);
  }
});

/**
 * A file the tsconfig NAMES under another project's config is that project's, like a reached one:
 * its codegen refusal is a finding. Only the config beside the tsconfig stops the check (round 6).
 */
test("a named file under another config: its codegen refusal is a finding", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  const json = JSON.parse(readFileSync(tsconfig, "utf8"));
  writeFileSync(tsconfig, JSON.stringify({ ...json, include: ["src", "../packages/league/src"] }));
  write("packages/league/css-system/index.ts", "export const mine = 1;\n");
  const found = checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) }).findings;
  const refused = found.filter((one) => one.code === "package-codegen-refused");
  expect(refused).toHaveLength(1);
  expect(refused[0]?.message).toContain("was not written by this package");
});

/** A broken package's files WITHOUT a block are not judged either: no compiler word about them (round 8). */
test("a broken package's file without a block adds no compiler errors", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  write("packages/league/ramonda.css.ts", "export default { tokens: {}, needs: {} };\n");
  write(
    "packages/league/src/gap.ts",
    `import { $space } from "../css-system";\nexport const gap: string = $space.gap;\n`,
  );
  write("app/src/main.tsx", `import { gap } from "../../packages/league/src/gap";\nexport const app = gap;\n`);
  for (const generate of [undefined, (directory: string) => writeGenerated(directory, ts)]) {
    const found = checkProject(tsconfig, { generate }).findings;
    expect(found.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`)).toEqual([
      "package-codegen-refused app/tsconfig.json",
    ]);
  }
});

/**
 * A package file handed in by NAME — unsaved, through `files`, as the MCP's `check_code` does — is
 * asked about like a reached one: a stale module is said whichever file of the package came first
 * (review round 9).
 */
test("a package file handed in by name still gets the stale word", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  const card = join(root, "packages", "league", "src", "Card.tsx");
  const found = checkProject(tsconfig, { files: { [card]: readFileSync(card, "utf8") } }).findings;
  expect(found.filter((one) => one.code === "generated-module-stale").map((one) => one.file)).toEqual([tsconfig]);
});

/**
 * A broken package the app reaches only through its BUILT declarations is not a crash: the typed rules
 * asked `configFor` about the `.d.ts`, whose config the walk had never seen (review round 10).
 */
test("a broken package reached only through a declaration file is not a crash", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write("packages/league/ramonda.css.ts", "export default { tokens: {}, needs: {} };\n");
  write("packages/league/dist/index.d.ts", "export declare const gap: string;\n");
  write("app/src/main.tsx", `import { gap } from "../../packages/league/dist/index";\nexport const app = gap;\n`);
  // No crash, and no word: these declarations import no generated module (round 18).
  expect(checkProject(tsconfig).findings.map((one) => one.code)).toEqual([]);
});

/** The report's two counts measure one set: a reached package's overlaid file is a checked file (round 11). */
test("the files counted include a reached package's, so styled never exceeds them", () => {
  const report = checkProject(monorepo("padding: $space.gap;"));
  expect({ files: report.files, styled: report.styled }).toEqual({ files: 3, styled: 1 });
});

/**
 * A pass that only ASKED about a package — codegen that changed nothing, or a stale probe that only
 * reads — builds no second program: every import was resolved again for nothing (round 11).
 */
test("an up-to-date package reached without a block builds one program", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write(
    "packages/league/src/gap.ts",
    `import { $space } from "../css-system";\nexport const gap: string = $space.gap;\n`,
  );
  write("app/src/main.tsx", `import { gap } from "../../packages/league/src/gap";\nexport const app = gap;\n`);
  const module = join(root, "packages", "league", "css-system", "index.ts");
  const asked = vi.spyOn(ts.sys, "fileExists");
  try {
    for (const generate of [undefined, (directory: string) => writeGenerated(directory, ts)]) {
      asked.mockClear();
      expect(checkProject(tsconfig, { generate }).findings).toEqual([]);
      expect(asked.mock.calls.filter(([name]) => name === module)).toHaveLength(1);
    }
  } finally {
    asked.mockRestore();
  }
});

/**
 * A check that writes nothing says a stale module for EVERY project it checks against — a package
 * inside a root tsconfig's directory too. Skipped there, the MCP and the CLI gave different verdicts
 * about the same file (review round 12).
 */
test("a stale package under a root tsconfig is said too", () => {
  monorepo("padding: $space.gap;", { generate: false });
  const json = JSON.parse(readFileSync(join(root, "app", "tsconfig.json"), "utf8"));
  write("tsconfig.json", JSON.stringify({ ...json, include: ["app/src", "packages/league/src"] }));
  const found = checkProject(join(root, "tsconfig.json")).findings.map((one) => one.code);
  expect(found).toContain("generated-module-stale");
});

/**
 * A check that writes nothing over an app whose codegen would refuse — a hand-written file at the
 * generated name — reports it and goes on; only a config that cannot be READ stops it (round 13).
 */
test("the app's own codegen refusal is a finding when the check writes nothing", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write("app/css-system/index.ts", "export const mine = 1;\n");
  write("app/src/Own.tsx", "export const own: number = 'not a number';\n");
  const found = checkProject(tsconfig).findings.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`);
  expect(found).toContain("package-codegen-refused app/tsconfig.json");
  expect(found).toContain("2322 app/src/Own.tsx");
});

/**
 * A package whose config READS and only codegen refuses is still checked, as the app is: marked
 * broken, a real fault in its blocks went unsaid (review round 14).
 */
test("a reached package only codegen refuses is still checked", () => {
  const tsconfig = monorepo("padding: 8px; padding: 9px;");
  write("packages/league/css-system/index.ts", "export const mine = 1;\n");
  const found = checkProject(tsconfig).findings.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`);
  expect(found).toContain("package-codegen-refused app/tsconfig.json");
  expect(found.some((one) => one.endsWith("packages/league/src/Card.tsx"))).toBe(true);
});

/** A module checked out with CRLF — Windows, `core.autocrlf` — is not stale (review round 14). */
test("a generated module that differs only in line endings is not stale", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  for (const folder of ["app", "packages/league"]) {
    const module = join(root, folder, "css-system", "index.ts");
    writeFileSync(module, readFileSync(module, "utf8").replace(/\n/g, "\r\n"));
  }
  expect(checkProject(tsconfig).findings.map((one) => one.code)).toEqual([]);
});

/**
 * A package OUTSIDE the app's repository — `npm link`, a `link:` dependency — is somebody else's
 * tree: the check does not write into it, and says its module is stale instead (review round 15).
 */
test("codegen does not write into a package outside the app's repository", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  rmSync(join(root, ".git"), { recursive: true });
  mkdirSync(join(root, "app", ".git"));
  const found = checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) }).findings;
  expect(found.map((one) => one.code)).toContain("generated-module-stale");
  expect(existsSync(join(root, "packages", "league", "css-system", "index.ts"))).toBe(false);
});

/**
 * The app's check writes only its OWN project. A package it reaches is somebody else's: a stale or
 * missing module there is said, with where to run codegen, and nothing is written into the package.
 * Writing needed a line around "ours", and every line drawn missed a real layout (review rounds 15–16).
 */
test("the app's check does not write a package's module; it says it is stale", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  const found = checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) }).findings;
  const stale = found.filter((one) => one.code === "generated-module-stale");
  expect(stale).toHaveLength(1);
  expect(stale[0]?.message).toContain(
    `Run \`ramonda-css codegen\` in ${join(root, "packages", "league")} before the app's check.`,
  );
  expect(existsSync(join(root, "packages", "league", "css-system", "index.ts"))).toBe(false);
});

/** Reached through a file without a block, or only through its declarations — said the same way. */
test("a stale package reached without a block, or through its declarations, is said", () => {
  for (const [file, text, from] of [
    ["src/gap.ts", `import { $space } from "../css-system";\nexport const gap: string = $space.gap;\n`, "src/gap"],
    ["dist/index.d.ts", `export type { } from "../css-system";\nexport declare const gap: string;\n`, "dist/index"],
  ]) {
    const tsconfig = monorepo("padding: $space.gap;", { generate: false });
    write(`packages/league/${file}`, text);
    write("app/src/main.tsx", `import { gap } from "../../packages/league/${from}";\nexport const app = gap;\n`);
    for (const generate of [undefined, (directory: string) => writeGenerated(directory, ts)]) {
      expect(checkProject(tsconfig, { generate }).findings.map((one) => one.code)).toContain("generated-module-stale");
    }
  }
});

/**
 * Only an errno is the filesystem's — `EACCES`, `EDQUOT`, `ENAMETOOLONG` (round 12). Node's own
 * argument errors carry a code too, and a bug of ours must crash, not read as a package's fault (round 10).
 */
test("only an errno is the filesystem's", () => {
  const coded = (code: string) => Object.assign(new Error(code), { code });
  for (const code of ["EACCES", "EDQUOT", "ENAMETOOLONG", "EROFS"]) expect(isFileSystemError(coded(code))).toBe(true);
  for (const code of ["ERR_INVALID_ARG_TYPE", "ERR_MODULE_NOT_FOUND"])
    expect(isFileSystemError(coded(code))).toBe(false);
  expect(isFileSystemError(new Error("no code"))).toBe(false);
});

/**
 * A package whose module is THERE is not called stale for differing from the app's codegen: a
 * package on another `@ramonda/css` writes another text, and running codegen there writes it again —
 * a loop. Only a MISSING module is said, which no version changes (review round 17).
 */
test("a package's module written by another version is not stale", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  const module = join(root, "packages", "league", "css-system", "index.ts");
  writeFileSync(module, `${readFileSync(module, "utf8")}// written by another release\n`);
  expect(checkProject(tsconfig).findings.map((one) => one.code)).toEqual([]);
});

/**
 * A package the app reaches only for something unstyled — a helper, no block, no generated module
 * imported — is not asked about: its module is none of this check's business (review round 17).
 */
test("a package reached only for an unstyled helper is not asked about", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  write("packages/league/src/format.ts", "export const format = (n: number): string => n.toFixed(2);\n");
  write(
    "app/src/main.tsx",
    `import { format } from "../../packages/league/src/format";\nexport const app = format(1);\n`,
  );
  expect(checkProject(tsconfig).findings.map((one) => one.code)).toEqual([]);
});

/** A broken package the app takes only an unstyled helper from is skipped without a word (round 18). */
test("a broken package reached only for an unstyled helper says nothing", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write("packages/league/ramonda.css.ts", "export default { tokens: {}, needs: {} };\n");
  write("packages/league/src/format.ts", "export const format = (n: number): string => n.toFixed(2);\n");
  write(
    "app/src/main.tsx",
    `import { format } from "../../packages/league/src/format";\nexport const app = format(1);\n`,
  );
  expect(checkProject(tsconfig).findings.map((one) => one.code)).toEqual([]);
});

/**
 * A broken package's block file, read raw, does not leak errors to the APP's import site. Review
 * round 18 expected `@@(` to break the export; measured, TypeScript's recovery keeps the types and this
 * passed before any change. Kept as the pin.
 */
test("a broken package's block still exports its type to the app", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write("packages/league/ramonda.css.ts", "export default { tokens: {}, needs: {} };\n");
  write("packages/league/src/look.ts", "export const look = @@( padding: 8px; );\nexport const size: number = 1;\n");
  write(
    "app/src/main.tsx",
    `import { look, size } from "../../packages/league/src/look";\nexport const app: number = size;\nexport { look };\n`,
  );
  expect(checkProject(tsconfig).findings.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`)).toEqual([
    "package-codegen-refused app/tsconfig.json",
  ]);
});

/**
 * A broken package nothing was said about keeps the COMPILER's word on its files: dropped with the
 * word unsaid, a real type error passed with no finding at all (review round 19).
 */
test("a broken package said nothing about still has its type errors reported", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write("packages/league/ramonda.css.ts", "export default { tokens: {}, needs: {} };\n");
  write("packages/league/src/format.ts", `export const format = (n: number): string => n.toFixed("x");\n`);
  write(
    "app/src/main.tsx",
    `import { format } from "../../packages/league/src/format";\nexport const app = format(1);\n`,
  );
  expect(checkProject(tsconfig).findings.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`)).toEqual([
    "2345 packages/league/src/format.ts",
  ]);
});

/**
 * The tsconfig's own codegen runs BEFORE the first program, whatever file reaches its project first:
 * run when a reached file met it, the program had already read the old module (review round 19).
 */
test("the tsconfig's own codegen runs before the first program is built", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  const config = join(root, "app", "ramonda.css.ts");
  const tokens = readFileSync(config, "utf8");
  writeFileSync(config, tokens.replace(`{ surface: "#fff" }`, `{ surface: "#fff", brand: "#f00" }`));
  write(
    "packages/league/src/uses.ts",
    `import { $color } from "../../../app/css-system";\nexport const brand: string = $color.brand;\n`,
  );
  write("packages/league/src/jsx.d.ts", JSX);
  const json = JSON.parse(readFileSync(tsconfig, "utf8"));
  writeFileSync(tsconfig, JSON.stringify({ ...json, include: ["../packages/league/src"] }));
  const found = checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) }).findings;
  expect(found.map((one) => `${one.code}: ${one.message}`)).toEqual([]);
});

/** The same for a TYPED rule's finding: kept while the broken package's word is unsaid (round 20). */
test("a broken package said nothing about still has its typed findings reported", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  write("packages/league/ramonda.css.ts", "export default { tokens: {}, needs: {} };\n");
  write(
    "packages/league/src/cast.ts",
    `import type { CssBlock } from "@ramonda/css/properties";\nexport const cast = "r-g-16px" as CssBlock<{ gap?: "8px" }>;\n`,
  );
  write("app/src/main.tsx", `import { cast } from "../../packages/league/src/cast";\nexport const app = cast;\n`);
  expect(checkProject(tsconfig).findings.map((one) => one.code)).toEqual(["cast-to-a-block"]);
});

/**
 * The proof (DESIGN.md rule 2): a need of a package the app takes styles from, missing in the app's
 * config, is one `unmet-need` naming the line to add — and a package reached only for a helper is not
 * asked about, as its module is not (round 17).
 */
test("a need the app does not declare is said, with the line to add", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  const config = join(root, "app", "ramonda.css.ts");
  writeFileSync(config, readFileSync(config, "utf8").replace(`, $space: kind("length", { gap: "8px" })`, ""));
  writeGenerated(join(root, "app"), ts);
  const unmet = checkProject(tsconfig).findings.filter((one) => one.code === "unmet-need");
  expect(unmet).toHaveLength(1);
  expect(unmet[0]?.message).toContain("needs $space.gap (a length)");
  expect(unmet[0]?.message).toContain('Add it: $space: kind("length", { …, gap: "…" })');
  expect(unmet[0]?.file).toBe(tsconfig);
});

test("a package reached only for an unstyled helper is not asked to prove its needs", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  const config = join(root, "app", "ramonda.css.ts");
  writeFileSync(config, readFileSync(config, "utf8").replace(`, $space: kind("length", { gap: "8px" })`, ""));
  writeGenerated(join(root, "app"), ts);
  write("packages/league/src/format.ts", "export const format = (n: number): string => n.toFixed(2);\n");
  write(
    "app/src/main.tsx",
    `import { format } from "../../packages/league/src/format";\nexport const app = format(1);\n`,
  );
  expect(checkProject(tsconfig).findings.map((one) => one.code)).toEqual([]);
});
