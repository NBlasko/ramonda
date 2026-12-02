import { describe, expect, test } from "vitest";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { moduleMap } from "../modules";

/**
 * The module map — which file is in which module, public or private, or the app — and every import
 * between them. One reader for every boundary report (`DESIGN-module-boundaries.md`, build step 1).
 */
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "fixtures", "module-map");

function programOf(tsconfig: string): ts.Program {
  const config = ts.readConfigFile(tsconfig, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(tsconfig), undefined, tsconfig);
  return ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
}

const map = () => moduleMap(programOf(join(root, "tsconfig.json")));
const local = (file: string) => relative(root, file);

describe("where a file is", () => {
  test("a module's root is public, its subfolders private, the rest of src the app, and outside src nothing", () => {
    const { placeOf } = map();
    expect(placeOf(join(root, "src/modules/a/Public.ts"))).toEqual({ kind: "module", name: "a", public: true });
    expect(placeOf(join(root, "src/modules/a/parts/Private.ts"))).toEqual({ kind: "module", name: "a", public: false });
    expect(placeOf(join(root, "src/modules/loose.ts"))).toEqual({ kind: "loose" });
    expect(placeOf(join(root, "src/App.ts"))).toEqual({ kind: "app" });
    expect(placeOf(join(root, "css-system/index.ts"))).toEqual({ kind: "outside" });
  });

  test("the map is on only where src/modules exists", () => {
    expect(map().enabled).toBe(true);
    const without = moduleMap(programOf(join(here, "fixtures", "keyboard-path", "tsconfig.json")));
    expect(without.enabled).toBe(false);
    expect(without.edges).toEqual([]);
  });
});

describe("the imports between files", () => {
  /**
   * Every spelling one file reaches another by, resolved the way TypeScript resolves it — a path alias
   * from `tsconfig` included, and `import … = require(…)`, which was once read as no import at all —
   * and a type import counts: the design decided it, because a package
   * cannot be built before the package whose types it needs.
   */
  test("every spelling, resolved, with where it was written", () => {
    const edges = map().edges.map((edge) => `${local(edge.from)}:${edge.line} ${edge.spelling} ${local(edge.to)}`);
    expect(edges).toEqual([
      "src/App.ts:2 import src/modules/b/Pub.ts",
      "src/App.ts:3 import src/modules/loose.ts",
      "src/modules/a/Public.ts:2 import src/modules/a/parts/Private.ts",
      "src/modules/b/Old.ts:2 import src/modules/a/Public.ts",
      "src/modules/b/Old.ts:3 type src/modules/a/Public.ts",
      "src/modules/b/Pub.ts:2 type src/modules/a/Public.ts",
      "src/modules/b/Pub.ts:3 import css-system/index.ts",
      "src/modules/b/Pub.ts:4 export src/modules/a/Public.ts",
      "src/modules/b/Pub.ts:5 dynamic src/modules/a/parts/Private.ts",
    ]);
  });

  test("a package is not an edge", () => {
    expect(map().edges.some((edge) => edge.to.includes("framework.ts"))).toBe(false);
  });
});
