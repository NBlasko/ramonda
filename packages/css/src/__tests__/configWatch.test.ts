import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import ts from "typescript";
import { createServer } from "vite";
import { afterEach, describe, expect, test } from "vitest";
import { ramondaCss as esbuildPlugin } from "../adapters/esbuild";
import { ramondaCss as vitePlugin } from "../adapters/vite";
import { writeGenerated } from "../config/generate";

/**
 * A saved `ramonda.css.ts` while a build is watching.
 *
 * The config decides what a block compiles to — a property's allowed values, the tokens it may read,
 * what a package needs — so a save of it has to reach every file it decided something about. Before
 * this, esbuild's `--watch` watched no config at all unless a file was proved against a package's
 * needs, and Vite neither watched a package's config outside its root nor kept its own codegen out of
 * the package when one was saved.
 */

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

const roots: string[] = [];
afterEach(() => {
  for (const one of roots.splice(0)) rmSync(one, { recursive: true, force: true });
});

/** A project on disk with these files, codegen run for every folder that has a config. */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "ramonda-watch-"));
  roots.push(root);
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  for (const name of Object.keys(files)) {
    if (name.endsWith("ramonda.css.ts")) writeGenerated(dirname(join(root, name)), ts);
  }
  return root;
}

const config = (body: string) => `import { kind } from "@ramonda/css/config";\nexport default ${body};\n`;

/**
 * Starts esbuild in watch mode, waits for the first build, then makes each change in turn and waits
 * for the rebuild it causes — failing when none comes, which is what an unwatched config looks like.
 * The first build's errors, then each rebuild's.
 */
async function rebuildsAfter(root: string, changes: (() => void)[]): Promise<esbuild.Message[][]> {
  const ends: esbuild.Message[][] = [];
  const spy: esbuild.Plugin = {
    name: "spy",
    setup(build) {
      build.onEnd((result) => {
        ends.push(result.errors);
      });
    },
  };
  const context = await esbuild.context({
    entryPoints: [join(root, "index.tsx")],
    absWorkingDir: root,
    bundle: true,
    write: false,
    outdir: join(root, "dist"),
    jsx: "preserve",
    plugins: [esbuildPlugin(), spy],
    external: ["@ramonda/css"],
    logLevel: "silent",
  });
  try {
    await context.watch();
    await expect.poll(() => ends.length, { timeout: 10_000 }).toBeGreaterThan(0);
    for (const [index, change] of changes.entries()) {
      change();
      await expect.poll(() => ends.length, { timeout: 10_000 }).toBeGreaterThan(index + 1);
    }
    return ends.slice(0, changes.length + 1);
  } finally {
    await context.dispose();
  }
}

async function rebuildAfter(root: string, change: () => void) {
  const [first, after] = await rebuildsAfter(root, [change]);
  return { first, after };
}

const filesOf = (errors: esbuild.Message[]) => errors.map((one) => one.location?.file ?? "");

describe("esbuild, watching", () => {
  test("a saved config that narrows a property refuses the block that it allowed", async () => {
    const root = project({
      "ramonda.css.ts": config(`{ properties: { "letter-spacing": { values: ["8px"] } } }`),
      "Card.tsx": "export const Card = () => <div className={@@( letter-spacing: 8px; )}>x</div>;\n",
      "index.tsx": `export * from "./Card";\n`,
    });

    const { first, after } = await rebuildAfter(root, () => {
      writeFileSync(join(root, "ramonda.css.ts"), config(`{ properties: { "letter-spacing": { values: ["4px"] } } }`));
    });

    expect(first).toEqual([]);
    expect(filesOf(after).some((file) => file.endsWith("Card.tsx"))).toBe(true);
  }, 30_000);

  /** A refusal still watches its config, so putting the config back clears it (review round 1). */
  test("a block a saved config refused compiles again when the config is put back", async () => {
    const allow = (value: string) => config(`{ properties: { "letter-spacing": { values: ["${value}"] } } }`);
    const root = project({
      "ramonda.css.ts": allow("8px"),
      "Card.tsx": "export const Card = () => <div className={@@( letter-spacing: 8px; )}>x</div>;\n",
      "index.tsx": `export * from "./Card";\n`,
    });

    const [first, refused, back] = await rebuildsAfter(root, [
      () => writeFileSync(join(root, "ramonda.css.ts"), allow("4px")),
      () => writeFileSync(join(root, "ramonda.css.ts"), allow("8px")),
    ]);

    expect(first).toEqual([]);
    expect(refused.length).toBeGreaterThan(0);
    expect(back).toEqual([]);
  }, 30_000);

  /** The rebuild a saved config causes writes its codegen again, or the tokens it changed stay old (round 4). */
  test("a saved app config writes its tokens again on the rebuild", async () => {
    const gap = (value: string) => config(`{ tokens: { $space: kind("length", { gap: "${value}" }) } }`);
    const root = project({
      "ramonda.css.ts": gap("16px"),
      "Card.tsx": "export const Card = () => <div className={@@( padding: $space.gap; )}>x</div>;\n",
      "index.tsx": `export * from "./Card";\n`,
    });

    const { first, after } = await rebuildAfter(root, () => writeFileSync(join(root, "ramonda.css.ts"), gap("40px")));

    expect(first).toEqual([]);
    expect(after).toEqual([]);
    expect(readFileSync(join(root, "css-system", "tokens.css"), "utf8")).toContain("40px");
  }, 30_000);

  /** A config only codegen refuses — a token name no CSS variable can carry — fails the rebuild (round 5). */
  test("a saved config that codegen refuses fails the rebuild", async () => {
    const root = project({
      "ramonda.css.ts": config(`{ tokens: { $space: kind("length", { gap: "8px" }) } }`),
      "Card.tsx": "export const Card = () => <div className={@@( display: flex; )}>x</div>;\n",
      "index.tsx": `export * from "./Card";\n`,
    });

    const { first, after } = await rebuildAfter(root, () =>
      writeFileSync(join(root, "ramonda.css.ts"), config(`{ tokens: { $space: kind("length", { "a b": "8px" }) } }`)),
    );

    expect(first).toEqual([]);
    expect(after.length).toBeGreaterThan(0);
  }, 30_000);

  /** A nested config with tokens of its own, and no `needs`, is written on a rebuild as Vite writes it (round 5). */
  test("a saved nested config that is not a package writes its tokens again on the rebuild", async () => {
    const gap = (value: string) => config(`{ tokens: { $space: kind("length", { gap: "${value}" }) } }`);
    const root = project({
      "ramonda.css.ts": config(`{ tokens: {} }`),
      "packages/ui/ramonda.css.ts": gap("16px"),
      "packages/ui/Card.tsx": "export const Card = () => <div className={@@( padding: $space.gap; )}>x</div>;\n",
      "index.tsx": `export * from "./packages/ui/Card";\n`,
    });

    const { after } = await rebuildAfter(root, () =>
      writeFileSync(join(root, "packages", "ui", "ramonda.css.ts"), gap("40px")),
    );

    expect(after).toEqual([]);
    expect(readFileSync(join(root, "packages", "ui", "css-system", "tokens.css"), "utf8")).toContain("40px");
  }, 30_000);

  /** A half-typed config throws while it is read; it must still be watched, or the finished one never rebuilds (round 2). */
  test("a config saved half-written, then finished, rebuilds clean", async () => {
    const good = config(`{ properties: { "letter-spacing": { values: ["8px"] } } }`);
    const root = project({
      "ramonda.css.ts": good,
      "Card.tsx": "export const Card = () => <div className={@@( letter-spacing: 8px; )}>x</div>;\n",
      "index.tsx": `export * from "./Card";\n`,
    });

    const [first, broken, fixed] = await rebuildsAfter(root, [
      () => writeFileSync(join(root, "ramonda.css.ts"), "export default { properties: { \n"),
      () => writeFileSync(join(root, "ramonda.css.ts"), good),
    ]);

    expect(first).toEqual([]);
    expect(broken.length).toBeGreaterThan(0);
    expect(fixed).toEqual([]);
  }, 30_000);

  /**
   * Under `outDir: "src"` with no tokens, codegen writes no module, and the `index.ts` there is the
   * package's own — taken by the generated-module `onLoad`, its block was never compiled (round 2).
   */
  test("a hand-written index.ts in the outDir is not taken for the generated module", async () => {
    const root = project({
      "ramonda.css.ts": config(`{ outDir: "src", rules: {} }`),
      "src/index.ts": "export const card = @@( padding: 4px; );\n",
      "index.tsx": `export * from "./src/index";\n`,
    });
    const result = await esbuild.build({
      entryPoints: [join(root, "index.tsx")],
      absWorkingDir: root,
      bundle: true,
      write: false,
      outdir: join(root, "dist"),
      plugins: [esbuildPlugin()],
      external: ["@ramonda/css"],
      logLevel: "silent",
    });

    expect(result.errors).toEqual([]);
  });

  /**
   * A package file with no block, reading the package's tokens. esbuild loads it itself — taking it
   * here took it from every later plugin — so it cannot say what it watches. What it needs is on
   * every file that holds a block instead, and esbuild calls each plugin's `onLoad` again on a rebuild.
   */
  test.each([
    ["the app's config drops a token the package needs", "app"],
    ["the package's config needs a token the app lacks", "package"],
    // Imported BY the file with a block, so it is always loaded after that file said what it watches
    // (review round 1) — the order no set of configs seen so far can cover.
    ["the package's config needs a token the app lacks, and the file is imported by the page", "imported"],
  ])(
    "a file with no block is proved again when %s",
    async (_, which) => {
      const root = project({
        "ramonda.css.ts": config(
          `{ tokens: { $space: kind("length", { gap: "8px" }), $color: kind("color", { ink: "#000" }) } }`,
        ),
        "Page.tsx":
          which === "imported"
            ? `import { gap } from "./packages/league/uses";\nexport const Page = () => <main className={@@( color: $color.ink; )}>{gap}</main>;\n`
            : "export const Page = () => <main className={@@( color: $color.ink; )}>x</main>;\n",
        "packages/league/package.json": JSON.stringify({ name: "league" }),
        "packages/league/ramonda.css.ts": config(`{ needs: { $space: kind("length", ["gap"]) } }`),
        "packages/league/uses.ts": `import { $space } from "./css-system";\nexport const gap: string = $space.gap;\n`,
        "index.tsx":
          which === "imported"
            ? `export * from "./Page";\n`
            : `export * from "./Page";\nexport * from "./packages/league/uses";\n`,
      });

      const { first, after } = await rebuildAfter(root, () => {
        if (which === "app") {
          writeFileSync(join(root, "ramonda.css.ts"), config(`{ tokens: { $color: kind("color", { ink: "#000" }) } }`));
        } else {
          writeFileSync(
            join(root, "packages", "league", "ramonda.css.ts"),
            config(`{ needs: { $space: kind("length", ["gap"]), $radius: kind("length", ["round"]) } }`),
          );
        }
      });

      expect(first).toEqual([]);
      expect(filesOf(after).some((file) => file.endsWith("uses.ts"))).toBe(true);
    },
    30_000,
  );
});

describe("Vite, a package's config", () => {
  /** The app in `apps/web`, which is Vite's root, and the package beside it — outside the root, as in a monorepo. */
  const monorepo = () =>
    project({
      "apps/web/ramonda.css.ts": config(`{ tokens: { $space: kind("length", { gap: "8px" }) } }`),
      "packages/league/package.json": JSON.stringify({ name: "league" }),
      "packages/league/ramonda.css.ts": config(`{ needs: { $space: kind("length", ["gap"]) } }`),
      "packages/league/Card.tsx": "export const Card = () => <div className={@@( padding: $space.gap; )}>x</div>;\n",
    });

  /** The app writes only its own generated module (step 2); a package's comes from the package's own run. */
  test("a saved package config does not write codegen into the package", async () => {
    const root = monorepo();
    const app = join(root, "apps", "web");
    const generated = join(root, "packages", "league", "css-system");
    rmSync(generated, { recursive: true, force: true });
    const plugin = vitePlugin();
    plugin.config.call({}, { root: app }, { command: "serve" });

    const hot = plugin.hotUpdate as unknown as (this: unknown, context: unknown) => Promise<unknown>;
    await hot.call(
      {},
      {
        file: join(root, "packages", "league", "ramonda.css.ts"),
        read: async () => "",
        server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => {} } },
      },
    );

    expect(existsSync(generated)).toBe(false);
  });

  /**
   * A nested config that is NOT a package — tokens of its own, no `needs` — is the app's to write
   * codegen for, as it was before; only a package's is its own run's (round 2).
   */
  test("a saved nested config that is not a package still writes its tokens", async () => {
    const root = project({
      "ramonda.css.ts": config(`{ tokens: {} }`),
      "packages/ui/ramonda.css.ts": config(`{ tokens: { $space: kind("length", { gap: "16px" }) } }`),
    });
    const nested = join(root, "packages", "ui", "ramonda.css.ts");
    const plugin = vitePlugin();
    plugin.config.call({}, { root }, { command: "serve" });
    writeFileSync(nested, config(`{ tokens: { $space: kind("length", { gap: "40px" }) } }`));

    const hot = plugin.hotUpdate as unknown as (this: unknown, context: unknown) => Promise<unknown>;
    await hot.call(
      {},
      {
        file: nested,
        read: async () => "",
        server: { moduleGraph: { getModuleById: () => undefined, invalidateModule: () => {} } },
      },
    );

    expect(readFileSync(join(root, "packages", "ui", "css-system", "tokens.css"), "utf8")).toContain("40px");
  });

  /** Outside Vite's root nothing watches it, so a save of it would never reach `hotUpdate` at all. */
  /** The package's config, outside the root — and not the app's, which Vite watches itself (round 5). */
  test("a package file's transform watches the package's config, and leaves the app's to Vite", () => {
    const root = monorepo();
    const app = join(root, "apps", "web");
    const plugin = vitePlugin();
    plugin.config.call({}, { root: app }, { command: "serve" });
    const card = join(root, "packages", "league", "Card.tsx");
    const watched: string[] = [];
    const handler = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;

    handler.call(
      { addWatchFile: (file: string) => watched.push(file) },
      "export const Card = () => <div className={@@( padding: $space.gap; )}>x</div>;\n",
      card,
    );

    expect(watched).toEqual([join(root, "packages", "league", "ramonda.css.ts")]);
  });

  /** A package config that does not read throws before any proof; it must be watched anyway (round 3). */
  test("a package file still watches its config when the config does not read", () => {
    const root = monorepo();
    const app = join(root, "apps", "web");
    const own = join(root, "packages", "league", "ramonda.css.ts");
    writeFileSync(own, "export default { needs: { \n");
    const plugin = vitePlugin();
    plugin.config.call({}, { root: app }, { command: "serve" });
    const watched: string[] = [];
    const handler = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;

    expect(() =>
      handler.call(
        { addWatchFile: (file: string) => watched.push(file) },
        `import { space } from "./css-system";\nexport const gap = space.gap;\n`,
        join(root, "packages", "league", "uses.ts"),
      ),
    ).toThrow();
    expect(watched).toContain(own);
  });

  /** What a real dev server sends the client when the app's config is saved, with `main` loaded first. */
  async function sentOnConfigSave(main: string): Promise<unknown[]> {
    // The real path: Vite keys its graph by it, and a temporary directory on macOS is behind a symlink.
    const root = realpathSync(
      project({
        "ramonda.css.ts": config(`{ properties: {} }`),
        "runtime.js": "export const block = (...a) => a;\nexport const merge = (...a) => a;\n",
        "src/main.ts": main,
      }),
    );
    const server = await createServer({
      root,
      logLevel: "silent",
      server: { middlewareMode: true, ws: false, watch: null },
      plugins: [vitePlugin({ runtime: join(root, "runtime.js") }) as never],
    });
    const sent: unknown[] = [];
    (server.hot as unknown as { send: (payload: unknown) => void }).send = (payload) => {
      sent.push(payload);
    };
    try {
      await server.transformRequest("/src/main.ts");
      // What the browser does next for a module that imports the config: asks for the config.
      if (main.includes("ramonda.css.ts")) await server.transformRequest("/ramonda.css.ts");
      writeFileSync(join(root, "ramonda.css.ts"), config(`{ properties: { display: { values: ["flex"] } } }`));
      server.watcher.emit("change", join(root, "ramonda.css.ts"));
      await new Promise((settle) => setTimeout(settle, 300));
    } finally {
      await server.close();
    }
    return sent;
  }

  /**
   * A config Vite already watches — inside its root — is not handed to `addWatchFile` too: as a
   * watched dependency in the graph, its save went on to every module with a block, an update payload
   * each, where before the watch there was none (round 3, measured).
   */
  test("a saved app config sends no update to a module that only has a block", async () => {
    expect(
      await sentOnConfigSave(
        "const a = @@( display: flex; );\nexport default a;\nif (import.meta.hot) import.meta.hot.accept();\n",
      ),
    ).toEqual([]);
  }, 30_000);

  /** …and a module that really imports the config still gets the update it always got (round 5). */
  test("a saved app config still updates a module that imports it", async () => {
    const sent = await sentOnConfigSave(
      `import config from "../ramonda.css.ts";\nexport default config;\nif (import.meta.hot) import.meta.hot.accept();\n`,
    );
    expect(sent.length).toBeGreaterThan(0);
  }, 30_000);
});
