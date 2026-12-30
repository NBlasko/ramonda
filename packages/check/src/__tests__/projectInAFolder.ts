import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type ts from "typescript";
import { afterAll } from "vitest";
import { analyzeProject } from "../analyze";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/** The folders made so far, each removed when the test file is done. */
export const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** Checks a project in a folder of its own, written file by file. */
export function project(files: Record<string, string>, options: ts.CompilerOptions = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ramonda-markup-")));
  made.push(dir);
  const tsconfig = {
    extends: join(fixtures, "tsconfig.base.json"),
    compilerOptions: { ...options, paths: { "@ramonda/core": [join(fixtures, "framework.ts")] } },
    include: ["*.tsx", join(fixtures, "framework.ts"), join(fixtures, "jsx-runtime.ts")],
  };
  for (const [name, text] of Object.entries({ "tsconfig.json": JSON.stringify(tsconfig), ...files })) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return analyzeProject(join(dir, "tsconfig.json"));
}
