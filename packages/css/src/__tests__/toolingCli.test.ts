import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, afterEach, describe, expect, test } from "vitest";
import { biomeFormatter, oxlintLinter } from "../adapters/tools";
import type { Tool } from "../adapters/tooling";
import { builtFromThisSource } from "./built";

/** This file runs the BUILD, so a stale `dist` would measure a previous version — see `built.ts`. */
beforeAll(builtFromThisSource);

/**
 * The format and lint wrappers, driving the REAL tools.
 *
 * `tooling.test.ts` covers the placeholder in isolation and is fast. This is the half that can be
 * wrong in a way no unit test sees: whether biome and oxlint actually accept what they are handed,
 * and whether they still apply the PROJECT's own configuration when they do.
 *
 * That second question is the one that decides whether a wrapper is worth having. A wrapper that
 * quietly lost a project's rules would look like a clean run.
 */

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPO = resolve(PACKAGE, "..", "..");
const BIN = join(PACKAGE, "bin.mjs");

const projects: string[] = [];
afterEach(() => {
  for (const each of projects.splice(0)) rmSync(each, { recursive: true, force: true });
});

/**
 * A project with its own biome and oxlint settings, linked to the ones in the store.
 *
 * Its own settings on purpose: a run that happened to agree with this repository's would prove
 * nothing about whether the project's were read.
 */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "ramonda-css-tooling-"));
  projects.push(root);
  mkdirSync(join(root, "src"), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, "src", name), text);

  /**
   * The whole of `node_modules`, not the two `.bin` shims.
   *
   * Found by linking the shims alone: each is a small script that resolves its own package RELATIVE
   * TO ITSELF, so a symlink somewhere else cannot find it. A real project has the tree, and so does
   * this one.
   */
  // A junction on Windows, which needs no rights a symlink does; the type is ignored elsewhere.
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"), "junction");

  // Four spaces and a narrow line, so a run that used this repository's two-space settings is
  // visibly wrong rather than accidentally right.
  writeFileSync(
    join(root, "biome.json"),
    JSON.stringify({
      $schema: "https://biomejs.dev/schemas/2.4.5/schema.json",
      formatter: { enabled: true, indentStyle: "space", indentWidth: 4, lineWidth: 60 },
      linter: { enabled: false },
    }),
  );
  writeFileSync(join(root, ".oxlintrc.json"), JSON.stringify({ rules: { "no-debugger": "error" } }));

  return root;
}

function run(root: string, args: string[]): { output: string; status: number } {
  try {
    const output = execFileSync(process.execPath, [BIN, ...args], { cwd: root, encoding: "utf8" });
    return { output, status: 0 };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; status?: number };
    return { output: `${failed.stdout ?? ""}${failed.stderr ?? ""}`, status: failed.status ?? -1 };
  }
}

const STYLED = `export const Card = (props: { id: string }) => {
  return (
    <div className={@@(
      display: flex;
      border-left: $(props.id);
    )}>
      <span>{props.id}</span>
    </div>
  );
};
`;

describe("format", () => {
  test("a file with a block is formatted, and the block comes back", () => {
    const root = project({ "Card.tsx": `const   a =    1;\n${STYLED}` });

    const { status } = run(root, ["format", "src/Card.tsx"]);
    const out = readFileSync(join(root, "src", "Card.tsx"), "utf8");

    expect(status).toBe(0);
    // The formatter did its work…
    expect(out).toContain("const a = 1;");
    // …and the block is still the author's own text, unreformatted.
    expect(out).toContain("display: flex;");
    expect(out).toContain("border-left: $(props.id);");
    expect(out).toContain("className={@@(");
  });

  /**
   * A hole's expression through the project's own biome — and twice, which is what a formatter owes.
   *
   * **Reported by a user**: *"formating unutar rupe ne radi"*, on
   * `color: $(this.toggle ? $color.accent.quiet    : $color.accent.main)`. The braces were closed
   * up and the interior was untouched, so the one part of a block that IS ordinary TypeScript was
   * the one part escaping the formatter.
   *
   * Run TWICE on purpose. A formatter that is not idempotent is an edit that never settles, and a
   * hole — stepped over as one unit by the CSS layout — is where that would be hardest to notice.
   */
  test("a hole's expression is laid out by the project's own formatter, and settles", () => {
    const root = project({
      "Card.tsx":
        `export const a = <div className={@@(\n` +
        `  color: $(t ? one    : two);\n` +
        `  padding-left: $(gap   +   2)px;\n` +
        `  content: $(items.map((one)=>one.name).join( 'x' ));\n` +
        `)}>x</div>;\n`,
    });

    run(root, ["format", "src/Card.tsx"]);
    const once = readFileSync(join(root, "src", "Card.tsx"), "utf8");

    expect(once).toContain("$(t ? one : two)");
    expect(once).toContain("$(gap + 2)px");
    expect(once).toContain("$(items.map((one) => one.name).join(");

    run(root, ["format", "src/Card.tsx"]);

    expect(readFileSync(join(root, "src", "Card.tsx"), "utf8")).toBe(once);
  });

  /**
   * A keyword's CASE is the formatter's now, and this is what holds it to that.
   *
   * Review pass 3 dropped the case REPORT: `color: currentColor` — the spelling MDN documents — was
   * failing the build, and `csstype`, the shared type behind emotion, styled-components,
   * vanilla-extract and StyleX, reports no case at all. The user's condition for dropping it was
   * exactly this: *"neka formater obavezno to resava."*
   *
   * So it is asserted through the REAL biome, on all four shapes at once — a value, a pseudo-class,
   * an at-rule name and a media feature — because a rule going quiet while the formatter also went
   * quiet would leave nothing anywhere.
   */
  // The spec's printed spellings stay, and a third spelling is lowered (2026-12-21, review round 4).
  test("the formatter lowers a keyword's case, which is what makes the rule's report fixable", () => {
    const root = project({
      "Card.tsx":
        `export const a = <div className={@@(\n` +
        `  color: currentColor;\n` +
        `  background-color: Canvas;\n` +
        `  border-color: CANVAS;\n` +
        `  display: FLEX;\n` +
        `  &:HOVER { color: RED; }\n` +
        `  @MEDIA (MIN-WIDTH: 40rem) { gap: 8px; }\n` +
        `)}>x</div>;\n`,
    });

    run(root, ["format", "src/Card.tsx"]);
    const out = readFileSync(join(root, "src", "Card.tsx"), "utf8");

    expect(out).toContain("color: currentColor;");
    expect(out).toContain("background-color: Canvas;");
    expect(out).toContain("border-color: Canvas;");
    expect(out).toContain("display: flex;");
    expect(out).toContain("&:hover {");
    expect(out).toContain("@media (min-width: 40rem) {");
    // Nothing of the author's own case is touched — a font name is not a keyword.
    expect(out).not.toContain("CurrentColor");
  });

  /**
   * The question that decides whether this is worth having. The project asks for four spaces; this
   * repository asks for two. A wrapper that lost the project's settings would answer with two.
   */
  test("with the PROJECT's own settings, not this repository's", () => {
    const root = project({ "Card.tsx": `export function f() {\nreturn 1;\n}\n${STYLED}` });

    run(root, ["format", "src/Card.tsx"]);
    const out = readFileSync(join(root, "src", "Card.tsx"), "utf8");

    // The whole LINE, not a substring of it: `"    return 1;"` contains `"  return 1;"`, so a
    // `not.toContain` on the narrower one can never pass and would assert nothing.
    const line = out.split("\n").find((text) => text.includes("return 1;"));
    expect(line).toBe("    return 1;");
  });

  test("a file with no block goes through the same call and is formatted too", () => {
    const root = project({ "Plain.ts": `export const   a =    1;\n` });

    run(root, ["format", "src/Plain.ts"]);

    expect(readFileSync(join(root, "src", "Plain.ts"), "utf8")).toBe("export const a = 1;\n");
  });

  test("`--check` reports and writes nothing", () => {
    const root = project({ "Card.tsx": `const   a =    1;\n${STYLED}` });
    const before = readFileSync(join(root, "src", "Card.tsx"), "utf8");

    const { output, status } = run(root, ["format", "--check", "src/Card.tsx"]);

    expect(status).toBe(1);
    expect(output).toContain("are not formatted");
    // And the command that fixes it, with the same paths — found by the second trial, whose check
    // stopped on this line and had to work out the command for itself.
    expect(output).toContain("Run `ramonda-css format src/Card.tsx` to write them.");
    expect(readFileSync(join(root, "src", "Card.tsx"), "utf8")).toBe(before);
  });

  // Found by review: pasted as printed, an unquoted path with a space formats two paths that are not there.
  test("the command it suggests quotes a path with a space in it", () => {
    const root = project({ "My Card.tsx": `const   a =    1;\n${STYLED}` });
    const { output } = run(root, ["format", "--check", "src/My Card.tsx"]);
    expect(output).toContain("Run `ramonda-css format 'src/My Card.tsx'` to write them.");
  });

  test("and a file already formatted is left exactly as it is", () => {
    const root = project({ "Card.tsx": STYLED });

    run(root, ["format", "src/Card.tsx"]);
    const { status } = run(root, ["format", "--check", "src/Card.tsx"]);

    expect(status).toBe(0);
  });

  /**
   * What it SAYS when there was nothing to do, and the two modes cannot say the same thing.
   *
   * Measured on this repository's own gate: `format:check` printed *2 file(s) formatted* having
   * written to neither. A tool that reports work it did not do is a tool nobody can read a log of.
   */
  test("`--check` with nothing to do does not claim to have formatted anything", () => {
    const root = project({ "Card.tsx": STYLED });
    run(root, ["format", "src/Card.tsx"]);

    const { output } = run(root, ["format", "--check", "src/Card.tsx"]);

    expect(output).toContain("already formatted");
    expect(output).not.toContain("file(s) formatted");
  });

  test("and a write with nothing to do says that instead", () => {
    const root = project({ "Card.tsx": STYLED });
    run(root, ["format", "src/Card.tsx"]);

    const { output } = run(root, ["format", "src/Card.tsx"]);

    expect(output).toContain("nothing to rewrite");
  });

  /**
   * The one that would never settle. A formatter may have chosen tabs, and a block re-laid with
   * spaces inside a tabbed file is a file the formatter disagrees with on the next run.
   */
  test("a tabbed project gets a tabbed block", () => {
    const root = project({ "Card.tsx": STYLED });
    writeFileSync(
      join(root, "biome.json"),
      JSON.stringify({
        $schema: "https://biomejs.dev/schemas/2.4.5/schema.json",
        formatter: { enabled: true, indentStyle: "tab" },
        linter: { enabled: false },
      }),
    );

    run(root, ["format", "src/Card.tsx"]);
    const out = readFileSync(join(root, "src", "Card.tsx"), "utf8");

    expect(out).toContain("\t\t\tdisplay: flex;");
    expect(run(root, ["format", "--check", "src/Card.tsx"]).status).toBe(0);
  });
});

describe("lint", () => {
  test("a fault in a file with a block is reported at the author's own line", () => {
    const root = project({ "Card.tsx": `export function f() {\n  debugger;\n}\n${STYLED}` });

    const { output, status } = run(root, ["lint", "src/Card.tsx"]);

    expect(status).toBe(1);
    expect(output).toContain(`${join("src", "Card.tsx")}:2:`);
    expect(output).toContain("debugger");
  });

  /**
   * Below the block, which is where a line count goes wrong. The virtual file is line for line with
   * the author's, so a fault after a multi-line block still names its own line.
   */
  test("and one BELOW the block is not shifted by it", () => {
    const root = project({ "Card.tsx": `${STYLED}\nexport function after() {\n  debugger;\n}\n` });
    const source = readFileSync(join(root, "src", "Card.tsx"), "utf8");
    const line = source.split("\n").findIndex((text) => text.includes("debugger")) + 1;

    const { output } = run(root, ["lint", "src/Card.tsx"]);

    expect(line).toBeGreaterThan(10);
    expect(output).toContain(`${join("src", "Card.tsx")}:${line}:`);
  });

  test("a file with a block and nothing wrong is clean", () => {
    const root = project({ "Card.tsx": STYLED });

    const { status, output } = run(root, ["lint", "src/Card.tsx"]);

    expect(status).toBe(0);
    expect(output).toContain("1 file(s) under src/Card.tsx lint clean");
  });

  test("a file with no block is linted as it is", () => {
    const root = project({ "Plain.ts": `export function f() {\n  debugger;\n}\n` });

    const { output, status } = run(root, ["lint", "src/Plain.ts"]);

    expect(status).toBe(1);
    expect(output).toContain(`${join("src", "Plain.ts")}:2:`);
  });

  /**
   * The scaffolding the virtual file added is not the author's, so nothing about it is shown. The
   * control is the test above: the same run does report a real fault, so silence here is a choice
   * rather than a broken wrapper.
   */
  test("nothing the virtual file put there is reported", () => {
    const root = project({ "Card.tsx": STYLED });
    writeFileSync(join(root, ".oxlintrc.json"), JSON.stringify({ rules: { "no-unused-vars": "error" } }));

    expect(run(root, ["lint", "src/Card.tsx"]).status).toBe(0);
  });
});

/**
 * Lint through BIOME, for a project whose linter is biome — one with no `.oxlintrc.json`.
 *
 * The same mapping home as oxlint's, through a different tool and a different report. Biome lints the
 * virtual copy outside the project only with its VCS ignore file switched off: with it on, measured on
 * biome 2.5, a path outside the project is an internal error ("This is a bug in Biome").
 */
describe("lint, through biome", () => {
  /** The project above, with biome's linter on and no oxlint config — so biome is its linter. */
  function biomeProject(files: Record<string, string>, rules: Record<string, unknown> = {}): string {
    const root = project(files);
    rmSync(join(root, ".oxlintrc.json"));
    writeFileSync(
      join(root, "biome.json"),
      JSON.stringify({
        $schema: "https://biomejs.dev/schemas/2.4.5/schema.json",
        vcs: { enabled: true, clientKind: "git", useIgnoreFile: true },
        linter: { enabled: true, rules: { recommended: true, ...rules } },
      }),
    );
    return root;
  }

  test("a fault in a file with a block is reported at the author's own line", () => {
    const root = biomeProject({ "Card.tsx": `export function f() {\n  debugger;\n}\n${STYLED}` });

    const { output, status } = run(root, ["lint", "src/Card.tsx"]);

    expect(status, output).toBe(1);
    expect(output).toContain(`${join("src", "Card.tsx")}:2:3`);
    expect(output).toContain("noDebugger");
  });

  test("and one BELOW the block is not shifted by it", () => {
    const root = biomeProject({ "Card.tsx": `${STYLED}\nexport function after() {\n  debugger;\n}\n` });
    const source = readFileSync(join(root, "src", "Card.tsx"), "utf8");
    const line = source.split("\n").findIndex((text) => text.includes("debugger")) + 1;

    const { output } = run(root, ["lint", "src/Card.tsx"]);

    expect(line).toBeGreaterThan(10);
    expect(output).toContain(`${join("src", "Card.tsx")}:${line}:3`);
  });

  test("a file with no block is linted as it is", () => {
    const root = biomeProject({ "Plain.ts": `export function f() {\n  debugger;\n}\n` });

    const { output, status } = run(root, ["lint", "src/Plain.ts"]);

    expect(status).toBe(1);
    expect(output).toContain(`${join("src", "Plain.ts")}:2:3`);
    expect(output).toContain("noDebugger");
  });

  /** The project's own settings reach the copy outside it — the reason the copy can live elsewhere. */
  test("with the project's own rules: one it switched off stays off", () => {
    const root = biomeProject(
      { "Card.tsx": `export function f() {\n  debugger;\n}\n${STYLED}` },
      { suspicious: { noDebugger: "off" } },
    );

    const { output, status } = run(root, ["lint", "src/Card.tsx"]);

    expect(status, output).toBe(0);
    expect(output).toContain("lint clean");
  });

  test("a file with a block and nothing wrong is clean", () => {
    const { status, output } = run(biomeProject({ "Card.tsx": STYLED }), ["lint", "src/Card.tsx"]);

    expect(status, output).toBe(0);
  });
  /**
   * A project hands `src` to the wrapper and keeps it out of biome's own run — `biome lint .` cannot
   * read a block. Biome answers an excluded path with an empty report, so a wrapper that linted the
   * file IN PLACE would call every file without a block clean. Measured on biome 2.5.
   */
  test("a file biome's own config excludes is still linted through the wrapper", () => {
    const root = biomeProject({ "Plain.ts": `export function f() {\n  debugger;\n}\n` });
    const config = JSON.parse(readFileSync(join(root, "biome.json"), "utf8"));
    writeFileSync(join(root, "biome.json"), JSON.stringify({ ...config, files: { includes: ["**", "!src"] } }));

    const { output, status } = run(root, ["lint", "src/Plain.ts"]);

    expect(status, output).toBe(1);
    expect(output).toContain(`${join("src", "Plain.ts")}:2:3`);
  });
});

/**
 * A binding a block reads through `$( … )` is USED.
 *
 * A reference to a `@@keyframes` or `@@property` site is resolved at build time to the site's
 * generated name, and the virtual file wrote that name and nothing else — so the binding had no
 * reader there, and every linter called it unused. Found by the scaffold gate: the template's own
 * `spin`, reported by biome on a fresh project. The same would be true of oxlint's `no-unused-vars`,
 * TypeScript's `noUnusedLocals`, and the editor's list of references.
 */
describe("a binding a block reads", () => {
  const SPINS = `const spin = @@keyframes(
  to { transform: rotate(360deg); }
);

export const mark = @@(
  animation: $(spin) 900ms linear infinite;
);
`;

  test("is not unused to oxlint", () => {
    const root = project({ "Mark.tsx": SPINS });
    writeFileSync(join(root, ".oxlintrc.json"), JSON.stringify({ rules: { "no-unused-vars": "error" } }));

    const { output, status } = run(root, ["lint", "src/Mark.tsx"]);
    expect(status, output).toBe(0);
  });

  test("nor to biome", () => {
    const root = project({ "Mark.tsx": SPINS });
    rmSync(join(root, ".oxlintrc.json"));
    writeFileSync(
      join(root, "biome.json"),
      JSON.stringify({ linter: { enabled: true, rules: { correctness: { noUnusedVariables: "error" } } } }),
    );

    const { output, status } = run(root, ["lint", "src/Mark.tsx"]);
    expect(status, output).toBe(0);
  });

  /** The control: a binding nothing reads is still reported, so the silence above is a reading. */
  test("and one nothing reads still is", () => {
    const root = project({ "Mark.tsx": SPINS.replace("animation: $(spin) 900ms linear infinite;", "opacity: 1;") });
    writeFileSync(join(root, ".oxlintrc.json"), JSON.stringify({ rules: { "no-unused-vars": "error" } }));

    const { output, status } = run(root, ["lint", "src/Mark.tsx"]);
    expect(status).toBe(1);
    expect(output).toContain("spin");
  });
});

describe("when the tool itself says no", () => {
  /**
   * Swaps this project's `node_modules` — a link to the repository's tree — for one holding only a
   * stub of `pkg`, whose bin is the Node script given. `toolIn` runs a package's bin script, so a
   * stub is a package; a script, not a shell file, so it runs wherever the tool would.
   */
  function stub(root: string, pkg: string, bin: string, script: string): void {
    const dir = join(root, "stub", ...pkg.split("/"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: pkg, bin: { [bin]: "tool.js" } }));
    writeFileSync(join(dir, "tool.js"), script);
    // The link only — `rmSync` would refuse it as a directory, and a recursive one is not to be risked.
    unlinkSync(join(root, "node_modules"));
    renameSync(join(root, "stub"), join(root, "node_modules"));
  }
  /**
   * A formatter can fail for reasons that have nothing to do with a style block — a version that is
   * not installed, a platform binary that will not run. What a reader needs then is the tool's own
   * sentence, and a wrapper answering with its own call stack has hidden it.
   *
   * **A broken `biome.json` is NOT such a reason, which had to be measured.** Biome reads its config
   * only where it can and formats with its defaults otherwise — the same text came back and the run
   * exited 0. So the claim is asked of a tool that really does refuse, in the place a project keeps
   * its binaries.
   */
  test("its own words come out, not a stack trace of ours", () => {
    const root = project({ "Card.tsx": STYLED });

    stub(root, "@biomejs/biome", "biome", `process.stderr.write("the formatter's own sentence\\n"); process.exit(2);`);

    const { output, status } = run(root, ["format", "src/Card.tsx"]);

    expect(status).toBe(1);
    expect(output).toContain("refused");
    expect(output).toContain("the formatter's own sentence");
    expect(output).not.toContain("at formatFile");
  });

  /**
   * **AND THE LINTER SAID THE FILE WAS CLEAN.**
   *
   * `oxlintLinter` reads its report off the failure, because oxlint exits non-zero when it finds
   * something — an exit code is the answer there, not an error. But the catch reads `stdout` and
   * hands whatever it finds to `readReport`, which answers `[]` for anything it cannot parse. So a
   * linter that crashed, that printed why it could not run, or that was not there at all came back
   * as no findings, and `ramonda-css lint` printed *N file(s) lint clean* and exited 0.
   *
   * The file's own note already names this shape — it is the reason `maxBuffer` was raised: "a
   * truncated report is unparsable JSON, which is no findings, which is a file that lints CLEAN".
   * The buffer was fixed and the error path was not, and the two halves of one command disagreed
   * about it: the formatter throws on the same binary.
   *
   * A report is evidence; the absence of one is not evidence of a clean file.
   */
  test("a linter that fails is not a file that lints clean", () => {
    const root = project({ "Card.tsx": STYLED });

    stub(root, "oxlint", "oxlint", `process.stderr.write("oxlint: cannot read .oxlintrc.json\\n"); process.exit(1);`);

    const { output, status } = run(root, ["lint", "src/Card.tsx"]);

    expect(status).toBe(1);
    expect(output).not.toContain("lint clean");
    expect(output).toContain("cannot read .oxlintrc.json");
  });

  /** And one that says nothing at all is still not a pass. */
  test("nor is one that fails silently", () => {
    const root = project({ "Card.tsx": STYLED });

    stub(root, "oxlint", "oxlint", "process.exit(101);");

    const { output, status } = run(root, ["lint", "src/Card.tsx"]);

    expect(status).toBe(1);
    expect(output).not.toContain("lint clean");
  });

  /**
   * Biome's linter, under the same rule — and with one more way to come back empty: its JSON report
   * is marked experimental, free to change in a patch, so a report this cannot read is a failure.
   * Only biome is stubbed, so it is the project's linter.
   */
  test.each([
    ["one that says why it cannot run", `process.stderr.write("biome: cannot read biome.json\\n"); process.exit(1);`],
    ["one whose report is not JSON", `process.stdout.write("{ not json"); process.exit(1);`],
    ["one that exits 0 and prints nothing", ""],
  ])("biome: %s is not a file that lints clean", (_what, script) => {
    const root = project({ "Card.tsx": STYLED });
    rmSync(join(root, ".oxlintrc.json"));

    stub(root, "@biomejs/biome", "biome", script);

    const { output, status } = run(root, ["lint", "src/Card.tsx"]);

    expect(status).toBe(1);
    expect(output).not.toContain("lint clean");
    expect(output).toContain("refused");
  });
});

describe("what the wrapper refuses to guess", () => {
  test("a tool that is not installed is said plainly, not worked around", () => {
    const root = mkdtempSync(join(tmpdir(), "ramonda-css-tooling-"));
    projects.push(root);
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");

    const { output, status } = run(root, ["format", "src/a.ts"]);

    expect(status).toBe(1);
    expect(output).toContain("is not installed here");
  });
});

/**
 * Output bigger than a pipe's default buffer, which is a megabyte.
 *
 * `execFileSync` stops at `maxBuffer` and throws, and both tools can pass it: biome answers with the
 * whole FORMATTED FILE on stdout, so a large generated source is enough on its own, and a long
 * enough lint report is JSON of the same order. Measured with the real biome before this was fixed —
 * a 1.87 MB file (60,000 lines) failed, and the "error" printed was a megabyte of the author's own
 * source, truncated mid-line.
 *
 * The linter's shape is worse and is why this is not merely a message problem: it reads its report
 * off the failure, so a truncated one is unparsable JSON, which is no findings, which is **a file
 * that lints clean**.
 *
 * A stand-in binary rather than a two-million-line fixture: what is under test is the buffer, and a
 * program that prints is the cheapest way to fill one.
 */
describe("a tool that says more than a megabyte", () => {
  /** A tool that ignores its arguments and prints `bytes` of output. */
  function printer(bytes: number, out: "stdout" | "stderr" = "stdout"): Tool {
    const root = mkdtempSync(join(tmpdir(), "ramonda-css-big-"));
    projects.push(root);
    const path = join(root, "printer.mjs");
    writeFileSync(path, `process.${out}.write("x".repeat(${bytes}));\n`);
    return { command: process.execPath, args: [path] };
  }

  test("the formatter reads all of it", () => {
    const format = biomeFormatter(printer(2_000_000), REPO);

    expect(format("const a = 1;\n", join(REPO, "Probe.tsx"))).toHaveLength(2_000_000);
  });

  test("and the linter does not come back clean because the report was cut off", () => {
    const report = JSON.stringify({
      diagnostics: Array.from({ length: 6000 }, (_, index) => ({
        message: `finding ${index} ${"x".repeat(200)}`,
        code: "probe",
        labels: [{ span: { offset: 0 } }],
      })),
    });
    const root = mkdtempSync(join(tmpdir(), "ramonda-css-big-"));
    projects.push(root);
    const path = join(root, "printer.mjs");
    writeFileSync(path, `process.stdout.write(${JSON.stringify(report)});\n`);

    expect(report.length).toBeGreaterThan(1024 * 1024);
    expect(oxlintLinter({ command: process.execPath, args: [path] }, REPO)(join(REPO, "Probe.tsx"))).toHaveLength(6000);
  });
});

/**
 * TWO attributes, one of them a block, kept one per line.
 *
 * **Reported by a user:**
 *
 * > "className="panel" css={@@( — ne mogu nikako dva propa da formatiram jedan ispod drugog, kao da
 * > nas eteti tera ostale da idu inline."
 *
 * They were right, and it is ours rather than biome's. The formatter never sees the block: it sees
 * a PLACEHOLDER, and the placeholder was a comment and a zero — about fourteen characters. So the
 * opening element measured as fitting on one line, biome joined the attributes exactly as it should
 * have, and the block was expanded again afterwards, past a width nobody re-measured.
 *
 * An element carrying a block and any other attribute is the ordinary case, so this bit everybody.
 *
 * The repair is to make the placeholder tell the truth about the block's shape: a multi-line block
 * is placeheld by something multi-line, so the element cannot fit on one line and biome breaks the
 * attributes itself. A ONE-LINE block keeps the short placeholder, because `css={@@( display: flex; )}`
 * beside another attribute is a line the author chose and the formatter should be free to keep.
 */
describe("a block beside another attribute", () => {
  const TWO = `export const Card = () => (
  <div
    id="panel"
    className={@@(
      display: flex;
      gap: 8px;
    )}
  >
    <span>x</span>
  </div>
);
`;

  const lineWith = (text: string, needle: string) => text.split("\n").find((line) => line.includes(needle));

  test("stays one per line, and the block is still the author's", () => {
    const root = project({ "Card.tsx": TWO });

    const { status } = run(root, ["format", "src/Card.tsx"]);
    const out = readFileSync(join(root, "src", "Card.tsx"), "utf8");

    expect(status).toBe(0);
    expect(lineWith(out, "className=")).not.toContain("css=");
    expect(out).toContain("display: flex;");
    expect(out).toContain("gap: 8px;");
  });

  test("and formatting it twice changes nothing the second time", () => {
    const root = project({ "Card.tsx": TWO });

    run(root, ["format", "src/Card.tsx"]);
    const once = readFileSync(join(root, "src", "Card.tsx"), "utf8");
    run(root, ["format", "src/Card.tsx"]);

    expect(readFileSync(join(root, "src", "Card.tsx"), "utf8")).toBe(once);
  });

  /** A one-line block is a shape the author chose, and joining those attributes is biome's call. */
  test("a one-line block is left to the formatter's own judgement", () => {
    const root = project({
      "Card.tsx": `export const Card = () => (\n  <div\n    id="x"\n    className={@@( display: flex; )}\n  >\n    y\n  </div>\n);\n`,
    });

    run(root, ["format", "src/Card.tsx"]);
    const out = readFileSync(join(root, "src", "Card.tsx"), "utf8");

    expect(lineWith(out, "id=")).toContain("className=");
  });
});

/**
 * `--json`, in the shape `ramonda-check --json` prints — for an agent that would otherwise parse the
 * prose. Read off stdout alone: the object is the whole of it.
 */
describe("--json", () => {
  const json = (root: string, args: string[]) => {
    const result = spawnSync(process.execPath, [BIN, ...args, "--json"], { cwd: root, encoding: "utf8" });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };

  test("lint: a fault is a finding at the author's own line, and exit 1", () => {
    const root = project({ "Card.tsx": `export function f() {\n  debugger;\n}\n${STYLED}` });
    const { status, stdout } = json(root, ["lint", "src/Card.tsx"]);
    expect(status).toBe(1);
    const report = JSON.parse(stdout);
    expect(report).toMatchObject({ tool: "ramonda-css", ok: false, files: 1 });
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      severity: "error",
      file: join(realpathSync(root), "src", "Card.tsx"),
      line: 2,
    });
    expect(report.findings[0].code).toContain("debugger");
  });

  test("format --check: a file that is not formatted is a finding; a formatted one is ok", () => {
    const root = project({ "Card.tsx": `const   a =    1;\n${STYLED}` });
    const before = json(root, ["format", "--check", "src/Card.tsx"]);
    expect(before.status).toBe(1);
    expect(JSON.parse(before.stdout).findings).toMatchObject([{ code: "not-formatted" }]);

    run(root, ["format", "src/Card.tsx"]);
    const after = json(root, ["format", "--check", "src/Card.tsx"]);
    expect(after.status).toBe(0);
    expect(JSON.parse(after.stdout)).toMatchObject({ ok: true, findings: [] });
  });

  test("format without --check writes, so --json refuses it before anything is written", () => {
    const source = `const   a =    1;\n${STYLED}`;
    const root = project({ "Card.tsx": source });
    const { status, stdout, stderr } = json(root, ["format", "src/Card.tsx"]);
    expect(status).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("format --check --json");
    expect(readFileSync(join(root, "src", "Card.tsx"), "utf8")).toBe(source);
  });
});
