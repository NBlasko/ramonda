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
/** How many renames fail as Windows fails one over a file somebody holds open. */
const held = vi.hoisted(() => ({ renames: 0, removes: 0 }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      written.push(String(args[0]));
      return fs.writeFileSync(...args);
    },
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      if (held.removes > 0 && String(args[0]).endsWith(".tmp")) {
        held.removes -= 1;
        throw Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
      }
      return fs.rmSync(...args);
    },
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      if (held.renames > 0) {
        held.renames -= 1;
        throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
      }
      return fs.renameSync(...args);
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

/**
 * Windows refuses a rename over a file another process holds open — an antivirus scan, the indexer,
 * a watcher — where writing in place had worked. A held file is waited for, and one held for good is
 * written in place rather than failing the build (review round 7).
 */
/** Runs `body` as if on `platform`, which is where a held file is a Windows answer. */
function on(platform: NodeJS.Platform, body: () => void): void {
  const real = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
  Object.defineProperty(process, "platform", { value: platform });
  try {
    body();
  } finally {
    Object.defineProperty(process, "platform", real);
  }
}

test("a rename refused because the file is held is retried, then written in place", () =>
  on("win32", () => {
    project = mkdtempSync(join(tmpdir(), "ramonda-atomic-"));
    const config = JSON.stringify(resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "config.js"));
    writeFileSync(
      join(project, "ramonda.css.ts"),
      `import { kind } from ${config};\nexport default { tokens: { $color: kind("color", { surface: "#fff" }) } };\n`,
    );
    held.renames = 2;
    const briefly = writeGenerated(project, ts).files.filter((one) => one.changed);
    expect(briefly.length).toBeGreaterThan(0);
    for (const one of briefly) expect(readFileSync(one.path, "utf8")).toContain("@ramonda/css");

    writeFileSync(
      join(project, "ramonda.css.ts"),
      `import { kind } from ${config};\nexport default { tokens: { $color: kind("color", { surface: "#000" }) } };\n`,
    );
    held.renames = Number.POSITIVE_INFINITY;
    try {
      const forGood = writeGenerated(project, ts).files.filter((one) => one.changed && one.removed !== true);
      for (const one of forGood) expect(readFileSync(one.path, "utf8")).toContain("@ramonda/css");
      expect(readFileSync(join(project, "css-system", "index.ts"), "utf8")).toContain("#000");
    } finally {
      held.renames = 0;
    }
  }));

/**
 * The temporary a scanner holds cannot be removed either. Once the file itself is written, that is
 * no reason to fail the build: the leftover is removed when it can be (review round 11).
 */
test("a held temporary that cannot be removed does not fail a write that succeeded", () =>
  on("win32", () => {
    project = mkdtempSync(join(tmpdir(), "ramonda-atomic-"));
    const config = JSON.stringify(resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "config.js"));
    writeFileSync(
      join(project, "ramonda.css.ts"),
      `import { kind } from ${config};\nexport default { tokens: { $color: kind("color", { surface: "#123456" }) } };\n`,
    );
    held.renames = Number.POSITIVE_INFINITY;
    held.removes = Number.POSITIVE_INFINITY;
    try {
      writeGenerated(project, ts);
      expect(readFileSync(join(project, "css-system", "index.ts"), "utf8")).toContain("#123456");
    } finally {
      held.renames = 0;
      held.removes = 0;
    }
  }));

/**
 * Elsewhere an `EPERM` or `EACCES` from a rename is the answer, not a held file: waited on, each such
 * write blocked for a second and then skipped the atomic rename (review round 16).
 */
test("off Windows, a refused rename is thrown at once and nothing is written in place", () =>
  on("linux", () => {
    project = mkdtempSync(join(tmpdir(), "ramonda-atomic-"));
    const config = JSON.stringify(resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "config.js"));
    writeFileSync(
      join(project, "ramonda.css.ts"),
      `import { kind } from ${config};\nexport default { tokens: { $color: kind("color", { surface: "#abcdef" }) } };\n`,
    );
    held.renames = Number.POSITIVE_INFINITY;
    const started = Date.now();
    try {
      expect(() => writeGenerated(project, ts)).toThrow(/EPERM/);
      expect(Date.now() - started).toBeLessThan(500);
    } finally {
      held.renames = 0;
    }
  }));
