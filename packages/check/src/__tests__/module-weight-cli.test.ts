import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * `ramonda-check --modules` (`DESIGN-module-weight.md`, build step 2): the weight table, and the same
 * rows under `--json`. Run through the shipped launcher, as a reader runs it.
 */
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const fixture = (name: string) => join(here, "fixtures", name, "tsconfig.json");
const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, [join(root, "bin.mjs"), ...args], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

describe("ramonda-check --modules", () => {
  test("prints one row per module and one for the app, heaviest first", () => {
    const { status, stdout } = run(fixture("module-weight"), "--modules");
    expect(status).toBe(0);
    const rows = stdout
      .split("\n")
      .filter((line) => /^ {2}\S/.test(line))
      .map((line) => line.trim().split(/\s{2,}/));
    expect(rows[0]).toEqual(["module", "files", "lines", "check", "imports", "imported by"]);
    expect(rows.slice(1).map((row) => row[0])).toEqual(["list", "heavy", "light", "base", "(app)"]);
    expect(rows.find((row) => row[0] === "heavy")?.slice(1, 3)).toEqual(["2", "14"]);
    expect(rows[1][3]).toMatch(/^\d+\.\d%$/);
  });

  /**
   * The table is information, not a fault: the run's last line is still its verdict, and the exit code
   * is the one the run gives without the flag.
   */
  test("the verdict stays the last line, and the exit code is the plain run's", () => {
    const plain = run(fixture("module-weight"));
    const weighed = run(fixture("module-weight"), "--modules");
    expect(weighed.status).toBe(plain.status);
    expect(weighed.stdout.trim().split("\n").at(-1)).toBe(plain.stdout.trim().split("\n").at(-1));
  });

  test("a project with no src/modules says so, and why", () => {
    const { status, stdout } = run(fixture("ok"), "--modules");
    expect(status).toBe(0);
    expect(stdout).toContain("no src/modules/");
  });

  test("not asked, nothing printed about modules", () => {
    expect(run(fixture("module-weight")).stdout).not.toContain("module weight");
  });
});

describe("ramonda-check --json --modules", () => {
  test("adds the rows, with the raw counts beside the share", () => {
    const { status, stdout } = run(fixture("module-weight"), "--json", "--modules");
    expect(status).toBe(0);
    const report = JSON.parse(stdout) as { modules: Record<string, unknown>[] };
    expect(report.modules.map((row) => row.name)).toEqual(["list", "heavy", "light", "base", "(app)"]);
    expect(Object.keys(report.modules[0]).sort()).toEqual(
      ["check", "files", "importedBy", "imports", "instantiations", "lines", "name", "types"].sort(),
    );
  });

  test("without --modules there is no field; with it and no src/modules, an empty list", () => {
    expect(JSON.parse(run(fixture("module-weight"), "--json").stdout)).not.toHaveProperty("modules");
    expect(JSON.parse(run(fixture("ok"), "--json", "--modules").stdout).modules).toEqual([]);
  });
});
