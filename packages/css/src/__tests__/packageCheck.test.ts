import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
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
  // A repository, as a real monorepo is: codegen writes only inside the one the tsconfig is in.
  mkdirSync(join(root, ".git"), { recursive: true });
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

/**
 * A module codegen rewrites is read again even when the file that made it run is refused and adds no
 * overlay: the loop stopped on "no new overlay" and checked the rest against the old one (round 3).
 */
test("a rewritten module is read again when the block that caused it is refused", () => {
  const tsconfig = monorepo("padding: ;");
  const config = join(root, "packages", "league", "ramonda.css.ts");
  const needs = readFileSync(config, "utf8");
  writeFileSync(config, needs.replace(', $space: kind("length", ["gap"])', ""));
  writeGenerated(join(root, "packages", "league"), ts);
  writeFileSync(config, needs);
  write(
    "packages/league/src/gap.ts",
    `import { $space } from "../css-system";\nexport const gap: string = $space.gap;\n`,
  );
  write(
    "app/src/main.tsx",
    `import { gap } from "../../packages/league/src/gap";\nimport { Card } from "../../packages/league/src/Card";\nexport const app = <Card />;\nexport { gap };\n`,
  );
  const found = checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) }).findings;
  expect(found.map((one) => `${one.code} ${one.file.slice(root.length + 1)}`)).toEqual([
    "0 packages/league/src/Card.tsx",
  ]);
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

/**
 * A module the check's own codegen CREATES resolves in the next program, for a file without a block
 * too. Here an overlaid file changing hid it; the next test is the shape where `oldProgram` kept the
 * unchanged file's failed lookup and said TS2307 (rounds 5 and 7).
 */
test("a module codegen creates during the check resolves for a file without a block", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  write(
    "packages/league/src/gap.ts",
    `import { $space } from "../css-system";\nexport const gap: string = $space.gap;\n`,
  );
  write(
    "app/src/main.tsx",
    `import { gap } from "../../packages/league/src/gap";\nimport { Card } from "../../packages/league/src/Card";\nexport const app = <Card />;\nexport { gap };\n`,
  );
  const found = checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) }).findings;
  expect(found.map((one) => `${one.code}: ${one.message}`)).toEqual([]);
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

/** A package codegen cannot WRITE to — a read-only mount — is a finding, not a stack trace (round 6). */
test.skipIf(process.getuid?.() === 0)("a reached package codegen cannot write to is a finding", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  const folder = join(root, "packages", "league", "css-system");
  mkdirSync(folder, { recursive: true });
  chmodSync(folder, 0o555);
  try {
    const found = checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) }).findings;
    const refused = found.filter((one) => one.code === "package-codegen-refused");
    expect(refused).toHaveLength(1);
    expect(refused[0]?.message).toMatch(/EACCES|permission denied/);
  } finally {
    chmodSync(folder, 0o755);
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

/**
 * A package the app reaches only through a file WITHOUT a block still gets its codegen — and, with a
 * caller that writes nothing, the stale word. Asked only on a file with a block, it got neither (round 7).
 */
test("a package reached only through a file without a block gets its codegen too", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  write(
    "packages/league/src/gap.ts",
    `import { $space } from "../css-system";\nexport const gap: string = $space.gap;\n`,
  );
  write("app/src/main.tsx", `import { gap } from "../../packages/league/src/gap";\nexport const app = gap;\n`);

  const stale = checkProject(tsconfig).findings.map((one) => one.code);
  expect(stale).toContain("generated-module-stale");

  const found = checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) }).findings;
  expect(found.map((one) => `${one.code}: ${one.message}`)).toEqual([]);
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
  // One word about the package (round 12 gave its declarations codegen), and no crash.
  expect(checkProject(tsconfig).findings.map((one) => one.code)).toEqual(["package-codegen-refused"]);
});

/**
 * Only an error the FILESYSTEM raised is a package's fault. Anything else carrying a `code` — Node's
 * `ERR_INVALID_ARG_TYPE` is ours — is a bug and must not be dressed up as one of theirs (round 10).
 */
test("an error of ours with a code is not dressed up as the package's", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  const ours = Object.assign(new TypeError('The "path" argument must be of type string'), {
    code: "ERR_INVALID_ARG_TYPE",
  });
  expect(() =>
    checkProject(tsconfig, {
      generate: (directory) => {
        if (directory.endsWith("league")) throw ours;
      },
    }),
  ).toThrow(ours);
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

/** A package reached only through its built declarations gets its codegen too (review round 12). */
test("a package reached only through a declaration file gets its codegen", () => {
  const tsconfig = monorepo("padding: $space.gap;", { generate: false });
  write(
    "packages/league/dist/index.d.ts",
    `export type { } from "../css-system";\nexport declare const gap: string;\n`,
  );
  write("app/src/main.tsx", `import { gap } from "../../packages/league/dist/index";\nexport const app = gap;\n`);
  expect(checkProject(tsconfig).findings.map((one) => one.code)).toContain("generated-module-stale");
  checkProject(tsconfig, { generate: (directory) => writeGenerated(directory, ts) });
  expect(readFileSync(join(root, "packages", "league", "css-system", "index.ts"), "utf8")).toContain("$space");
});

/** Every errno the filesystem raises is the filesystem's — a quota, a name too long (review round 12). */
test("a quota exceeded while writing a package is a finding, not a crash", () => {
  const tsconfig = monorepo("padding: $space.gap;");
  const quota = Object.assign(new Error("EDQUOT: disk quota exceeded, write"), { code: "EDQUOT" });
  const found = checkProject(tsconfig, {
    generate: (directory) => {
      if (directory.endsWith("league")) throw quota;
    },
  }).findings.map((one) => one.code);
  expect(found).toContain("package-codegen-refused");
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
