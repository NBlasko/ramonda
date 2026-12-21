import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import ts from "typescript";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ramondaCss as esbuildPlugin } from "../adapters/esbuild";
import { ramondaCss as vitePlugin } from "../adapters/vite";
import { ConfigError } from "../config/config";
import { kind } from "../config/declared";
import { readsItsTokens, writeGenerated } from "../config/generate";
import { packageNameFor, proveNeeds, readsGenerated, unmetNeeds } from "../config/proof";

/**
 * Rule 2 of DESIGN.md "A block in a package": the app proves every need of a package it takes styles
 * from. A need the app does not declare compiles to a `var()` nothing sets, and the page rendered
 * unstyled with every gate green.
 */

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

const roots: string[] = [];
afterEach(() => {
  for (const one of roots.splice(0)) rmSync(one, { recursive: true, force: true });
});

const app = (tokens: Record<string, unknown>) => ({ tokens }) as never;
const pkg = (needs: Record<string, unknown>) => ({ needs }) as never;

describe("unmetNeeds", () => {
  test("every need declared, with its kind: nothing to say", () => {
    expect(
      unmetNeeds(
        pkg({ $color: kind("color", ["surface", "primary.main"]) }),
        "/repo/packages/league/ramonda.css.ts",
        app({ $color: kind("color", { surface: "#fff", primary: { main: "#00f" } }) }),
        "/repo/ramonda.css.ts",
      ),
    ).toEqual([]);
  });

  test("a missing need names the package, the token and the line to add", () => {
    const [said, ...rest] = unmetNeeds(
      pkg({ $color: kind("color", ["surface", "primary.main"]) }),
      "/nowhere/league/ramonda.css.ts",
      app({ $color: kind("color", { surface: "#fff" }) }),
      "/repo/ramonda.css.ts",
    );
    expect(rest).toEqual([]);
    expect(said).toContain("league needs $color.primary.main (a color)");
    expect(said).toContain("declares no $color.primary.main");
    expect(said).toContain('Add it: $color: kind("color", { …, primary: { …, main: "…" } })');
  });

  test("a need of another kind is said, with both kinds", () => {
    const [said] = unmetNeeds(
      pkg({ $space: kind("length", ["gap"]) }),
      "/nowhere/league/ramonda.css.ts",
      app({ $space: kind("color", { gap: "#fff" }) }),
      "/repo/ramonda.css.ts",
    );
    expect(said).toContain("needs $space.gap as a length");
    expect(said).toContain("declares it as a color");
  });

  test("a narrower kind meets a wider need, and not the other way round", () => {
    const meets = (needed: string, declared: string, value: string | number) =>
      unmetNeeds(
        pkg({ $x: kind(needed as never, ["y"]) }),
        "/nowhere/p/ramonda.css.ts",
        app({ $x: kind(declared as never, { y: value } as never) }),
        "/repo/ramonda.css.ts",
      ).length === 0;
    expect(meets("length-percentage", "length", "8px")).toBe(true);
    expect(meets("length-percentage", "percentage", "50%")).toBe(true);
    expect(meets("number", "integer", 2)).toBe(true);
    expect(meets("any", "color", "#fff")).toBe(true);
    // CSS's `<image>` takes a `<url>` (review round 2), and the message says "a url".
    expect(meets("image", "url", "url(a.png)")).toBe(true);
    expect(meets("length", "length-percentage", "8px")).toBe(false);
    expect(meets("integer", "number", 2)).toBe(false);
  });

  test("a group where a token is needed, or one token where a group is, is said as that", () => {
    const [group] = unmetNeeds(
      pkg({ $color: kind("color", ["primary"]) }),
      "/nowhere/p/ramonda.css.ts",
      app({ $color: kind("color", { primary: { main: "#00f" } }) }),
      "/repo/ramonda.css.ts",
    );
    expect(group).toContain("declares $color.primary as a group of tokens");
    const [token] = unmetNeeds(
      pkg({ $color: kind("color", ["primary.main"]) }),
      "/nowhere/p/ramonda.css.ts",
      app({ $color: kind("color", { primary: "#00f" }) }),
      "/repo/ramonda.css.ts",
    );
    expect(token).toContain("declares $color.primary as one token");
  });

  test("an app with no tokens has none of the needs", () => {
    expect(
      unmetNeeds(
        pkg({ $color: kind("color", ["surface"]) }),
        "/nowhere/p/ramonda.css.ts",
        {} as never,
        "/r/ramonda.css.ts",
      ),
    ).toHaveLength(1);
  });

  test("the package is called by its package.json name, or its folder's", () => {
    const root = mkdtempSync(join(tmpdir(), "ramonda-proof-name-"));
    roots.push(root);
    mkdirSync(join(root, "named"));
    writeFileSync(join(root, "named", "package.json"), JSON.stringify({ name: "@acme/league" }));
    expect(packageNameFor(join(root, "named", "ramonda.css.ts"))).toBe("@acme/league");
    mkdirSync(join(root, "bare"));
    expect(packageNameFor(join(root, "bare", "ramonda.css.ts"))).toBe("bare");
  });

  test("proveNeeds throws a ConfigError with every unmet need, and proves a met pair once", () => {
    const needs = pkg({ $color: kind("color", ["surface", "accent"]) });
    expect(() => proveNeeds(needs, "/nowhere/p/ramonda.css.ts", app({}), "/r/ramonda.css.ts")).toThrow(ConfigError);
    try {
      proveNeeds(needs, "/nowhere/p/ramonda.css.ts", app({}), "/r/ramonda.css.ts");
    } catch (error) {
      expect(String((error as Error).message)).toContain("needs 2: $color.surface, $color.accent");
    }
    const met = app({ $color: kind("color", { surface: "#fff", accent: "#0f0" }) });
    expect(() => proveNeeds(needs, "/nowhere/p/ramonda.css.ts", met, "/r/ramonda.css.ts")).not.toThrow();
  });
});

/** An app at the root, a package under `packages/league` reading `$color.surface` and `$space.gap`. */
function monorepo(appTokens: string): string {
  const root = mkdtempSync(join(tmpdir(), "ramonda-proof-"));
  roots.push(root);
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  write(
    "ramonda.css.ts",
    `import { kind } from "@ramonda/css/config";\nexport default { tokens: { ${appTokens} } };\n`,
  );
  write(
    "packages/league/ramonda.css.ts",
    `import { kind } from "@ramonda/css/config";\nexport default { needs: { $color: kind("color", ["surface"]), $space: kind("length", ["gap"]) } };\n`,
  );
  write("packages/league/package.json", JSON.stringify({ name: "league" }));
  write(
    "packages/league/Card.tsx",
    "export const Card = () => <div className={@@( background: $color.surface; padding: $space.gap; )}>x</div>;\n",
  );
  write("index.tsx", `import { Card } from "./packages/league/Card";\nexport default Card;\n`);
  writeGenerated(root, ts);
  writeGenerated(join(root, "packages", "league"), ts);
  return root;
}

const MET = `$color: kind("color", { surface: "#fff" }), $space: kind("length", { gap: "8px" })`;
const UNMET = `$color: kind("color", { surface: "#fff" })`;

describe("the esbuild plugin", () => {
  const build = (root: string) =>
    esbuild.build({
      entryPoints: [join(root, "index.tsx")],
      absWorkingDir: root,
      bundle: true,
      write: false,
      outdir: join(root, "dist"),
      jsx: "preserve",
      plugins: [esbuildPlugin()],
      external: ["@ramonda/css"],
    });

  test("builds a package whose needs the app meets", async () => {
    await expect(build(monorepo(MET))).resolves.toBeDefined();
  });

  test("stops at a need the app does not meet, naming it", async () => {
    await expect(build(monorepo(UNMET))).rejects.toMatchObject({
      errors: [expect.objectContaining({ text: expect.stringContaining("league needs $space.gap (a length)") })],
    });
  });
});

describe("the Vite plugin", () => {
  const transform = (root: string) => {
    const plugin = vitePlugin();
    plugin.config.call({}, { root }, { command: "build" });
    const handler = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
    const file = join(root, "packages", "league", "Card.tsx");
    return () =>
      handler.call(
        {},
        "export const Card = () => <div className={@@( background: $color.surface; padding: $space.gap; )}>x</div>;\n",
        file,
      );
  };

  test("transforms a package whose needs the app meets", () => {
    expect(transform(monorepo(MET))()).not.toBeNull();
  });

  test("stops at a need the app does not meet, naming it", () => {
    expect(transform(monorepo(UNMET))).toThrow("league needs $space.gap (a length)");
  });
});

/**
 * A package file with no block that reads its generated module is proved by the builds as by the
 * check: proved only beside a block, a `toStyle` reading `$color.surface` shipped a `var()` nothing
 * set while `ramonda-css` reported it (review round 1).
 */
describe("a package file that only imports its generated module", () => {
  const USES = `import { $space } from "./css-system";\nexport const gap: string = $space.gap;\n`;

  test("stops the esbuild build", async () => {
    const root = monorepo(UNMET);
    writeFileSync(join(root, "packages", "league", "uses.ts"), USES);
    writeFileSync(join(root, "index.tsx"), `import { gap } from "./packages/league/uses";\nexport default gap;\n`);
    await expect(
      esbuild.build({
        entryPoints: [join(root, "index.tsx")],
        absWorkingDir: root,
        bundle: true,
        write: false,
        outdir: join(root, "dist"),
        plugins: [esbuildPlugin()],
        external: ["@ramonda/css"],
      }),
    ).rejects.toMatchObject({
      errors: [expect.objectContaining({ text: expect.stringContaining("league needs $space.gap (a length)") })],
    });
  });

  test("stops the Vite transform", () => {
    const root = monorepo(UNMET);
    const plugin = vitePlugin();
    plugin.config.call({}, { root }, { command: "build" });
    const handler = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
    expect(() => handler.call({}, USES, join(root, "packages", "league", "uses.ts"))).toThrow(
      "league needs $space.gap",
    );
  });
});

/** A build that finds no app says so for a file with no block too: silent, it shipped an unset `var()` (round 2). */
/**
 * Beside `@ramonda/build`'s plugin, which loads every file it compiles — JSX in a `.tsx`, a `@state` field in a
 * `.ts` — so esbuild gives that file to no other `onLoad`. Listed first, it took those files from this plugin's
 * proof, and a package file reading a token the app does not declare built; now it runs this plugin's proof step.
 */
describe("a package file the build's plugin compiles, in either order", () => {
  const FILES = [
    ["JSX in a .tsx", "uses.tsx", `import { $space } from "./css-system";\nexport const gap = <i>{$space.gap}</i>;\n`],
    [
      "a @state field in a .ts",
      "uses.ts",
      `import { $space } from "./css-system";\nimport { Hook, state } from "@ramonda/core";\nexport class Gap extends Hook {\n  @state gap: string = $space.gap;\n}\n`,
    ],
    [
      "nothing to compile, in a .ts",
      "uses.ts",
      `import { $space } from "./css-system";\nexport const gap: string = $space.gap;\n`,
    ],
  ] as const;

  test.each(
    FILES.flatMap(([what, file, code]) =>
      (["build first", "css first"] as const).map((order) => [what, order, file, code] as const),
    ),
  )("%s, %s: stops at the need the app does not meet", async (_what, order, file, code) => {
    const { ramonda } = await import("../../../build/src/esbuild");
    const root = monorepo(UNMET);
    writeFileSync(join(root, "packages", "league", file), code);
    writeFileSync(join(root, "index.tsx"), `import * as uses from "./packages/league/uses";\nexport default uses;\n`);
    await expect(
      esbuild.build({
        entryPoints: [join(root, "index.tsx")],
        absWorkingDir: root,
        bundle: true,
        write: false,
        outdir: join(root, "dist"),
        plugins: order === "build first" ? [ramonda(), esbuildPlugin()] : [esbuildPlugin(), ramonda()],
        external: ["@ramonda/css", "@ramonda/core", "@ramonda/core/*"],
      }),
    ).rejects.toMatchObject({
      errors: [expect.objectContaining({ text: expect.stringContaining("league needs $space.gap (a length)") })],
    });
  });

  test("met, the build's plugin still compiles the file, in either order", async () => {
    const { ramonda } = await import("../../../build/src/esbuild");
    const compiled: boolean[] = [];
    for (const order of ["build first", "css first"]) {
      const root = monorepo(MET);
      writeFileSync(join(root, "packages", "league", "uses.ts"), FILES[1][2]);
      writeFileSync(join(root, "index.tsx"), `import * as uses from "./packages/league/uses";\nexport default uses;\n`);
      const result = await esbuild.build({
        entryPoints: [join(root, "index.tsx")],
        absWorkingDir: root,
        bundle: true,
        write: false,
        outdir: join(root, "dist"),
        plugins: order === "build first" ? [ramonda(), esbuildPlugin()] : [esbuildPlugin(), ramonda()],
        external: ["@ramonda/css", "@ramonda/core", "@ramonda/core/*"],
      });
      compiled.push(result.outputFiles.some((out) => out.text.includes("__stateNames")));
    }
    expect(compiled).toEqual([true, true]);
  });
});

test("a file with no block, built with no app found, is warned about", async () => {
  const root = monorepo(MET);
  writeFileSync(
    join(root, "packages", "league", "uses.ts"),
    `import { $space } from "./css-system";\nexport const gap: string = $space.gap;\n`,
  );
  const nowhere = mkdtempSync(join(tmpdir(), "ramonda-proof-nowhere-"));
  roots.push(nowhere);
  const plugin = vitePlugin();
  plugin.config.call({}, { root: nowhere }, { command: "build" });
  const handler = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    handler.call(
      {},
      `import { $space } from "./css-system";\nexport const gap: string = $space.gap;\n`,
      join(root, "packages", "league", "uses.ts"),
    );
    expect(warn.mock.calls.map((one) => String(one[0])).join("\n")).toContain("no app's `ramonda.css.ts`");
  } finally {
    warn.mockRestore();
  }
});

test("a url's kind is said with its article", () => {
  const [said] = unmetNeeds(
    pkg({ $bg: kind("url", ["hero"]) }),
    "/nowhere/p/ramonda.css.ts",
    app({ $bg: kind("color", { hero: "#fff" }) }),
    "/r/ramonda.css.ts",
  );
  expect(said).toContain("needs $bg.hero as a url");
});

/**
 * The line to add goes INTO the group the app has: a second `$space` key replaces the first, and a
 * token of another kind is its own `kind( … )` inside it (review round 3).
 */
test("the advice adds to the app's group, never a second one", () => {
  const add = (needs: Record<string, unknown>, tokens: Record<string, unknown>) =>
    unmetNeeds(pkg(needs), "/nowhere/p/ramonda.css.ts", app(tokens), "/r/ramonda.css.ts")[0];
  expect(add({ $space: kind("number", ["ratio"]) }, { $space: kind("length", { gap: "8px" }) })).toContain(
    'Add it: $space: kind("length", { …, ratio: kind("number", "…") })',
  );
  expect(add({ $space: kind("length", ["inset"]) }, { $space: kind("length", { gap: "8px" }) })).toContain(
    'Add it: $space: kind("length", { …, inset: "…" })',
  );
  expect(add({ $space: kind("number", ["gap"]) }, { $space: kind("length", { gap: "8px" }) })).toContain(
    'Declare it as a number there — $space: kind("length", { …, gap: kind("number", "…") })',
  );
});

/** A package that renamed its generated folder is still proved by the builds (review round 3). */
test("a package with its own outDir is proved for a file that reads it", () => {
  const root = monorepo(UNMET);
  const league = join(root, "packages", "league");
  writeFileSync(
    join(league, "ramonda.css.ts"),
    `import { kind } from "@ramonda/css/config";\nexport default { outDir: "tokens", needs: { $color: kind("color", ["surface"]), $space: kind("length", ["gap"]) } };\n`,
  );
  writeGenerated(league, ts);
  const uses = `import { $space } from "./tokens";\nexport const gap: string = $space.gap;\n`;
  const plugin = vitePlugin();
  plugin.config.call({}, { root }, { command: "build" });
  const handler = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
  expect(() => handler.call({}, uses, join(league, "uses.ts"))).toThrow("league needs $space.gap");
});

/**
 * On the dev server, a saved config drops a file proved without a block as it drops one with a block:
 * kept only in `styled`, it was never transformed again, and a need removed from the app went unsaid
 * until a restart (review round 3).
 */
test("a saved config drops a file proved without a block", async () => {
  const root = monorepo(MET);
  const uses = join(root, "packages", "league", "uses.ts");
  const plugin = vitePlugin();
  plugin.config.call({}, { root }, { command: "serve" });
  const handler = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
  handler.call({}, `import { $space } from "./css-system";\nexport const gap: string = $space.gap;\n`, uses);
  const dropped: string[] = [];
  const hot = plugin.hotUpdate as unknown as (this: unknown, context: unknown) => Promise<unknown>;
  await hot.call(
    {},
    {
      file: join(root, "ramonda.css.ts"),
      read: async () => "",
      server: {
        moduleGraph: {
          getModuleById: (id: string) => ({ id }),
          invalidateModule: (one: { id: string }) => dropped.push(one.id),
        },
      },
    },
  );
  expect(dropped).toContain(uses);
});

/**
 * The generated module is found by RESOLVING a relative import against the real folder: its name in
 * the text took a hand-written `./theme` for it and missed `outDir: "."` (review rounds 3–7).
 */
test("a file reads the generated module only by an import that resolves to its folder", () => {
  const theme = "/p/src/theme";
  expect(readsGenerated(`import x from "./theme-utils";`, "/p/src/x.ts", theme)).toBe(false);
  expect(readsGenerated(`import { $a } from "./theme";`, "/p/src/x.ts", theme)).toBe(true);
  expect(readsGenerated(`import { $a } from "../theme/index";`, "/p/src/lib/x.ts", theme)).toBe(true);
  expect(readsGenerated(`import { $a } from "../theme/index.js";`, "/p/src/lib/x.ts", theme)).toBe(true);
  // A theme of its own beside the file is not the generated one (round 7).
  expect(readsGenerated(`import { x } from "./theme";`, "/p/src/lib/x.ts", theme)).toBe(false);
  expect(readsGenerated(`import { x } from "@acme/ui/theme";`, "/p/src/x.ts", theme)).toBe(false);
  expect(readsGenerated(`localStorage.getItem("theme");`, "/p/src/x.ts", theme)).toBe(false);
  expect(readsGenerated(`export { $a } from "./theme";`, "/p/src/x.ts", theme)).toBe(true);
  expect(readsGenerated(`const m = await import("./theme");`, "/p/src/x.ts", theme)).toBe(true);
  expect(readsGenerated(`const m = require("./theme");`, "/p/src/x.ts", theme)).toBe(true);
  // `outDir: "."`: the module is the config's own folder (round 7).
  for (const spec of [".", "./", "./index"])
    expect(readsGenerated(`import { $a } from "${spec}";`, "/p/uses.ts", "/p")).toBe(true);
});

/** A group of mixed kinds is not given an outer kind its plain tokens do not have (round 4). */
test("the advice does not restate a mixed group's kind", () => {
  const [said] = unmetNeeds(
    pkg({ $space: kind("length", ["pad"]) }),
    "/nowhere/p/ramonda.css.ts",
    app({ $space: kind("length", { ratio: kind("percentage", { x: "10%" }), gap: "8px" } as never) }),
    "/r/ramonda.css.ts",
  );
  expect(said).not.toContain('kind("percentage", {');
  expect(said).toContain('pad: kind("length", "…")');
});

/**
 * The nearest config IS the app, as the sheet lookup has it: one with no `tokens` proves every need
 * unmet, in one sentence that says what to do if it is not the app's. Round 4 skipped it as "shared",
 * and a page shipped with every need unset behind a warning (round 5).
 */
test("an app's config with no tokens meets no need, said once", () => {
  const root = monorepo(MET);
  writeFileSync(join(root, "ramonda.css.ts"), `export default { properties: { "<color>": { hardcoded: false } } };\n`);
  const plugin = vitePlugin();
  plugin.config.call({}, { root }, { command: "build" });
  const handler = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
  const run = () =>
    handler.call(
      {},
      "export const Card = () => <div className={@@( background: $color.surface; padding: $space.gap; )}>x</div>;\n",
      join(root, "packages", "league", "Card.tsx"),
    );
  expect(run).toThrow("declares no tokens, and league needs 2: $color.surface, $space.gap");
  expect(run).toThrow("If it is not the app's config, run from the app's folder");
});

/** An `outDir` with a trailing slash is the same folder (review round 8). */
test("a trailing slash in outDir still finds the generated module", () => {
  const root = mkdtempSync(join(tmpdir(), "ramonda-proof-slash-"));
  roots.push(root);
  writeFileSync(join(root, "ramonda.css.ts"), `export default { outDir: "theme/", needs: {} };\n`);
  expect(
    readsItsTokens(`import { $a } from "../theme";`, join(root, "src", "x.ts"), join(root, "ramonda.css.ts")),
  ).toBe(true);
});

/** In `--watch`, an unmet need's error watches both configs, so fixing the app's rebuilds (round 8). */
test("an unmet need in esbuild clears in watch mode when the app's config is fixed", async () => {
  const root = monorepo(UNMET);
  const ends: number[] = [];
  let settle: () => void = () => {};
  const passed = new Promise<void>((done) => {
    settle = done;
  });
  const spy: esbuild.Plugin = {
    name: "spy",
    setup(build) {
      build.onEnd((result) => {
        ends.push(result.errors.length);
        if (ends.length > 1 && result.errors.length === 0) settle();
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
    expect(ends[0]).toBeGreaterThan(0);
    writeFileSync(
      join(root, "ramonda.css.ts"),
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { ${MET} } };\n`,
    );
    writeGenerated(root, ts);
    await Promise.race([
      passed,
      new Promise((_, fail) => setTimeout(() => fail(new Error(`no clean rebuild: ${ends}`)), 10_000)),
    ]);
  } finally {
    await context.dispose();
  }
}, 30_000);

/** A file with no block whose proof FAILED is dropped by a saved config too (review round 9). */
test("a saved config drops a file whose proof failed", async () => {
  const root = monorepo(UNMET);
  const uses = join(root, "packages", "league", "uses.ts");
  const plugin = vitePlugin();
  plugin.config.call({}, { root }, { command: "serve" });
  const handler = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
  expect(() =>
    handler.call({}, `import { $space } from "./css-system";\nexport const gap: string = $space.gap;\n`, uses),
  ).toThrow("league needs $space.gap");
  const dropped: string[] = [];
  const hot = plugin.hotUpdate as unknown as (this: unknown, context: unknown) => Promise<unknown>;
  await hot.call(
    {},
    {
      file: join(root, "ramonda.css.ts"),
      read: async () => "",
      server: {
        moduleGraph: {
          getModuleById: (id: string) => ({ id }),
          invalidateModule: (one: { id: string }) => dropped.push(one.id),
        },
      },
    },
  );
  expect(dropped).toContain(uses);
});

/** In `--watch`, a passing build watches the configs too: a token removed from the app is said (round 9). */
// A passing file with NO block is handed on to esbuild: loading it here took it from every later plugin
// (round 10). It is proved again through the configs a file WITH a block watches — `configWatch.test.ts`.
test.each([["a file with a block", "./packages/league/Card"]])(
  "in esbuild watch mode, a token removed from the app's config stops %s",
  async (_, entry) => {
    const root = monorepo(MET);
    writeFileSync(
      join(root, "packages", "league", "uses.ts"),
      `import { $space } from "./css-system";\nexport const gap: string = $space.gap;\n`,
    );
    writeFileSync(join(root, "index.tsx"), `export * from "${entry}";\n`);
    const ends: number[] = [];
    let settle: () => void = () => {};
    const failed = new Promise<void>((done) => {
      settle = done;
    });
    const spy: esbuild.Plugin = {
      name: "spy",
      setup(build) {
        build.onEnd((result) => {
          ends.push(result.errors.length);
          if (ends.length > 1 && result.errors.length > 0) settle();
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
      expect(ends[0]).toBe(0);
      writeFileSync(
        join(root, "ramonda.css.ts"),
        `import { kind } from "@ramonda/css/config";\nexport default { tokens: { ${UNMET} } };\n`,
      );
      writeGenerated(root, ts);
      await Promise.race([
        failed,
        new Promise((_, fail) => setTimeout(() => fail(new Error(`no failing rebuild: ${ends}`)), 10_000)),
      ]);
    } finally {
      await context.dispose();
    }
  },
  30_000,
);

/** A passing file with no block is handed on: a later plugin's `onLoad` still sees it (review round 10). */
test("esbuild hands a proved file with no block on to the next plugin", async () => {
  const root = monorepo(MET);
  writeFileSync(
    join(root, "packages", "league", "uses.ts"),
    `import { $space } from "./css-system";\nexport const gap: string = $space.gap;\n`,
  );
  writeFileSync(join(root, "index.tsx"), `export * from "./packages/league/uses";\n`);
  const seen: string[] = [];
  const after: esbuild.Plugin = {
    name: "after",
    setup(build) {
      build.onLoad({ filter: /uses\.ts$/ }, (args) => {
        seen.push(args.path);
        return undefined;
      });
    },
  };
  await esbuild.build({
    entryPoints: [join(root, "index.tsx")],
    absWorkingDir: root,
    bundle: true,
    write: false,
    outdir: join(root, "dist"),
    plugins: [esbuildPlugin(), after],
    external: ["@ramonda/css"],
    logLevel: "silent",
  });
  // The real path: macOS's temp folder is `/private/var`, which esbuild resolves to.
  expect(seen).toEqual([realpathSync(join(root, "packages", "league", "uses.ts"))]);
});
