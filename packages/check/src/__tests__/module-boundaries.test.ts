import { describe, expect, test } from "vitest";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";
import { GRAPH_REPORTS } from "../graphReports";

/**
 * The four module-boundary reports (`DESIGN-module-boundaries.md`, build step 2). The fixture plants
 * every shape each one must catch, beside the ones it must leave alone: a module reaching its own
 * private files, a module importing a generated `css-system` outside `src/`, the app importing a
 * module's public file, and a test file importing anything.
 */
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "fixtures", "module-boundaries");
const run = () => analyzeProject(join(root, "tsconfig.json"));
const local = (file: string) => relative(root, file);

describe("module boundaries", () => {
  test("a private file of another module — from a module and from the app, not from its own module or a test", () => {
    expect(run().privateFileImports.map((issue) => `${local(issue.file)}:${issue.line} → ${local(issue.to)}`)).toEqual([
      "src/App.ts:2 → src/modules/a/parts/Inner.ts",
      "src/modules/b/B.ts:2 → src/modules/a/parts/Inner.ts",
    ]);
  });

  test("a module importing the app — not a module importing something outside src", () => {
    expect(run().modulesImportingTheApp.map((issue) => `${issue.module}: ${local(issue.to)}`)).toEqual([
      "c: src/settings.ts",
    ]);
  });

  /**
   * Named in full, so the report says which edge to take away. A cycle of TYPES is a cycle: two
   * packages that each need the other's types cannot be built one after the other.
   */
  test("modules in a cycle, of two and of three, a type cycle among them", () => {
    expect(run().moduleCycles.map((issue) => issue.cycle.join(" → "))).toEqual(["d → e → d", "f → g → h → f"]);
  });

  test("a file in no module", () => {
    expect(run().looseModuleFiles.map((issue) => local(issue.file))).toEqual(["src/modules/stray.ts"]);
  });

  test("each fails the run as a graph report", () => {
    expect(GRAPH_REPORTS.map((report) => report.id)).toEqual(
      expect.arrayContaining([
        "private-file-of-another-module",
        "module-imports-the-app",
        "modules-in-a-cycle",
        "file-in-no-module",
      ]),
    );
  });

  test("an app with no src/modules is not judged at all", () => {
    const plain = analyzeProject(join(here, "fixtures", "keyboard-path", "tsconfig.json"));
    expect([
      plain.privateFileImports,
      plain.modulesImportingTheApp,
      plain.moduleCycles,
      plain.looseModuleFiles,
    ]).toEqual([[], [], [], []]);
  });
});
