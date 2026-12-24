const { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

/*
 * Its own file for the reason `locate.js` is: `formatter.js` needs `vscode` to be loadable, so a test
 * cannot import it, and this is the part of the wiring that has something to get wrong.
 */

/**
 * The buffer, handed to the command as a FILE on its stdin rather than through `execFileSync`'s
 * `input`. Measured on macOS (Node 24.13): through `input`, a text past 64KB hung 1–2 runs in 100
 * for good — here that is a frozen editor until `formatter.js` gives up; from a file, 0 in 100. The same
 * measurement is beside `throughAFile` in `@ramonda/css`'s `tools.ts`.
 */
function throughAFile(text, run) {
  const directory = mkdtempSync(join(tmpdir(), "ramonda-css-buffer-"));
  const path = join(directory, "stdin");
  writeFileSync(path, text);
  const stdin = openSync(path, "r");
  try {
    return run(stdin);
  } finally {
    closeSync(stdin);
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      // A command still holding the file (Windows refuses to remove an open one) leaves a temp file,
      // which is better than a thrown error hiding the command's own.
    }
  }
}

module.exports = { throughAFile };
