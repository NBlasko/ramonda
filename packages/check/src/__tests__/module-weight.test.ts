import { describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { moduleMap } from "../modules";
import { moduleWeight } from "../moduleWeight";

/**
 * How much each module weighs (`DESIGN-module-weight.md`, build step 1): its files, its lines, its
 * share of the type check, and how tied it is to the other modules.
 */
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "fixtures", "module-weight");

function programOf(tsconfig: string, reversed = false): ts.Program {
  const config = ts.readConfigFile(tsconfig, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(tsconfig), undefined, tsconfig);
  const rootNames = reversed ? [...parsed.fileNames].reverse() : parsed.fileNames;
  return ts.createProgram({ rootNames, options: parsed.options });
}

const weigh = (reversed = false) => {
  const program = programOf(join(root, "tsconfig.json"), reversed);
  return moduleWeight(program, moduleMap(program));
};

describe("module weight", () => {
  test("size, and who imports whom — a module's private files with it, tests and outside src not at all", () => {
    expect(
      weigh().map(({ name, files, lines, imports, importedBy }) => ({ name, files, lines, imports, importedBy })),
    ).toMatchInlineSnapshot(`
        [
          {
            "files": 2,
            "importedBy": 0,
            "imports": 2,
            "lines": 14,
            "name": "heavy",
          },
          {
            "files": 1,
            "importedBy": 1,
            "imports": 1,
            "lines": 5,
            "name": "light",
          },
          {
            "files": 1,
            "importedBy": 2,
            "imports": 0,
            "lines": 3,
            "name": "base",
          },
          {
            "files": 1,
            "importedBy": 0,
            "imports": 0,
            "lines": 4,
            "name": "(app)",
          },
        ]
      `);
  });

  /**
   * The point of the measure: size is not cost. `heavy` is a few lines of generic types, `light` a
   * few lines of plain values, and the checker's work between them differs by far more than the lines.
   */
  test("the share of the type check follows what the checker does, not the line count", () => {
    const rows = weigh();
    const of = (name: string) => rows.find((row) => row.name === name);
    expect(of("heavy")?.check).toBeGreaterThan(10 * (of("light")?.check ?? 0));
    expect(rows.reduce((sum, row) => sum + row.check, 0)).toBeCloseTo(100, 5);
    // Heaviest first: the order the table is printed in.
    expect(rows.map((row) => row.name)[0]).toBe("heavy");
  });

  /**
   * A type is created once, by whichever file needs it first, so the order of checking moves the
   * counts. Fixed — a module after every module it imports, the app last, a module's files by path —
   * the program's own file order changes nothing.
   *
   * What this fixture cannot show: the order of the files INSIDE one module. Here the module's total is
   * the same either way; in a real app it is not — reversing it moved one of `turniri-2`'s counts by 1.5%
   * (`DESIGN-module-weight.md`) — so the files are sorted by path, and that sorting is what this test
   * does not see removed.
   */
  test("the same counts whatever order the program lists its files in", () => {
    const counts = (reversed: boolean) =>
      weigh(reversed).map(({ name, types, instantiations }) => [name, types, instantiations]);
    expect(counts(true)).toEqual(counts(false));
  });

  /**
   * By name, `heavy` would be checked before `light` — and `heavy` imports `light`, so it would pay for
   * `light`'s types and `light` would look nearly free. In dependency order `light` costs the same
   * whether `heavy` is in the program or not.
   */
  test("a module is checked after the modules it imports, so it pays for itself", () => {
    const light = (rows: ReturnType<typeof weigh>) => {
      const row = rows.find((one) => one.name === "light");
      return [row?.types, row?.instantiations];
    };
    const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, undefined, join(root, "tsconfig.json"));
    const without = ts.createProgram({
      rootNames: parsed.fileNames.filter((file) => !file.includes("/heavy/") && !file.endsWith("/src/App.ts")),
      options: { ...parsed.options, configFilePath: join(root, "tsconfig.json") },
    });
    expect(light(moduleWeight(without, moduleMap(without)))).toEqual(light(weigh()));
    expect(light(weigh())[0]).toBeGreaterThan(0);
  });

  /**
   * The counters are internal to TypeScript, so a version may rename them. Read as `undefined`, every
   * module would weigh nothing and the table would still print — so it refuses instead.
   */
  test("a checker without its counters is refused, not read as zero", () => {
    const program = programOf(join(root, "tsconfig.json"));
    const real = program.getTypeChecker();
    const without = new Proxy(program, {
      get: (target, key) =>
        key === "getTypeChecker" ? () => ({ ...real, getTypeCount: undefined }) : Reflect.get(target, key, target),
    });
    expect(() => moduleWeight(without, moduleMap(program))).toThrow(/does not count the types it creates/);
  });

  test("no src/modules, no rows", () => {
    const program = programOf(join(here, "fixtures", "keyboard-path", "tsconfig.json"));
    expect(moduleWeight(program, moduleMap(program))).toEqual([]);
  });
});
