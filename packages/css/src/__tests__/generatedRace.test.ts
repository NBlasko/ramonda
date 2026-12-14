import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

/**
 * A file removed between "is it there?" and "how big is it?" — codegen removing a stale module while
 * the editor asks. Simulated by an `existsSync` that always says yes: the old two-call check then
 * threw ENOENT out of `getScriptSnapshot` (review round 16). Its own file, because the mock is the
 * whole module's.
 */
vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()), existsSync: () => true }));

const { propertiesFor, variablesSheetFor, writeGenerated } = await import("../config/generate");
const ts = (await import("typescript")).default;

let project: string;
afterEach(() => rmSync(project, { recursive: true, force: true }));

test("a generated file that is gone is nothing to import, and nothing throws", () => {
  project = mkdtempSync(join(tmpdir(), "ramonda-race-"));
  mkdirSync(join(project, "src"));
  writeFileSync(join(project, "ramonda.css.ts"), "export default {};\n");
  const block = join(project, "src", "Card.tsx");

  expect(propertiesFor(block)).toBeUndefined();
  expect(variablesSheetFor(block, () => ({}), project)).toBeUndefined();
});

/** The removal side: a leftover gone before it is read is no leftover (review round 17). */
test("a leftover that is gone before codegen reads it is not one, and nothing throws", () => {
  project = mkdtempSync(join(tmpdir(), "ramonda-race-"));
  writeFileSync(join(project, "ramonda.css.ts"), "export default { needs: {} };\n");

  expect(writeGenerated(project, ts).files).toEqual([]);
});
