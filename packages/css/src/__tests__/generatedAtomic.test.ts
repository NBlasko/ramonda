import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";

/**
 * Codegen writes a whole file or none (step 2, review round 2).
 *
 * An app's check runs codegen for every workspace package it imports, so two checks side by side
 * write the same files. Written in place, one truncates while the other reads half a module. Every
 * path `writeFileSync` is handed is recorded, and none of them may be a generated file's own name.
 */
const written = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      written.push(String(args[0]));
      return fs.writeFileSync(...args);
    },
  };
});

const { writeGenerated } = await import("../config/generate");
const ts = (await import("typescript")).default;

let project: string;
afterEach(() => rmSync(project, { recursive: true, force: true }));

test("a generated file is never written in place", () => {
  project = mkdtempSync(join(tmpdir(), "ramonda-atomic-"));
  const config = JSON.stringify(resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "config.js"));
  writeFileSync(
    join(project, "ramonda.css.ts"),
    `import { kind } from ${config};\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
  );
  written.length = 0;

  const files = writeGenerated(project, ts).files.filter((one) => one.changed && one.removed !== true);
  expect(files.length).toBeGreaterThan(0);
  for (const one of files) {
    expect(written).not.toContain(one.path);
    expect(readFileSync(one.path, "utf8")).toContain("@ramonda/css");
  }
});

/** Two writers in one process — worker threads share a process id — never share a temporary name. */
test("each write has its own temporary name", () => {
  project = mkdtempSync(join(tmpdir(), "ramonda-atomic-"));
  const config = JSON.stringify(resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "config.js"));
  const tokens = (value: string) =>
    `import { kind } from ${config};\nexport default { tokens: { $color: kind("color", { surface: "${value}" }) } };\n`;
  writeFileSync(join(project, "ramonda.css.ts"), tokens("#fff"));
  writeGenerated(project, ts);
  written.length = 0;
  writeFileSync(join(project, "ramonda.css.ts"), tokens("#000"));
  writeGenerated(project, ts);
  const first = written.filter((one) => one.endsWith(".tmp"));
  written.length = 0;
  writeFileSync(join(project, "ramonda.css.ts"), tokens("#fff"));
  writeGenerated(project, ts);
  const second = written.filter((one) => one.endsWith(".tmp"));
  expect(first.length).toBeGreaterThan(0);
  expect(second.filter((one) => first.includes(one))).toEqual([]);
});
