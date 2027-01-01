import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ramonda as forEsbuild } from "../esbuild";
import { ramonda as forVite } from "../vite";

/**
 * `@ramonda/build` upgraded and `@ramonda/core` left behind, which no version range stops. Measured with
 * build 0.6 beside core 0.30: fifteen `No matching export … for import "__state"`, none naming the cause.
 */
const WITH_STATE = `import { Component, state } from "@ramonda/core";
export class Counter extends Component { @state count = 0; render() { return null; } }
`;
const TOLD = /newer @ramonda\/core than the 0\.30\.0 this app has.*Upgrade the two together/s;

let app = "";
const core = (runtime: string | undefined, version = "0.30.0") => {
  const folder = join(app, "node_modules", "@ramonda", "core");
  mkdirSync(join(folder, "dist"), { recursive: true });
  const entry = { import: { default: "./dist/jsx-runtime.js" } };
  writeFileSync(
    join(folder, "package.json"),
    JSON.stringify({ name: "@ramonda/core", version, type: "module", exports: { ".": entry, "./jsx-runtime": entry } }),
  );
  if (runtime !== undefined) writeFileSync(join(folder, "dist", "jsx-runtime.js"), runtime);
};
const OLD = "export const Component = class {}; export const state = () => {}; export const jsx = 1;";
const NEW = `${OLD} export const __state = 1, __write = 1, __stateNames = () => {};`;

beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), "ramonda-build-core-"));
  mkdirSync(join(app, "src", "deep"), { recursive: true });
});
afterEach(() => rmSync(app, { recursive: true, force: true }));

const withEsbuild = (code: string) => {
  const file = join(app, "src", "deep", "Counter.ts");
  writeFileSync(file, code);
  return build({ entryPoints: [file], bundle: true, write: false, logLevel: "silent", plugins: [forEsbuild()] });
};
const withVite = (code: string) =>
  forVite()[1].transform.handler.call(undefined, code, join(app, "src", "deep", "Counter.ts"));

describe("a core older than the `@state` this package writes", () => {
  test.each([
    ["esbuild", withEsbuild],
    ["Vite", withVite],
  ])("stops %s with what to do", async (_name, run) => {
    core(OLD);
    await expect(run(WITH_STATE)).rejects.toThrow(TOLD);
  });

  test("is seen again once it is upgraded, in the same process", async () => {
    core(OLD);
    await expect(withVite(WITH_STATE)).rejects.toThrow(TOLD);
    core(NEW, "0.31.0");
    await expect(withVite(WITH_STATE)).resolves.not.toBeNull();
    await expect(withEsbuild(WITH_STATE)).resolves.toBeDefined();
  });

  test("is no matter to a file with no `@state` field", async () => {
    core(OLD);
    await expect(withVite("export const one = 1;")).resolves.toBeNull();
  });

  test.each([
    ["not installed", () => {}],
    ["with no built file, as in a workspace", () => core(undefined)],
  ])("says nothing where core is %s", async (_what, arrange) => {
    arrange();
    await expect(withVite(WITH_STATE)).resolves.not.toBeNull();
  });
});
