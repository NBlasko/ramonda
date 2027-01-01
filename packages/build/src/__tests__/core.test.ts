import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BuildOptions, type Plugin, build } from "esbuild";
import { build as viteBuild, createServer } from "vite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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
    JSON.stringify({
      name: "@ramonda/core",
      version,
      type: "module",
      exports: { ".": entry, "./jsx-runtime": entry, "./jsx-dev-runtime": entry },
    }),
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

const withEsbuild = (code: string, alias?: Record<string, string>, more: Partial<BuildOptions> = {}) => {
  const file = join(app, "src", "deep", "Counter.ts");
  writeFileSync(file, code);
  return build({
    entryPoints: [file],
    bundle: true,
    write: false,
    logLevel: "silent",
    alias,
    plugins: [forEsbuild()],
    ...more,
  });
};
/** A real Vite build, so the resolver asked is Vite's. */
const withVite = (code: string, alias?: Record<string, string>, external?: RegExp[]) => {
  const file = join(app, "src", "deep", "Counter.ts");
  writeFileSync(file, code);
  return viteBuild({
    root: app,
    configFile: false,
    logLevel: "silent",
    resolve: { alias },
    plugins: [forVite()],
    build: { write: false, lib: { entry: file, formats: ["es"] }, rollupOptions: { external } },
  });
};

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
    await expect(withVite(WITH_STATE)).resolves.toBeDefined();
    await expect(withEsbuild(WITH_STATE)).resolves.toBeDefined();
  });

  test("is no matter to a file with no `@state` field", async () => {
    core(OLD);
    await expect(withVite("export const one = 1;")).resolves.toBeDefined();
  });

  /** A workspace beside a stale build of core, and a linked package with an old copy of its own. */
  test.each([
    ["esbuild", withEsbuild],
    ["Vite", withVite],
  ])("is not asked where %s is told to take another one", async (_name, run) => {
    core(OLD);
    const source = join(app, "core-src");
    mkdirSync(source);
    writeFileSync(join(source, "index.ts"), OLD);
    writeFileSync(join(source, "all.ts"), NEW);
    writeFileSync(join(source, "jsx-runtime.ts"), 'export * from "./all";');
    const alias = {
      "@ramonda/core/jsx-runtime": join(source, "jsx-runtime.ts"),
      "@ramonda/core/jsx-dev-runtime": join(source, "jsx-runtime.ts"),
      "@ramonda/core": join(source, "index.ts"),
    };
    await expect(run(WITH_STATE, alias)).resolves.toBeDefined();
  });

  test("is printed by esbuild's half, under esbuild's own errors, unless the build is silent", async () => {
    core(OLD);
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(withEsbuild(WITH_STATE)).rejects.toThrow(TOLD);
      expect(printed).not.toHaveBeenCalled();
      await expect(withEsbuild(WITH_STATE, undefined, { logLevel: "error" })).rejects.toThrow(TOLD);
      expect(printed.mock.calls).toEqual([[expect.stringMatching(TOLD)]]);
    } finally {
      printed.mockRestore();
    }
  });

  test("does not hide another error of the same build", async () => {
    core(OLD);
    const failed = await withEsbuild(`import "./gone";\n${WITH_STATE}`).catch((error) => error);
    expect(failed.message).toMatch(/Could not resolve "\.\/gone"/);
  });

  /** Each leaves core for whoever loads the output, or takes it from a place only the bundler knows. */
  test("is not asked in a build that does not load it", async () => {
    core(OLD);
    await expect(withEsbuild(WITH_STATE, undefined, { bundle: false })).resolves.toBeDefined();
    await expect(withEsbuild(WITH_STATE, undefined, { packages: "external" })).resolves.toBeDefined();
    await expect(withVite(WITH_STATE, undefined, [/node_modules/])).resolves.toBeDefined();
  });

  test("is not asked where an esbuild plugin points to another one", async () => {
    core(OLD);
    const other = join(app, "other.js");
    writeFileSync(other, NEW);
    const points: Plugin = {
      name: "points",
      setup: (b) => b.onResolve({ filter: /^@ramonda\/core/, namespace: "file" }, () => ({ path: other })),
    };
    await expect(withEsbuild(WITH_STATE, undefined, { plugins: [points, forEsbuild()] })).resolves.toBeDefined();
  });

  test.each([
    ["old", OLD],
    ["new", NEW],
  ])("is judged by Vite's dev server on its first request, when %s", async (age, runtime) => {
    core(runtime);
    writeFileSync(join(app, "src", "deep", "Counter.ts"), WITH_STATE);
    const server = await createServer({
      root: app,
      configFile: false,
      logLevel: "silent",
      plugins: [forVite()],
      server: { middlewareMode: true, ws: false },
      appType: "custom",
    });
    try {
      const asked = server.transformRequest("/src/deep/Counter.ts");
      if (age === "old") await expect(asked).rejects.toThrow(TOLD);
      else await expect(asked).resolves.not.toBeNull();
    } finally {
      await server.close();
    }
  });

  test("is not asked where nothing can answer", async () => {
    const [, compiler] = forVite();
    await expect(compiler.transform.handler.call(undefined, WITH_STATE, "/app/src/A.ts")).resolves.not.toBeNull();
  });
});
