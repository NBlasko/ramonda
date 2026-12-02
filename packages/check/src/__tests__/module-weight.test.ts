import { describe, expect, test } from "vitest";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { analyzeProgram, analyzeProject } from "../analyze";
import { moduleMap } from "../modules";
import { CannotWeigh, moduleWeight } from "../moduleWeight";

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
  /**
   * `imports` counts the modules a row imports — the app's row too, which imports `heavy` and `light`;
   * it once said 0 there, which no reading of the column makes true. `importedBy` counts modules only:
   * the app is not a module, and a module importing the app is a fault reported elsewhere.
   */
  test("size, and who imports whom — a module's private files with it, tests and outside src not at all", () => {
    expect(
      weigh().map(({ name, files, lines, imports, importedBy }) => ({ name, files, lines, imports, importedBy })),
    ).toMatchInlineSnapshot(`
      [
        {
          "files": 1,
          "importedBy": 0,
          "imports": 0,
          "lines": 7,
          "name": "list",
        },
        {
          "files": 2,
          "importedBy": 0,
          "imports": 2,
          "lines": 14,
          "name": "heavy",
        },
        {
          "files": 3,
          "importedBy": 1,
          "imports": 1,
          "lines": 25,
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
          "imports": 2,
          "lines": 4,
          "name": "(app)",
        },
      ]
    `);
  });

  /**
   * The point of the measure: size is not cost. `heavy` is a few lines of generic types, `light` more
   * lines of plain values and a component, and the checker's work runs the other way.
   */
  test("the share of the type check follows what the checker does, not the line count", () => {
    const rows = weigh();
    const of = (name: string) => rows.find((row) => row.name === name);
    // `heavy` is the SHORTER of the two, and still the costlier by a multiple.
    expect(of("heavy")?.lines).toBeLessThan(of("light")?.lines ?? 0);
    expect(of("heavy")?.check).toBeGreaterThan(3 * (of("light")?.check ?? 0));
    expect(rows.reduce((sum, row) => sum + row.check, 0)).toBeCloseTo(100, 5);
    // Heaviest first: the order the table is printed in.
    expect(rows.map((row) => row.check)).toEqual(rows.map((row) => row.check).sort((a, b) => b - a));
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
      // Every file that imports `heavy` goes too — the test file among them, or `heavy` comes back in.
      // Read inside the fixture: the fixture itself sits in this package's `__tests__/`.
      rootNames: parsed.fileNames.filter((file) => {
        const inside = relative(root, file);
        return !inside.includes("heavy") && inside !== join("src", "App.ts") && !inside.includes("__tests__");
      }),
      options: { ...parsed.options, configFilePath: join(root, "tsconfig.json") },
    });
    const alone = moduleWeight(without, moduleMap(without));
    expect(alone.map((row) => row.name).sort()).toEqual(["base", "light", "list"]);
    expect(light(alone)).toEqual(light(weigh()));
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
    // Its own class, which the command line answers with exit code 2 and the sentence. That half is not
    // tested here: TypeScript's exports are getters that cannot be replaced, so no preload can hand the
    // built CLI a checker without counters. It was checked by forcing the refusal in a build: exit 2.
    expect(() => moduleWeight(without, moduleMap(program))).toThrow(CannotWeigh);
  });

  /**
   * The rules ask the checker for types as they go — `light`'s `Badge` is a component they read — and
   * a type once created is not created again. So a program handed to `analyzeProgram` is weighed before
   * any rule runs, and its rows are the ones a program nothing has touched gives.
   */
  test("a program handed in is weighed before the rules read it", () => {
    const program = programOf(join(root, "tsconfig.json"));
    expect(analyzeProgram(program, [], { weigh: true }).modules).toEqual(weigh());
  });

  /**
   * The rules read a narrower program than `tsc` — the language's lib only, the DOM as stand-ins, no
   * `@types` — because that is all they need and it is cheaper. A weight read from it is a different
   * type check: measured on `turniri-2`, `pages` came to 69% there and 89% in the project's own. So
   * the run weighs a program built the way `tsc` builds it, and `list`'s DOM and `Map` code is what
   * shows the difference here.
   */
  test("a project is weighed as its own type check reads it, not as the rules read it", () => {
    const tsconfig = join(root, "tsconfig.json");
    expect(analyzeProject(tsconfig, { weigh: true }).modules).toEqual(weigh());
    expect(analyzeProject(tsconfig).modules).toBeUndefined();
  });

  test("no src/modules, no rows", () => {
    const program = programOf(join(here, "fixtures", "keyboard-path", "tsconfig.json"));
    expect(moduleWeight(program, moduleMap(program))).toEqual([]);
  });
});
