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
import { afterAll, describe, expect, test } from "vitest";
import { ramondaCss } from "../adapters/esbuild";

/**
 * The esbuild adapter, measured by running esbuild.
 *
 * ## Why a real build rather than the plugin's hooks
 *
 * Every interesting thing here is an agreement with a bundler rather than a decision of our own:
 * whether an `onLoad` really runs before the built-in parser, whether a virtual module loaded as CSS
 * reaches the stylesheet, whether an error lands on the author's line. A test that called the hooks
 * itself would assert what this package believes and nothing about what esbuild does.
 */

/** The repository, whose `node_modules` a temp project resolves the package through. */
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

const roots: string[] = [];

/** A throwaway project, so a build has real files to resolve. */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "ramonda-css-esbuild-"));
  roots.push(root);
  /**
   * A `ramonda.css.ts` here is RUN, and its `import { kind } from "@ramonda/css/config"` has to
   * resolve. It used to, through `NODE_PATH` — which pnpm points at its hoisted
   * `.pnpm/node_modules`, an artefact of one machine's install history that a clean checkout does
   * not have. The REPOSITORY's, because a package does not contain itself.
   */
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(root, name), contents);
  return root;
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const build = (root: string, options: Parameters<typeof esbuild.build>[0] = {}) =>
  esbuild.build({
    entryPoints: [join(root, "index.tsx")],
    bundle: true,
    write: false,
    outdir: join(root, "dist"),
    jsx: "preserve",
    plugins: [ramondaCss()],
    external: ["@ramonda/css"],
    ...options,
  });

/** Everything a failed build said — the errors and the notes hanging under them. */
const spoken = (failure: esbuild.BuildFailure) =>
  (failure.errors ?? []).flatMap((one) => [one.text, ...(one.notes ?? []).map((note) => note.text)]).join("\n");

const outputs = (result: esbuild.BuildResult) =>
  Object.fromEntries((result.outputFiles ?? []).map((file) => [file.path.split(".").pop(), file.text]));

/**
 * WHICH BUILD THIS IS, which the config may be a function of.
 *
 * The note on `environmentOf` in `config.ts` records this exact failure and says it was fixed: a
 * config written `env.production ? ["px"] : ["px", "rem"]` *silently took the development branch of
 * every such config, in production builds included*. It was fixed for Vite, which is told its mode,
 * and left here — the adapter said *esbuild is not told which build this is*.
 *
 * It is told, twice, and both are how esbuild's own users say it. Measured, the same config and the
 * same block:
 *
 *     vite,    --mode production, NODE_ENV unset    refused
 *     esbuild, minify: true,      NODE_ENV unset    BUILT — `2rem` went in
 *
 * A project that builds with esbuild and does not set `NODE_ENV` shipped the loose half of its own
 * rules, with nothing said anywhere.
 */
describe("which build this is", () => {
  /** A config that is a function of the environment — the reason it is TypeScript rather than JSON. */
  const CONFIG = `export default (env) => ({ units: { length: env.production ? ["px"] : ["px", "rem"] } });\n`;
  /** Permitted in development, refused in production. */
  const APP = `const a = <div className={@@( padding-left: 2rem; )}>x</div>;\nexport default a;\n`;

  const underEsbuild = async (options: Parameters<typeof esbuild.build>[0], env: string | undefined) => {
    const root = project({ "index.tsx": APP, "ramonda.css.ts": CONFIG });
    const was = process.env.NODE_ENV;
    if (env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = env;
    try {
      await build(root, { absWorkingDir: root, ...options });
      return "built";
    } catch (failure) {
      return spoken(failure as esbuild.BuildFailure).includes("unit-not-allowed") ? "refused" : "refused (other)";
    } finally {
      if (was === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = was;
    }
  };

  test("`minify` is a production build, which is what esbuild's own users mean by it", async () => {
    expect(await underEsbuild({ minify: true }, undefined)).toBe("refused");
  });

  test("and so is `define` saying so, which is the unambiguous way to say it", async () => {
    expect(await underEsbuild({ define: { "process.env.NODE_ENV": '"production"' } }, undefined)).toBe("refused");
  });

  test("`NODE_ENV` still answers when the build says nothing", async () => {
    expect(await underEsbuild({}, "production")).toBe("refused");
    expect(await underEsbuild({}, "development")).toBe("built");
  });

  test("and a plain build with nothing set is development, which is the control", async () => {
    expect(await underEsbuild({}, undefined)).toBe("built");
  });

  /**
   * `define` OVERRIDES `minify`, because one is a statement and the other is an inference.
   *
   * Somebody minifying a development build has said `development` out loud, and this has to believe
   * them — otherwise the escape hatch is not one.
   */
  test("`define` saying development beats `minify`", async () => {
    expect(await underEsbuild({ minify: true, define: { "process.env.NODE_ENV": '"development"' } }, undefined)).toBe(
      "built",
    );
  });
});

describe("a build", () => {
  const APP = `const a = <div className={@@(\n  display: flex;\n  gap: 8px;\n)}>x</div>;\nexport default a;\n`;

  test("compiles the block, and the class is in both halves", async () => {
    const root = project({ "index.tsx": APP });
    const { js, css } = outputs(await build(root));

    expect(js).toMatch(/r-[0-9a-zA-Z][^"\s)]*/);
    expect(css).toContain("@layer ramonda");
    expect(css).toContain("display: flex");

    // The same classes in the JavaScript and in the stylesheet, which is the only thing that matters.
    // The literal holds them all, space separated, which is what a block compiles to.
    const named = (/"(r-[^"]+)"/.exec(js ?? "")?.[1] ?? "").split(" ");

    expect(named.length).toBeGreaterThan(0);
    // Except the marker a split puts in front of its pieces, which sets nothing and so has no rule —
    // see `markerFor`. `gap` splits, so it is there, and only it.
    const markers: string[] = named.filter((one) => one === "r-gap-");
    expect(markers).toEqual(["r-gap-"]);
    expect(css).not.toMatch(/\.r-gap-\s*\{/);
    for (const one of named.filter((one) => !markers.includes(one)))
      expect(css, `${one} is named by the JavaScript`).toContain(`.${one}`);
  });

  /**
   * esbuild heads each module's CSS with a comment naming it, and names a module in a namespace of
   * its own by the path it was resolved to. That path was absolute, so an unminified build — the
   * SSR template's — shipped `/Users/<name>/…` to every visitor, and two machines built two sheets.
   */
  test("the stylesheet does not carry the path of the machine that built it", async () => {
    const root = project({ "index.tsx": APP });
    const { css } = outputs(await build(root, { absWorkingDir: root }));

    expect(css).toContain("display: flex");
    expect(css).toContain("/* ramonda-css:index.tsx?ramonda-css.css */");
    expect(css).not.toContain(root);
    expect(css).not.toContain(realpathSync(root));
  });

  /**
   * A value that comes from data reaches CSS through a REGISTERED property now, and this is that
   * path all the way through a real build: the `@property` rule is in the stylesheet, the block
   * reads it by the generated name, and the name is a string in the JavaScript for a setter to use.
   */
  test("a registered property reaches the stylesheet, and its name reaches the JavaScript", async () => {
    const root = project({
      "index.tsx":
        `const w = @@property(\n  syntax: "<length>";\n  inherits: false;\n  initial-value: 0px;\n);\n` +
        `export const at = (v: string) => ({ [w]: v });\n` +
        `const a = <div className={@@(\n  border-left: var($(w)) solid red;\n)}>x</div>;\nexport default a;\n`,
    });
    const { js, css } = outputs(await build(root));

    expect(css).toMatch(/@property --r-[0-9a-zA-Z]+/);
    expect(css).toMatch(/var\(--r-[0-9a-zA-Z]+\)/);
    expect(js).toMatch(/"--r-[0-9a-zA-Z]+"/);
  });

  test("a file with no block is left exactly as esbuild had it", async () => {
    const root = project({ "index.tsx": `const a = 1;\nexport default a;\n` });
    const withPlugin = outputs(await build(root)).js;
    const without = outputs(await build(root, { plugins: [] })).js;

    expect(withPlugin).toBe(without);
  });

  /** The refusal has to arrive as a position in the author's file, not as a stack trace. */
  test("a block it cannot read is reported on the author's line", async () => {
    const root = project({ "index.tsx": `const a = <div className={@@(\n  $(whole);\n)}>x</div>;\n` });

    await expect(build(root)).rejects.toMatchObject({
      errors: [expect.objectContaining({ location: expect.objectContaining({ line: 2 }) })],
    });
  });

  /**
   * The same check the Vite plugin runs, and for the same reason: the class name is written into the
   * emitted JavaScript, so a rule that was renamed or dropped ships a page pointing at nothing.
   */
  test("what came back is checked against what the sheet promised", async () => {
    const root = project({ "index.tsx": APP });

    await expect(
      build(root, {
        // FIRST, because `onEnd` callbacks run in the order their plugins were registered — so a
        // minifier standing in for a real one has to have finished before the check looks.
        plugins: [
          {
            name: "rename-the-class",
            setup(build) {
              build.onEnd((result) => {
                for (const [index, file] of (result.outputFiles ?? []).entries()) {
                  if (!file.path.endsWith(".css")) continue;
                  const renamed = file.text.replace(/\.r-[0-9a-zA-Z]+/g, ".a1");
                  // biome-ignore lint/style/noNonNullAssertion: the array is the one just indexed.
                  result.outputFiles![index] = { ...file, text: renamed, contents: Buffer.from(renamed) };
                }
              });
            },
          },
          ramondaCss(),
        ],
      }),
    ).rejects.toThrow(/renamed or removed/);
  });
});

/**
 * The cost this option exists for, measured on 400 tiny modules with no block in any of them:
 * esbuild alone 11.4 ms, a plugin that does nothing but be asked +12%, and one that reads the file
 * +60%. **The read is the whole cost** — this package's own work on top of it is 0.3 µs/file. The
 * obvious fix is worse: handing the contents back claims the file, so no other `onLoad` plugin is
 * offered it and the loader has to be named, and contents returned with no loader are parsed as
 * plain JavaScript on every file.
 */
/**
 * A rebuild, which is what `esbuild.context()` gives a watch or a dev server — one plugin instance,
 * one sheet, and only the files that changed loaded again.
 */
describe("a rebuild", () => {
  test("a file that loses its last block does not leave the sheet promising its class", async () => {
    const root = project({
      "index.tsx": `import Card from "./Card";\nconst a = <div className={@@( display: flex; )}>{Card}</div>;\nexport default a;\n`,
      "Card.tsx": `const card = <div className={@@( color: red; )}>x</div>;\nexport default card;\n`,
    });

    const context = await esbuild.context({
      entryPoints: [join(root, "index.tsx")],
      bundle: true,
      write: false,
      outdir: join(root, "dist"),
      jsx: "preserve",
      plugins: [ramondaCss()],
      external: ["@ramonda/css"],
    });

    try {
      const { css } = outputs(await context.rebuild());
      expect(css).toContain("color: red");

      // The author deletes the block. The file still exists and is still imported.
      writeFileSync(join(root, "Card.tsx"), `const card = <div>x</div>;\nexport default card;\n`);

      /**
       * The rule is gone from the output because nothing imports Card's stylesheet any more — so a
       * sheet still holding it accuses post-processing of dropping a class the markup no longer
       * names. Nothing an author could act on, and the build fails.
       */
      const again = outputs(await context.rebuild());
      expect(again.css).not.toContain("color: red");
      expect(again.css).toContain("display: flex");
    } finally {
      await context.dispose();
    }
  });
});

/**
 * The same rebuild with `@ramonda/build`'s plugin beside this one. esbuild gives a file to ONE `onLoad`: listed
 * first, the build plugin compiles a file that has no block left — JSX in a `.tsx`, a `@state` field in a `.ts` —
 * and this plugin never reads it. Measured before the fix: the rebuild failed, the sheet still promising the class.
 * A file that changes and keeps its block stays on the sheet: a post-processing step that drops its rule in that
 * very rebuild is still caught.
 */
describe("a rebuild beside @ramonda/build's plugin", () => {
  const before = {
    "Card.tsx": `const card = <div className={@@( color: red; )}>x</div>;\nexport default card;\n`,
    "Card.ts":
      `import { Component, state } from "@ramonda/core";\n` +
      `export default class Card extends Component { @state n = 0; look = @@( color: red; ); }\n`,
  };
  const without = {
    "Card.tsx": `const card = <div>x</div>;\nexport default card;\n`,
    "Card.ts": `import { Component, state } from "@ramonda/core";\nexport default class Card extends Component { @state n = 0; }\n`,
  };
  const kept = {
    "Card.tsx": `const card = <div className={@@( color: red; )}>y</div>;\nexport default card;\n`,
    "Card.ts":
      `import { Component, state } from "@ramonda/core";\n` +
      `export default class Card extends Component { @state n = 1; look = @@( color: red; ); }\n`,
  };

  test.each([
    ["build first", "Card.tsx"],
    ["build first", "Card.ts"],
    ["css first", "Card.tsx"],
    ["css first", "Card.ts"],
  ] as const)("%s, %s: a block removed leaves the sheet, a block kept stays", async (order, name) => {
    const { ramonda } = await import("../../../build/src/esbuild");
    const root = project({
      "index.tsx": `import Card from "./Card";\nconst a = <div className={@@( display: flex; )}>{String(Card)}</div>;\nexport default a;\n`,
      [name]: before[name],
    });
    let strip = false;
    // FIRST, so it has finished before the check looks — see "what came back is checked against what the sheet
    // promised".
    const dropsRed = {
      name: "drops-red",
      setup(build: esbuild.PluginBuild) {
        build.onEnd((result) => {
          for (const [index, file] of (result.outputFiles ?? []).entries()) {
            if (!strip || !file.path.endsWith(".css")) continue;
            const text = file.text.replace(/\.r-c-red\s*\{[^}]*\}/g, "");
            // biome-ignore lint/style/noNonNullAssertion: the array is the one just indexed.
            result.outputFiles![index] = { ...file, text, contents: Buffer.from(text) };
          }
        });
      },
    };
    const plugins = order === "build first" ? [dropsRed, ramonda(), ramondaCss()] : [dropsRed, ramondaCss(), ramonda()];
    const context = await esbuild.context({
      entryPoints: [join(root, "index.tsx")],
      bundle: true,
      write: false,
      outdir: join(root, "dist"),
      format: "esm",
      plugins: plugins as esbuild.Plugin[],
      external: ["@ramonda/css", "@ramonda/core"],
    });
    try {
      const red = async () => outputs(await context.rebuild()).css?.includes("color: red");
      const first = await red();
      // The change that keeps the block, built with a step that drops its rule: the sheet still promises it.
      writeFileSync(join(root, name), kept[name]);
      strip = true;
      await expect(context.rebuild()).rejects.toThrow(/renamed or removed/);
      strip = false;
      const changedKept = await red();
      writeFileSync(join(root, name), without[name]);
      const removed = await red();
      expect({ first, changedKept, removed }).toEqual({ first: true, changedKept: true, removed: false });
    } finally {
      await context.dispose();
    }
  });
});

describe("what a file is loaded as", () => {
  /**
   * A block written as a VALUE can live in a `.ts` file, where there is no JSX at all — so the loader
   * cannot be "whatever holds JSX". esbuild picks one from the extension only when a plugin declines
   * the file, and this one does not decline a file it changed.
   */
  test("a value block in a .ts file is loaded as TypeScript", async () => {
    const root = project({
      "index.tsx": `import { panel } from "./styles";
export default <div className={panel}>x</div>;
`,
      "styles.ts": `const width: number = 4;
export const panel = @@(\n  gap: 4px;\n  when $(width) { padding: 8px; }\n);
`,
    });
    const { js, css } = outputs(await build(root));

    // The annotation is TypeScript, and a `ts` loader is what strips it rather than choking on it.
    expect(js).not.toContain(": number");
    expect(css).toMatch(/gap:\s*4px/);
  });

  test("a block in a .jsx file keeps its JSX", async () => {
    const root = project({
      "index.tsx": `import { c } from "./card";
export default c;
`,
      "card.jsx": `export const c = <div className={@@( display: flex; )}>x</div>;
`,
    });

    expect(outputs(await build(root)).js).toMatch(/r-[0-9a-zA-Z][^"\s)]*/);
  });
});

describe("what it does not read", () => {
  test("a dependency is left to esbuild, block or no block", async () => {
    const root = project({
      "index.tsx": `export default 1;
`,
    });
    const dep = join(root, "node_modules", "dep");
    mkdirSync(dep, { recursive: true });
    writeFileSync(join(dep, "package.json"), JSON.stringify({ name: "dep", version: "1.0.0", main: "index.js" }));
    writeFileSync(
      join(dep, "index.js"),
      `module.exports = 1;
`,
    );
    writeFileSync(
      join(root, "index.tsx"),
      `import d from "dep";
export default d;
`,
    );

    // The claim is that it built at all: a `node_modules` file read and handed back with a loader
    // this package chose is how a dependency stops compiling.
    expect(outputs(await build(root)).js).toContain("module.exports");
  });
});

describe("a build that writes to disk", () => {
  /**
   * `write: false` hands the output text to a plugin and is what the tests above use. A real build
   * writes, and then the only way to see what was written is the metafile — so that path is a
   * separate one, and a build with neither has nothing to check rather than everything to report.
   */
  test("is checked through the metafile", async () => {
    const root = project({
      "index.tsx": `const a = <div className={@@(\n  display: flex;\n)}>x</div>;
export default a;
`,
    });
    const result = await build(root, { write: true, metafile: true, outdir: join(root, "dist") });

    const css = Object.keys(result.metafile?.outputs ?? {}).find((path) => path.endsWith(".css"));
    expect(css).toBeDefined();
    expect(readFileSync(css as string, "utf8")).toContain("@layer ramonda");
  });

  test("and says nothing when it can see neither", async () => {
    const root = project({
      "index.tsx": `const a = <div className={@@( display: flex; )}>x</div>;
export default a;
`,
    });

    await expect(build(root, { write: true, metafile: false })).resolves.toBeDefined();
  });
});

describe("the filter", () => {
  test("a file outside it is compiled as if the plugin were not there", async () => {
    const root = project({
      "index.tsx": `import { b } from "./skipped";\nexport default b;\n`,
      "skipped.tsx": `export const b = <div className="x">y</div>;\n`,
    });

    const only = /index\.tsx$/;
    const { js } = outputs(await build(root, { plugins: [ramondaCss({ filter: only })] }));
    const { js: without } = outputs(await build(root, { plugins: [] }));

    expect(js).toBe(without);
  });
});

/**
 * WHICH config the build enforces. A review found it read from `process.cwd()`, which is where a
 * command was typed rather than where the source file lives — so in a monorepo the build and the
 * editor could hold two different files for one source file. The file being loaded is the anchor
 * now; see `configReader`.
 */
describe("which config a file is measured against", () => {
  const monorepo = () => {
    const repo = mkdtempSync(join(tmpdir(), "ramonda-esbuild-which-"));
    roots.push(repo);
    mkdirSync(join(repo, ".git"), { recursive: true });
    for (const name of ["web", "admin"]) mkdirSync(join(repo, "packages", name), { recursive: true });
    writeFileSync(join(repo, "packages", "web", "ramonda.css.ts"), `export default { units: { length: ["px"] } };\n`);
    writeFileSync(
      join(repo, "packages", "admin", "ramonda.css.ts"),
      `export default { units: { length: ["px", "em"] } };\n`,
    );
    const app = `const a = <div className={@@(\n  padding: 1em;\n)}>x</div>;\nexport default a;\n`;
    for (const name of ["web", "admin"]) writeFileSync(join(repo, "packages", name, "index.tsx"), app);
    return repo;
  };

  test("the package the file is in, whatever the working directory holds", async () => {
    const repo = monorepo();

    await expect(build(repo, { entryPoints: [join(repo, "packages", "web", "index.tsx")] })).rejects.toMatchObject({
      errors: [expect.objectContaining({ text: expect.stringContaining("px") })],
    });
  });

  test("and the package next door, in the same run, is allowed its own units", async () => {
    const repo = monorepo();

    const { css } = outputs(await build(repo, { entryPoints: [join(repo, "packages", "admin", "index.tsx")] }));

    // The shorthand reaches the sheet as its longhands, so the unit shows up on each of them.
    expect(css).toContain("padding-top: 1em");
  });
});

/**
 * **A `filter` ONE DIRECTORY TOO NARROW, and the error names nothing this package owns.**
 *
 * `filter` is the lever the cost note offers: point it at the tree that holds blocks and nothing else
 * is read. Its own words are accurate about what happens to a file it misses — *"compiled by esbuild
 * exactly as it would be with no plugin at all"* — and with no plugin, `@@(` is not JavaScript.
 * Measured, a filter covering `ui` on a project whose blocks are also in `other`:
 *
 *     Expected identifier but found "@"   at other/Panel.tsx:1
 *
 * That is the same sentence the Vite adapter's `config` hook exists to prevent — its note calls it
 * out by name — so the package already knows the message is unactionable. Here a person reaches it by
 * setting one option slightly wrong, and nothing in the error mentions this package at all.
 *
 * `onEnd` sees the build's errors, and whether a file holds a block is the cheap substring
 * `mayHoldABlock` already answers, so the hint is added where the other whole-build checks live.
 */
describe("a filter that misses a file holding a block", () => {
  test("says which file, and that the filter is why", async () => {
    const root = project({
      "index.tsx": `import { a } from "./ui/Card";\nimport { b } from "./other/Panel";\nconsole.log(a, b);\n`,
    });
    mkdirSync(join(root, "ui"), { recursive: true });
    mkdirSync(join(root, "other"), { recursive: true });
    writeFileSync(join(root, "ui", "Card.tsx"), `export const a = @@(\n  color: red;\n);\n`);
    writeFileSync(join(root, "other", "Panel.tsx"), `export const b = @@(\n  color: blue;\n);\n`);

    const failed = await build(root, { plugins: [ramondaCss({ filter: /ui\/.*\.tsx$/ })] }).catch(
      (error: unknown) => error as esbuild.BuildFailure,
    );

    // esbuild's own sentence stays; the hint hangs under it as a NOTE, so a reader sees both.
    const said = spoken(failed as esbuild.BuildFailure);
    expect(said).toContain('Expected identifier but found "@"');
    expect(said).toContain("Panel.tsx");
    expect(said).toContain("filter");
  });

  /**
   * **And with `absWorkingDir` set**, which is the only case where the path has to be resolved.
   *
   * esbuild reports a location relative to the build's working directory rather than as a path a
   * reader could open — measured, `../../../../../private/var/folders/…/other/Panel.tsx`. With the
   * directory left to the process it happens to resolve anyway, so a control could not see the
   * resolve fail. Set, it cannot: the hint reads a file that is not where the path says.
   */
  test("finds the file when the build has its own working directory", async () => {
    const root = project({
      "index.tsx": `import { b } from "./other/Panel";
console.log(b);
`,
    });
    mkdirSync(join(root, "other"), { recursive: true });
    writeFileSync(
      join(root, "other", "Panel.tsx"),
      `export const b = @@(
  color: blue;
);
`,
    );

    const failed = await build(root, {
      absWorkingDir: root,
      entryPoints: ["index.tsx"],
      outdir: "dist",
      plugins: [ramondaCss({ filter: /ui\/.*\.tsx$/ })],
    }).catch((error: unknown) => error as esbuild.BuildFailure);

    expect(spoken(failed as esbuild.BuildFailure)).toContain("filter");
  });

  /** And a build that fails for an ordinary reason gets no hint it cannot use. */
  test("says nothing extra about a file with no block in it", async () => {
    const root = project({
      "index.tsx": `import { a } from "./Plain";\nconsole.log(a);\n`,
      "Plain.ts": `export const a = ((((;\n`,
    });

    const failed = await build(root).catch((error: unknown) => error as esbuild.BuildFailure);

    expect(spoken(failed as esbuild.BuildFailure)).not.toContain("filter");
  });
});

/**
 * The plugin running codegen, which is the wiring rather than the mechanism.
 *
 * `generate.test.ts` proves the function. This proves somebody CALLS it — the distinction this
 * repository has already been caught by once, where `environmentOf` was correct, tested, and wired
 * to nothing, so every config took its development branch in production builds and said nothing.
 *
 * It has to happen before anything is resolved, because user code IMPORTS the generated module: run
 * it on the first file instead and that import has already failed.
 */
describe("codegen through the plugin", () => {
  test("the pair is written into the build's own root, before anything is resolved", async () => {
    const root = project({
      "index.tsx": `const a = <div className={@@( color: $color.primary.main; )}>x</div>;\nexport default a;\n`,
      "ramonda.css.ts": `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { primary: { main: "#3b82f6" } }) } };\n`,
    });

    await build(root, { absWorkingDir: root });

    expect(readFileSync(join(root, join("css-system", "tokens.css")), "utf8")).toContain(
      "--color-primary-main: #3b82f6;",
    );
    expect(readFileSync(join(root, join("css-system", "index.ts")), "utf8")).toContain("--color-primary-main");
  });

  test("a project with no config is built without one being invented", async () => {
    const root = project({
      "index.tsx": `const a = <div className={@@( color: red; )}>x</div>;\nexport default a;\n`,
    });

    await build(root, { absWorkingDir: root });

    expect(existsSync(join(root, join("css-system", "index.ts")))).toBe(false);
  });
});

/** A theme stylesheet setting a fixed token stops the esbuild build too — see `viteBuild.test.ts`. */
describe("a stylesheet setting a token", () => {
  const CONFIG_FIXED = `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $color: kind("color", { sunken: "#f3f4f6" }) } };\n`;

  test("a fixed one stops the build, at the file and line", async () => {
    const root = project({
      "index.tsx": `import "./theme.css";\nexport const x = 1;\n`,
      "theme.css": `[data-theme="dark"] {\n  --color-sunken: #111827;\n}\n`,
      "ramonda.css.ts": CONFIG_FIXED,
    });

    const failure = await build(root).then(
      () => undefined,
      (error: esbuild.BuildFailure) => error,
    );

    expect(failure).toBeDefined();
    expect(spoken(failure as esbuild.BuildFailure)).toContain("`$color.sunken` is declared without a `range`");
    expect(failure?.errors[0].location).toMatchObject({ line: 2, column: 2 });
  });

  test("and one that sets nothing declared builds, through esbuild's own css loader", async () => {
    const root = project({
      "index.tsx": `import "./theme.css";\nexport const x = 1;\n`,
      "theme.css": `.x { --brand: red; color: var(--color-sunken); }\n`,
      "ramonda.css.ts": CONFIG_FIXED,
    });

    const result = await build(root);

    expect(outputs(result).css).toContain("--brand: red");
  });
});

/**
 * A relative `url( … )` in a block, through esbuild. Review round 2 measured it failing a build
 * with the file right there — *Could not resolve "./img/a.png"* — because the block's stylesheet is
 * loaded from a namespace of its own and esbuild had no folder to read the path from. It is read from
 * the folder of the file that holds the block, as Vite reads it and as `url-not-found` checks it.
 */
test("a relative url() in a block resolves beside the file that holds it", async () => {
  const root = project({
    "index.tsx": `export const x = @@( background: url("./a.png"); );\n`,
    "a.png": "PNG",
  });

  const result = await build(root, { loader: { ".png": "dataurl" } });

  expect(outputs(result).css).toContain("url(data:image/png,PNG)");
});

/**
 * What esbuild does with a LAZILY-loaded module's rules, which the docs say in so many words.
 *
 * Vite gives a code-split module its own stylesheet and loads it with the module. esbuild writes
 * the lazy module's rules into the ENTRY's stylesheet as well, and no JavaScript chunk loads a
 * stylesheet at all — so a build there links one sheet holding everything. Nothing goes missing,
 * and nothing is held back. Pinned, because a page saying so is wrong the day esbuild changes.
 */
describe("a code-split build", () => {
  test("puts a lazy module's rules in the entry's stylesheet", async () => {
    const root = project({
      "index.tsx": `const a = @@( color: red; );\nexport const go = () => import("./Heavy").then((m) => m.b + a);\n`,
      "Heavy.tsx": `export const b = @@( outline-color: blue; );\n`,
    });
    const result = await build(root, { splitting: true, format: "esm" });
    const files = (result.outputFiles ?? []).map((file) => ({
      name: file.path.split("/").pop() ?? "",
      text: file.text,
    }));
    const entry = files.find((one) => one.name === "index.css");

    expect(entry?.text).toContain("outline-color: blue");
    for (const one of files.filter((each) => each.name.endsWith(".js"))) expect(one.text).not.toMatch(/\.css\b/);
  });
});

/**
 * The two whole-build questions, asked of a REAL build — before this, only `Sheet` was asked, so
 * nothing showed the bundler reached them. Found in review: the changeset said "the build stops on it".
 */
describe("a name the whole build has to know", () => {
  test("a `@container` asking for a name nothing gives stops the build", async () => {
    const root = project({
      "index.tsx":
        "export const a = <div className={@@( @container cardx (min-width: 20rem) { color: red; } )}>x</div>;\n",
    });
    const failed = await build(root).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(spoken(failed as esbuild.BuildFailure)).toContain("nothing in this build names a container `cardx`");
  });

  test("and one a block names builds", async () => {
    const root = project({
      "index.tsx":
        "export const l = <div className={@@( container: cardx / inline-size; )}>x</div>;\n" +
        "export const a = <div className={@@( @container cardx (min-width: 20rem) { color: red; } )}>x</div>;\n",
    });
    await expect(build(root)).resolves.toBeDefined();
  });

  test("a `var()` nothing sets stops the build too", async () => {
    const root = project({ "index.tsx": "export const a = <div className={@@( color: var(--nobody); )}>x</div>;\n" });
    const failed = await build(root).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(spoken(failed as esbuild.BuildFailure)).toContain("nothing in this build sets `--nobody`");
  });
});

/** Found in review: the rule is a build error like every other — asked of a real build, not assumed. */
test("a container named without its type stops the build", async () => {
  const root = project({ "index.tsx": "export const a = <div className={@@( container: card; )}>x</div>;\n" });
  const failed = await build(root).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(spoken(failed as esbuild.BuildFailure)).toContain("container-without-a-type");
});

/**
 * With `@ramonda/build`'s plugin beside it, a file holding a block is JSX-compiled too (bug list #30).
 *
 * esbuild hands each file to ONE `onLoad`. The compiler cannot read a block — it is not JavaScript — and
 * passed the file on; this plugin then loaded it as plain JSX, so every file with a style in it lost the
 * compile, in either order. Vite chains the two transforms; esbuild cannot, so the build plugin offers
 * its compile step on its plugin object and this one runs it on what it produced. Measured with the real
 * plugin, from its source: neither package depends on the other.
 */
describe("beside @ramonda/build's plugin", () => {
  const files = {
    "index.tsx": `export const styled = <div className={@@( color: red; )}><b>{1}</b></div>;\n`,
    "plain.tsx": `export const plain = <div><b>{1}</b></div>;\n`,
  };

  test.each(["build first", "css first"])("a file with a block is compiled as one without, %s", async (order) => {
    const { ramonda } = await import("../../../build/src/esbuild");
    const root = project(files);
    const compiled = async (entry: string, plugins: unknown[]) => {
      const result = await build(root, {
        entryPoints: [join(root, entry)],
        jsx: undefined,
        format: "esm",
        plugins: plugins as esbuild.Plugin[],
        external: ["@ramonda/css", "@ramonda/core"],
      });
      return outputs(result).js?.includes("__ramondaTemplate");
    };
    const plugins = () => (order === "build first" ? [ramonda(), ramondaCss()] : [ramondaCss(), ramonda()]);
    expect({ styled: await compiled("index.tsx", plugins()), plain: await compiled("plain.tsx", plugins()) }).toEqual({
      styled: true,
      plain: true,
    });

    // And the style is still the page's: the rule is in the stylesheet, and the compiled markup names it.
    const styled = outputs(
      await build(root, {
        jsx: undefined,
        format: "esm",
        plugins: plugins() as esbuild.Plugin[],
        external: ["@ramonda/css", "@ramonda/core"],
      }),
    );
    const rule = /\.([\w-]+)\s*\{\s*color:\s*red/.exec(styled.css ?? "");
    expect(rule?.[1]).toBeDefined();
    expect(styled.js).toContain(rule?.[1]);
  });

  test("a build plugin told not to compile leaves the block's file to esbuild", async () => {
    const { ramonda } = await import("../../../build/src/esbuild");
    const root = project(files);
    const result = await build(root, {
      jsx: undefined,
      format: "esm",
      plugins: [ramonda({ compile: false }), ramondaCss()] as esbuild.Plugin[],
      external: ["@ramonda/css", "@ramonda/core"],
    });
    expect(outputs(result).js?.includes("__ramondaTemplate")).toBe(false);
  });
});
