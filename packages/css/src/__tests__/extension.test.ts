import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, afterEach, describe, expect, test } from "vitest";
import { builtFromThisSource } from "./built";

/** This file runs the BUILD, so a stale `dist` would measure a previous version — see `built.ts`. */
beforeAll(builtFromThisSource);

/**
 * The editor extension, which is PUBLISHED and had no test of any kind.
 *
 * `formatter.js` needs `vscode` to be loadable, so it cannot be imported here — and that is exactly
 * why `locate.js` is its own file: the decision is in there, and everything around it is wiring.
 * What the wiring does is measured through the command it shells out to, which is this package's own
 * bin and is testable.
 */
const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BIN = join(PACKAGE, "bin.mjs");
const { commandFor } = createRequire(join(PACKAGE, "package.json"))("../../tools/vscode-css/locate.js") as {
  commandFor: (file: string) => { command: string; args: string[] } | undefined;
};
const { throughAFile } = createRequire(join(PACKAGE, "package.json"))("../../tools/vscode-css/stdin.js") as {
  throughAFile: <T>(text: string, run: (stdin: number) => T) => T;
};

const rooms: string[] = [];
afterEach(() => {
  for (const one of rooms.splice(0)) rmSync(one, { recursive: true, force: true });
});

/** A project with `@ramonda/css` installed, whose package names `bin.mjs` as `ramonda-css`. */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "ramonda-css-vscode-"));
  rooms.push(root);
  const own = join(root, "node_modules", "@ramonda", "css");
  mkdirSync(own, { recursive: true });
  writeFileSync(
    join(own, "package.json"),
    JSON.stringify({ name: "@ramonda/css", bin: { "ramonda-css": "./bin.mjs" } }),
  );
  mkdirSync(join(root, "src", "deep"), { recursive: true });
  return root;
}

describe("which `ramonda-css` a file gets", () => {
  /**
   * The script the PACKAGE names, run by `node` — not the shim in `.bin`, which is a different file
   * on every system and one `execFileSync` cannot run on Windows: the extensionless one is a shell
   * script, and Node 20.12 refuses a `.cmd` without a shell. See `toolIn` in `tooling.ts`.
   */
  test("the project's own, from anywhere inside it", () => {
    const root = project();
    const its = { command: "node", args: [join(root, "node_modules", "@ramonda", "css", "bin.mjs")] };

    expect(commandFor(join(root, "src", "Card.tsx"))).toEqual(its);
    expect(commandFor(join(root, "src", "deep", "Card.tsx"))).toEqual(its);
  });

  /** The shims alone are not the command: they are what a Windows install cannot run. */
  test("not a shim in `.bin`, in any spelling", () => {
    const root = mkdtempSync(join(tmpdir(), "ramonda-css-vscode-"));
    rooms.push(root);
    const bin = join(root, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    for (const spelling of ["", ".cmd", ".ps1"]) writeFileSync(join(bin, `ramonda-css${spelling}`), "");
    mkdirSync(join(root, "src"), { recursive: true });

    expect(commandFor(join(root, "src", "Card.tsx"))).toBeUndefined();
  });

  /**
   * A file with no project above it gets nothing, and that is not an error: a file outside a project
   * that installed the package is not this extension's to format, and complaining on every save of
   * every file would be worse than doing nothing.
   */
  test("and nothing at all outside a project", () => {
    expect(commandFor(join(tmpdir(), "ramonda-css-nowhere", "Card.tsx"))).toBeUndefined();
  });
});

/**
 * **THE ANSWER COMES BACK WHOLE**, and it did not.
 *
 * The extension replaces the WHOLE DOCUMENT with what the command hands back:
 *
 *     return formatted === text ? [] : [vscode.TextEdit.replace(everything(document), formatted)];
 *
 * So anything the command drops is text deleted from the author's file, on save, with no error. And
 * `--stdin-file-path` dropped everything past 64KB — a pipe's worth — because the answer went to
 * `process.stdout.write` and the process then called `process.exit`, which does not drain one.
 *
 * Measured on a 132,780-byte file: biome answered with all of it and this handed back 65,536 bytes,
 * cut mid-line. `cli.test.ts` stands over the command; this stands over the claim the extension
 * makes about it, which is the one that costs somebody their work.
 */
describe("what the extension would write into the document", () => {
  test("the formatted text is the whole file, however big it is", () => {
    const lines = 5000;
    const text = `${Array.from({ length: lines }, (_, index) => `export const n${index} = ${index};`).join("\n")}\n`;

    // From the PACKAGE: the wrapper walks up for the project's own biome, and a temp folder has none.
    // Handed over the way the extension hands it: on a file, never `input` — see `stdin.js`.
    const formatted = throughAFile(text, (stdin) =>
      execFileSync(process.execPath, [BIN, "format", "--stdin-file-path=src/Big.tsx"], {
        cwd: PACKAGE,
        stdio: [stdin, "pipe", "pipe"],
        encoding: "utf8",
        timeout: 60_000,
      }),
    );

    expect(text.length).toBeGreaterThan(65536);
    expect(formatted).toContain(`export const n${lines - 1} = ${lines - 1};`);
    // What the extension compares, and what it would replace the document with.
    expect(formatted.length).toBeGreaterThanOrEqual(text.length);
  });
});

/**
 * The buffer reaches the command as a FILE. Through `execFileSync`'s `input` a text past 64KB hung
 * 1–2 saves in 100 on macOS, for good, with the editor frozen until the timeout — see `stdin.js`.
 */
describe("how the extension hands over the buffer", () => {
  test("as a file holding all of it", () => {
    const said = throughAFile("x".repeat(200_000), (stdin) =>
      execFileSync(
        process.execPath,
        [
          "-e",
          "const fs = require('node:fs'); process.stdout.write(fs.fstatSync(0).isFile() + ':' + fs.readFileSync(0, 'utf8').length)",
        ],
        { stdio: [stdin, "pipe", "pipe"], encoding: "utf8" },
      ),
    );
    expect(said).toBe("true:200000");
  });
});
