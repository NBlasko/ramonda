import { afterEach, describe, expect, test } from "vitest";
import { ramondaCss } from "../adapters/vite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Temporary directories the scan tests write into, cleaned up after each one. */
const roots: string[] = [];
afterEach(() => {
  for (const one of roots.splice(0)) rmSync(one, { recursive: true, force: true });
});

/**
 * The plugin, exercised through the hooks Vite calls rather than through Vite.
 *
 * A real dev server is `prototype-testrunner.mjs`'s job and it already ran: **`enforce: "pre"` is a
 * requirement, not a preference** — without it the plugin runs after Vite's own esbuild step, which
 * has already refused the file. That measurement is what this shape is built around; everything
 * below is about what the hooks do once the ordering is right.
 */

/** What `load` handed back at once. It waits only for a running server's transform, and here there is no server. */
function atOnce<T>(loaded: T | Promise<T>): T {
  if (loaded instanceof Promise) throw new Error("the stylesheet waited, with no server to wait for");
  return loaded;
}

const cssText = (loaded: ReturnType<ReturnType<typeof ramondaCss>["load"]>): string | null => {
  const now = atOnce(loaded);
  return now === null || typeof now === "string" ? now : now.code;
};

/** Every hook this asserts on, narrowed off the structural plugin type. */
function hooks() {
  const plugin = ramondaCss();
  const transform = plugin.transform.handler as (this: unknown, code: string, id: string) => { code: string } | null;
  // The stylesheet's TEXT: in development `load` hands back a source map beside it, which the tests
  // of the map read on their own — see "a file's stylesheet, with its source map".
  const load = (id: string): string | null => cssText(plugin.load(id));
  const resolveId = plugin.resolveId as (this: unknown, id: string) => string | null;
  return { plugin, transform, load, resolveId };
}

const STYLED = `const a = <div className={@@( display: flex; )}>x</div>;\n`;

describe("where it sits in the pipeline", () => {
  test("before esbuild, which is a requirement rather than a preference", () => {
    // Measured in prototype-testrunner.mjs, both ways: without `pre` the plugin runs after Vite's
    // own esbuild step, which has already refused the file. The same ordering covers the dev server,
    // the build and the test runner, because all three transform through Vite.
    expect(ramondaCss().enforce).toBe("pre");
  });

  test("and it has a name a stack trace can carry", () => {
    expect(ramondaCss().name).toBe("ramonda-css");
  });
  test("its transform before every other one — `@ramonda/build`'s JSX compiler's too, listed before or after", () => {
    // The compiler parses the file, and a block is syntax no parser reads: run first, the compiler finds
    // nothing it can parse and leaves the whole file to the JSX transform. `@ramonda/build`'s own test runs
    // the two orders through a real Vite; this is the one field that puts this side of it right.
    expect(ramondaCss().transform.order).toBe("pre");
  });
});

describe("what it transforms", () => {
  test("a file with a block becomes valid TSX, with a map", () => {
    const { transform } = hooks();
    const result = transform.call({}, STYLED, "/src/Card.tsx");

    expect(result?.code).toContain("className={_s0}");
    expect(result).toHaveProperty("map");
  });

  test("a file with no block is handed on untouched", () => {
    const { transform } = hooks();

    expect(transform.call({}, `const a = <div>x</div>;\n`, "/src/Plain.tsx")).toBeNull();
  });

  test("a decorator is not a block, so that file is untouched too", () => {
    const { transform } = hooks();

    expect(transform.call({}, `class C {\n  @(dec) m() {}\n}\n`, "/src/Dec.ts")).toBeNull();
  });

  test.each([
    ["node_modules", "/project/node_modules/thing/index.js"],
    ["a virtual module of somebody else's", "\0virtual:something"],
    ["a stylesheet", "/src/app.css"],
    ["a json file", "/src/data.json"],
  ])("%s is not transformed", (_what, id) => {
    const { transform } = hooks();

    expect(transform.call({}, STYLED, id)).toBeNull();
  });

  test("a query string does not stop a file being recognised", () => {
    // Vite appends them: `?used`, `?v=hash`, `?worker`. A file that is skipped because of one is a
    // file whose blocks silently do not compile.
    const { transform } = hooks();

    expect(transform.call({}, STYLED, "/src/Card.tsx?v=deadbeef")?.code).toContain("className={_s0}");
  });
});

describe("the stylesheet, one module per file", () => {
  /**
   * The first design had ONE stylesheet for the whole app, imported by the entry. Measured on a real
   * build, that shipped no CSS at all: Rollup loaded the shared module before the styled file was
   * transformed, so the sheet was empty, and the build was green with an unstyled page. A bundler
   * does not wait for the transform to finish.
   *
   * Per file, the ordering cannot arise: the rules exist because that file was just read.
   */
  const cssOf = (file: string) => `${file}.ramonda-css.css`;

  test("a styled file gains an import of its own rules", () => {
    const { transform } = hooks();

    expect(transform.call({}, STYLED, "/src/Card.tsx")?.code).toContain(`import "/src/Card.tsx.ramonda-css.css";`);
  });

  test("a file with no block gains nothing, because it owns no rules", () => {
    const { transform } = hooks();

    expect(transform.call({}, `const a = <div>x</div>;\n`, "/src/Plain.tsx")).toBeNull();
  });

  test("the id is claimed, or Vite tries to read it off the disk", () => {
    const { resolveId } = hooks();

    expect(resolveId.call({}, cssOf("/src/Card.tsx"))).toBe(cssOf("/src/Card.tsx"));
  });

  test("anything else is left to the rest of the pipeline", () => {
    const { resolveId } = hooks();

    expect(resolveId.call({}, "./styles.css")).toBeNull();
  });

  test("it holds that file's rules, in a layer", () => {
    const { transform, load } = hooks();
    transform.call({}, STYLED, "/src/Card.tsx");

    const css = load(cssOf("/src/Card.tsx"));
    expect(css).toContain("@layer ramonda.");
    expect(css).toContain("display:flex;");
  });

  test("and nothing else is loaded by this plugin", () => {
    const { load } = hooks();

    expect(load("/src/Card.tsx")).toBeNull();
  });

  test("its own stylesheet coming back round is not transformed again", () => {
    const { transform } = hooks();

    expect(transform.call({}, "@layer ramonda { }", cssOf("/src/Card.tsx"))).toBeNull();
  });

  /**
   * Dedupe is the CLASS, and each file still serves the rule it names.
   *
   * The first design gave the rule an owner and let the second file emit nothing. Measured through a
   * real build: two lazily-loaded routes writing the same block produced one chunk with the rule and
   * one whose JavaScript named a class no stylesheet contained — unstyled, in production, silently.
   * What the duplicate costs is nothing whenever it is identical: Vite dedupes an asset by content,
   * and both routes came out pointing at one file.
   */
  test("a block written in two files is served by both of them", () => {
    const { transform, load } = hooks();
    transform.call({}, STYLED, "/src/One.tsx");
    transform.call({}, STYLED, "/src/Two.tsx");

    expect(load(cssOf("/src/One.tsx"))).toContain("display:flex;");
    expect(load(cssOf("/src/Two.tsx"))).toContain("display:flex;");
  });

  test("and the second file still gets the class, which is the point of deduping", () => {
    const { transform } = hooks();
    const one = transform.call({}, STYLED, "/src/One.tsx")?.code ?? "";
    const two = transform.call({}, STYLED, "/src/Two.tsx")?.code ?? "";

    const className = one.match(/r-[0-9a-zA-Z][^"\s)]*/)?.[0];
    expect(className).toBeDefined();
    expect(two).toContain(className as string);
  });
});

describe("a save, which is what a dev server does all day", () => {
  const cssOf = (file: string) => `${file}.ramonda-css.css`;

  test("a block the author deleted leaves the sheet with it", () => {
    const { transform, load } = hooks();
    transform.call({}, `const a = <div className={@@( display: flex; )}>x</div>;\n`, "/src/Card.tsx");
    transform.call({}, `const a = <div className={@@( display: grid; )}>x</div>;\n`, "/src/Card.tsx");

    const css = load(cssOf("/src/Card.tsx"));
    expect(css).toContain("display:grid;");
    expect(css).not.toContain("display:flex;");
  });

  /**
   * One file's edit cannot change what another file serves, and that is the point.
   *
   * It used to. A rule had an owner, ownership moved when the owner dropped the block, and a whole
   * mechanism existed to tell the file that gained it. **Measured through a real dev server, that
   * mechanism could not work:** the file that gained the rule had been transformed while it owned
   * nothing, so no stylesheet import was appended to it — and reloading a module nobody imports
   * delivers nothing. Editing one file took the styling off another, until a restart.
   *
   * A file serving every rule it names removes the question rather than answering it.
   */
  test("a file that drops a shared block takes nothing away from anyone else", () => {
    const reloaded: string[] = [];
    const context = {
      server: {
        moduleGraph: { getModuleById: (id: string) => ({ id }) },
        reloadModule: (module: { id: string }) => reloaded.push(module.id),
      },
    };
    const { transform, load } = hooks();

    transform.call(context, STYLED, "/src/One.tsx");
    transform.call(context, STYLED, "/src/Two.tsx");
    expect(load(cssOf("/src/Two.tsx"))).toContain("display:flex;");

    reloaded.length = 0;
    transform.call(context, `const a = <div>x</div>;\n`, "/src/One.tsx");

    expect(load(cssOf("/src/Two.tsx"))).toContain("display:flex;");
    // Nothing to tell anyone: Two's CSS is what it always was.
    expect(reloaded).toEqual([]);
  });

  test("a file whose own CSS did not move tells nobody anything", () => {
    const reloaded: string[] = [];
    const context = {
      server: {
        moduleGraph: { getModuleById: (id: string) => ({ id }) },
        reloadModule: (module: { id: string }) => reloaded.push(module.id),
      },
    };
    const { transform } = hooks();

    transform.call(context, STYLED, "/src/One.tsx");
    // Its own stylesheet is reloaded with its JavaScript, so it is never in this list.
    expect(reloaded).toEqual([]);

    transform.call(context, STYLED, "/src/One.tsx");
    expect(reloaded).toEqual([]);
  });

  test("a file that keeps some blocks and drops one leaves the other file alone", () => {
    const reloaded: string[] = [];
    const context = {
      server: {
        moduleGraph: { getModuleById: (id: string) => ({ id }) },
        reloadModule: (module: { id: string }) => reloaded.push(module.id),
      },
    };
    const { transform, load } = hooks();

    transform.call(
      context,
      `const a = <div className={@@( display: flex; )}>x</div>;\nconst b = <p className={@@( color: red; )}>y</p>;\n`,
      "/src/One.tsx",
    );
    transform.call(context, `const c = <div className={@@( color: red; )}>z</div>;\n`, "/src/Two.tsx");
    expect(load(cssOf("/src/Two.tsx"))).toContain("color:red;");

    reloaded.length = 0;
    // One.tsx keeps `display:flex` and drops `color:red`, so it still has blocks — a different path
    // from losing every one of them.
    transform.call(context, `const a = <div className={@@( display: flex; )}>x</div>;\n`, "/src/One.tsx");

    expect(load(cssOf("/src/Two.tsx"))).toContain("color:red;");
    expect(reloaded).toEqual([]);
  });

  test("and a build with no server does not reach for one", () => {
    const { transform } = hooks();
    transform.call({}, STYLED, "/src/One.tsx");

    expect(() => transform.call({}, `const a = <div>x</div>;\n`, "/src/One.tsx")).not.toThrow();
  });
});

describe("a block it cannot read", () => {
  test("becomes an error Vite can point at, not a stack trace", () => {
    const { transform } = hooks();

    try {
      transform.call({}, `const a = <div className={@@( $(name): 24px; )}>x</div>;\n`, "/src/Card.tsx");
      expect.unreachable("the plugin should have refused");
    } catch (error) {
      const refusal = error as Error & { id?: string; loc?: { line: number; column: number } };
      expect(refusal.id).toBe("/src/Card.tsx");
      expect(refusal.message).toContain("a hole cannot be a whole declaration");

      /**
       * **0-based, and it had to be measured.** Vite's type says `column: number` and nothing else,
       * and Vite echoes whatever it is given — so a wrong base is a caret one character off and no
       * error anywhere to find it. Measured on a real parse error at a known position: `@` on
       * 1-based column 20 came back as `1:19`, caret under it.
       *
       * The hole's `$(` is at 1-based column 31 in the source below. It has moved twice: 24 while a
       * block could be written as a bare attribute, 25 once the braced spelling added its brace, and
       * 31 now that the attribute is `className` rather than the `css` prop that is gone. Each move
       * was a number in this file, which is why they are asserted FROM the source rather than
       * written out — the assertion below proves the source really says what the prose claims.
       */
      const source = `const a = <div className={@@( $(name): 24px; )}>x</div>;\n`;
      expect(source.indexOf("$(", source.indexOf("@@(") + 3) + 1).toBe(31);
      expect(refusal.loc).toEqual({ line: 1, column: 30 });
    }
  });
});

describe("what an app has to write", () => {
  test("the runtime can be pointed somewhere else, which is what a wrapper needs", () => {
    const plugin = ramondaCss({ runtime: "my-wrapper" });
    const transform = plugin.transform.handler as (this: unknown, code: string, id: string) => { code: string } | null;

    expect(transform.call({}, STYLED, "/src/Card.tsx")?.code).toContain(`from "my-wrapper"`);
  });

  test("nothing at all beyond the plugin", () => {
    // No stylesheet to import, which is what per-file serving bought. A README that says otherwise
    // is a README this test contradicts.
    const { transform } = hooks();

    expect(ramondaCss().name).toBe("ramonda-css");
    expect(transform.call({}, STYLED, "/src/Card.tsx")?.code).toContain(".ramonda-css.css");
  });
});

/**
 * What came back from post-processing, checked against what the sheet promised.
 *
 * ## The fault this exists for
 *
 * `Sheet.verify` was written, tested, and **nothing called it** — a safety net that looks like it is
 * there and is not, which is worse than none. This is the hook that runs it.
 *
 * What it guards is invisible by construction: the class name is written into the emitted
 * JavaScript, so a minifier that renames or drops a rule ships a page pointing at a class that is not
 * in the stylesheet. Nothing throws. The page renders, unstyled, with nothing to blame.
 */
describe("the assembled stylesheet", () => {
  // A `var()` in the stylesheet comes from a REGISTERED property now, which is what the last test
  // here needs: a hole used to put one on the element, and a runtime value is refused.
  const SOURCE =
    `const c = @@property(\n  syntax: "<color>";\n  inherits: false;\n  initial-value: red;\n);\n` +
    `const a = <div className={@@( color: var($(c)); )}>x</div>;\n`;

  /** The plugin after one file has been through it, and the CSS it produced. */
  const built = () => {
    const plugin = ramondaCss();
    plugin.transform.handler.call({}, SOURCE, "/src/Card.tsx");
    return { plugin, css: cssText(plugin.load("/src/Card.tsx.ramonda-css.css")) ?? "" };
  };

  const bundleOf = (css: string) => ({
    "assets/index.css": { type: "asset", fileName: "assets/index.css", source: css },
  });

  test("passes when the CSS that came back still names everything", () => {
    const { plugin, css } = built();

    expect(() => plugin.generateBundle?.call({}, {}, bundleOf(css))).not.toThrow();
  });

  /**
   * The one that matters, and it is measured against a REAL minifier rather than a hand-written
   * imitation of one: a check that cried wolf on ordinary minification would be turned off within a
   * day, which is the same as not having it.
   */
  test("and when a real minifier has been over it", async () => {
    const { plugin, css } = built();
    const esbuild = await import("esbuild");
    const minified = (await esbuild.transform(css, { loader: "css", minify: true })).code;

    expect(minified.length).toBeLessThan(css.length);
    expect(() => plugin.generateBundle?.call({}, {}, bundleOf(minified))).not.toThrow();
  });

  test("refuses when a class was renamed", () => {
    const { plugin, css } = built();
    const renamed = css.replace(/\.r-[0-9a-zA-Z]+/g, ".a1");

    expect(() => plugin.generateBundle?.call({}, {}, bundleOf(renamed))).toThrow(/renamed or removed/);
  });

  /**
   * The `@property` rule, which the markup depends on as surely as it depends on a class.
   *
   * An element sets `--r-…` from JavaScript; without the registration the name is an unregistered
   * custom property, so the `syntax` no longer guards the value and the `initial-value` is not
   * there to fall back to. Nothing about the page looks broken and the value silently does less.
   */
  test("refuses when the `@property` rule the markup depends on was renamed", () => {
    const { plugin, css } = built();
    const renamed = css.replace(/--r-[0-9a-zA-Z]+/g, "--a1");

    // The control: the sheet really did emit one, so an empty replacement cannot pass for free.
    expect(renamed).not.toBe(css);
    expect(() => plugin.generateBundle?.call({}, {}, bundleOf(renamed))).toThrow(/renamed or removed/);
  });

  /**
   * A build that emits no CSS asset at all is not evidence of anything. An SSR build is the ordinary
   * case — the client build is where the stylesheet is written — and reporting every rule missing
   * there would be a false alarm on every server build in the repository.
   */
  test("says nothing when the build emitted no stylesheet to check", () => {
    const { plugin } = built();

    expect(() =>
      plugin.generateBundle?.call({}, {}, { "index.js": { type: "chunk", fileName: "index.js" } }),
    ).not.toThrow();
  });

  /**
   * A NAME nothing sets is still a name nothing sets, whether or not a stylesheet was emitted.
   *
   * That check is about what the source READS, so it does not depend on an asset existing — the
   * esbuild adapter runs it before looking for one, with the reason written down beside it. This
   * hook ran it after the "no stylesheet, nothing to check" return, so a build with no CSS asset
   * skipped it entirely, and the two adapters answered one question differently. Latent when a
   * review found it, because a real Vite SSR build still carries the CSS asset here (7.3.6) — and a
   * difference between two files that otherwise mirror each other is a fault whether or not it is
   * reachable today.
   */
  test("but a variable nothing sets is refused even then", () => {
    const plugin = ramondaCss();
    plugin.transform.handler.call(
      {},
      `const a = <div className={@@( color: var(--nothing-sets-this); )}>x</div>;\n`,
      "/src/Card.tsx",
    );

    expect(() => plugin.generateBundle?.call({}, {}, { "index.js": { type: "chunk", fileName: "index.js" } })).toThrow(
      /--nothing-sets-this/,
    );
  });
});

/**
 * The dependency SCAN, which is a second pass and never sees this plugin's `transform`.
 *
 * Reported from a real `pnpm dev`: the server starts, the first request arrives, and the scan fails
 * with *Expected identifier but found "@"* on every file holding a block — then *Skipping dependency
 * pre-bundling*, which leaves every bare import unbundled.
 *
 * Vite pre-bundles by walking the entries with **esbuild**, and that walk has its own plugin list.
 * So the same transform is handed to it through `config`. It only has to make the file PARSE,
 * because all the scan wants is the imports.
 */
/**
 * The build's own answer to "is this production", which the config may ask and nothing supplied.
 *
 * `readConfig` takes an environment and every consumer passed two arguments, so `env.production` was
 * always `undefined`: a config written the way the docs document it took its development branch in
 * a production build, silently. The mechanism had a test; the JOIN had none.
 *
 * Vite is told which build this is, in the `config` hook — which is why the settings are read
 * lazily now rather than when the plugin is constructed, since a plugin exists before any hook runs.
 */
describe("what the plugin tells a config about the build", () => {
  const project = (body: string) => {
    const dir = mkdtempSync(join(tmpdir(), "ramonda-vite-env-"));
    writeFileSync(join(dir, "ramonda.css.ts"), body);
    return dir;
  };

  const inside = <T>(dir: string, run: () => T): T => {
    const before = process.cwd();
    process.chdir(dir);
    try {
      return run();
    } finally {
      process.chdir(before);
    }
  };

  const STRICT = `export default (env: { production: boolean }) => ({\n  units: { length: env.production ? ["px"] : ["px", "em"] },\n});\n`;

  test("a production build gets the production branch", () => {
    const dir = project(STRICT);
    const said = inside(dir, () => {
      const plugin = ramondaCss();
      plugin.config({}, { mode: "production" });
      const transform = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
      try {
        transform.call({}, `const a = <div className={@@( padding: 1em; )}>x</div>;\n`, join(dir, "Card.tsx"));
        return "accepted";
      } catch (error) {
        return (error as Error).message;
      }
    });

    expect(said).toContain("em");
  });

  test("and a dev server gets the other one, from the same file", () => {
    const dir = project(STRICT);
    const said = inside(dir, () => {
      const plugin = ramondaCss();
      plugin.config({}, { mode: "development" });
      const transform = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
      try {
        transform.call({}, `const a = <div className={@@( padding: 1em; )}>x</div>;\n`, join(dir, "Card.tsx"));
        return "accepted";
      } catch (error) {
        return (error as Error).message;
      }
    });

    expect(said).toBe("accepted");
  });
});

describe("the dependency scan", () => {
  /** The esbuild plugin the config hook contributes, and its one `onLoad` handler. */
  function scanner() {
    const config = ramondaCss().config({}, { mode: "development" }) as {
      optimizeDeps: { esbuildOptions: { plugins: { name: string; setup(build: unknown): void }[] } };
    };
    const [plugin] = config.optimizeDeps.esbuildOptions.plugins;
    let handler: ((args: { path: string }) => { contents: string; loader: string } | null) | undefined;
    plugin.setup({ onLoad: (_filter: unknown, callback: typeof handler) => void (handler = callback) });
    return { name: plugin.name, load: handler };
  }

  const written = (name: string, text: string) => {
    const root = mkdtempSync(join(tmpdir(), "ramonda-css-scan-"));
    roots.push(root);
    const path = join(root, name);
    writeFileSync(path, text);
    return path;
  };

  test("the plugin contributes one to the scan", () => {
    expect(scanner().name).toBe("ramonda-css:scan");
  });

  test("a file with a block is handed back as something esbuild can parse", () => {
    const { load } = scanner();
    const path = written(
      "Card.tsx",
      `import { thing } from "./thing";\nconst a = <div className={@@( display: flex; )}>x</div>;\n`,
    );

    const result = load?.({ path });
    expect(result?.contents).not.toContain("@@(");
    // The imports are the whole point of a scan.
    expect(result?.contents).toContain(`from "./thing"`);
    expect(result?.loader).toBe("tsx");
  });

  test("a file with no block is left to esbuild", () => {
    const { load } = scanner();

    expect(load?.({ path: written("Plain.ts", "const a = 1;\n") })).toBeNull();
  });

  /** A scan is not where an author should meet a diagnostic — the real transform reports it. */
  test("a block it cannot read is passed over rather than thrown from", () => {
    const { load } = scanner();
    const path = written("Broken.tsx", `const a = <div className={@@( $(whatever): 4px; )}>x</div>;\n`);

    expect(() => load?.({ path })).not.toThrow();
    expect(load?.({ path })).toBeNull();
  });

  test("and a path that is not there does not take the scan down", () => {
    const { load } = scanner();

    expect(load?.({ path: "/nowhere/at/all.tsx" })).toBeNull();
  });
});

/**
 * The same scan on Vite 8, which walks the entries with Rolldown and reads `optimizeDeps.esbuildOptions`
 * only to translate it, with a warning. The plugin is handed over in Rolldown's own shape there.
 */
describe("the dependency scan on Vite 8", () => {
  const VITE_8 = { meta: { viteVersion: "8.3.4" } };

  function scanner() {
    const plugin = ramondaCss();
    const config = (plugin.config as (this: unknown, config: object, env: object) => unknown).call(
      VITE_8,
      {},
      { mode: "development" },
    ) as {
      optimizeDeps: {
        esbuildOptions?: unknown;
        rolldownOptions: {
          plugins: { name: string; load: { filter: { id: RegExp }; handler(id: string): unknown } }[];
        };
      };
    };
    expect(config.optimizeDeps.esbuildOptions).toBeUndefined();
    const [scan] = config.optimizeDeps.rolldownOptions.plugins;
    return scan;
  }

  test("the plugin contributes one, under the same name", () => {
    expect(scanner().name).toBe("ramonda-css:scan");
  });

  test("a file with a block is handed back as something Rolldown can parse", () => {
    const scan = scanner();
    const root = mkdtempSync(join(tmpdir(), "ramonda-css-scan-"));
    roots.push(root);
    const path = join(root, "Card.tsx");
    writeFileSync(path, `import { thing } from "./thing";\nconst a = <div className={@@( display: flex; )}>x</div>;\n`);

    expect(scan.load.filter.id.test(path)).toBe(true);
    const result = scan.load.handler(path) as { code: string; moduleType: string };
    expect(result.code).not.toContain("@@(");
    expect(result.code).toContain(`from "./thing"`);
    expect(result.moduleType).toBe("tsx");
  });

  test("a file with no block is left to Rolldown", () => {
    const scan = scanner();
    const root = mkdtempSync(join(tmpdir(), "ramonda-css-scan-"));
    roots.push(root);
    const path = join(root, "Plain.ts");
    writeFileSync(path, "const a = 1;\n");

    expect(scan.load.handler(path)).toBeNull();
    expect(scan.load.handler("/nowhere/at/all.tsx")).toBeNull();
  });
});

/**
 * WHICH config the build enforces, which a review found was the one above the working directory.
 *
 * In a monorepo that is a different file from the one the editor reads for the same source file, so
 * an author could be squiggled against settings the build never applied, or the other way round —
 * and which of the two they met depended on where they typed `pnpm dev`. The file being transformed
 * is the anchor now; see `configReader`.
 */
describe("which config a transform is measured against", () => {
  const monorepo = () => {
    const repo = mkdtempSync(join(tmpdir(), "ramonda-vite-which-"));
    roots.push(repo);
    mkdirSync(join(repo, ".git"), { recursive: true });
    for (const name of ["web", "admin"]) mkdirSync(join(repo, "packages", name), { recursive: true });
    writeFileSync(join(repo, "packages", "web", "ramonda.css.ts"), `export default { units: { length: ["px"] } };\n`);
    writeFileSync(
      join(repo, "packages", "admin", "ramonda.css.ts"),
      `export default { units: { length: ["px", "em"] } };\n`,
    );
    return repo;
  };

  const inside = <T>(dir: string, run: () => T): T => {
    const before = process.cwd();
    process.chdir(dir);
    try {
      return run();
    } finally {
      process.chdir(before);
    }
  };

  const transforming = (file: string, source = `const a = <div className={@@( padding: 1em; )}>x</div>;\n`) => {
    const plugin = ramondaCss();
    plugin.config({}, { mode: "development" });
    const transform = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
    try {
      transform.call({}, source, file);
      return "accepted";
    } catch (error) {
      return (error as Error).message;
    }
  };

  test("the file's own package, and not the directory the command was run in", () => {
    const repo = monorepo();

    // Run from `admin`, which allows `em`. The file is `web`'s, which does not.
    const said = inside(join(repo, "packages", "admin"), () => transforming(join(repo, "packages", "web", "Card.tsx")));

    expect(said).toContain("px");
  });

  test("and the other package's file is accepted in the same process", () => {
    const repo = monorepo();

    const said = inside(join(repo, "packages", "web"), () => transforming(join(repo, "packages", "admin", "Card.tsx")));

    expect(said).toBe("accepted");
  });

  /**
   * The second half of the same finding: the settings were read once when the plugin was
   * constructed, so a dev server kept enforcing what it booted with while the editor — which
   * re-reads — had already moved on. One file, two tools, two answers.
   */
  test("a config edited while the dev server runs is picked up", () => {
    const repo = monorepo();
    const file = join(repo, "packages", "admin", "Card.tsx");
    const plugin = ramondaCss();
    plugin.config({}, { mode: "development" });
    const transform = plugin.transform.handler as (this: unknown, code: string, id: string) => unknown;
    const run = () => {
      try {
        transform.call({}, `const a = <div className={@@( padding: 1em; )}>x</div>;\n`, file);
        return "accepted";
      } catch (error) {
        return (error as Error).message;
      }
    };

    expect(run()).toBe("accepted");
    writeFileSync(join(repo, "packages", "admin", "ramonda.css.ts"), `export default { units: { length: ["px"] } };\n`);

    expect(run()).toContain("px");
  });
});

/**
 * In development a file's stylesheet comes with a source map, so a browser's style panel names the
 * `.tsx` line beside each rule. A build writes one sheet and gets none.
 */
describe("a file's stylesheet, with its source map", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const onDisk = (source: string) => {
    const dir = mkdtempSync(join(tmpdir(), "ramonda-vite-map-"));
    dirs.push(dir);
    const file = join(dir, "Card.tsx");
    writeFileSync(file, source);
    return file;
  };

  /** Vite 5 has no `this.environment`; it says which side a request is for in the options. */
  test("a file only the server compiled gives the browser no map, where only `ssr` tells the two apart", () => {
    const file = onDisk(STYLED);
    const plugin = ramondaCss();
    plugin.config.call({}, {}, { mode: "development" });
    plugin.transform.handler.call({}, STYLED, file, { ssr: true });
    const forTheBrowser = atOnce(plugin.load.call({}, `${file}.ramonda-css.css`, { ssr: false }));
    expect(typeof forTheBrowser).toBe("string");
    expect(forTheBrowser).toContain("display:flex;");
    expect(typeof atOnce(plugin.load.call({}, `${file}.ramonda-css.css`, { ssr: true }))).toBe("object");
  });

  test("the dev server hands the map beside the CSS, with the file's own text in it", () => {
    const file = onDisk(STYLED);
    const plugin = ramondaCss();
    plugin.config.call({}, {}, { mode: "development" });
    plugin.transform.handler.call({}, STYLED, file);
    const loaded = atOnce(plugin.load.call({}, `${file}.ramonda-css.css`));

    if (loaded === null || typeof loaded === "string") throw new Error("the dev server handed back no map");
    const { code, map } = loaded;
    expect(code).toContain("display:flex;");
    expect(map.sources).toEqual([file]);
    expect(map.sourcesContent).toEqual([STYLED]);
    expect(map.mappings).not.toBe("");
  });

  test.each(["production", "staging"])("a build gets the CSS alone, in mode %s", (mode) => {
    const plugin = ramondaCss();
    plugin.config.call({}, {}, { mode, command: "build" });
    plugin.transform.handler.call({}, STYLED, "/src/Card.tsx");

    expect(typeof plugin.load.call({}, "/src/Card.tsx.ramonda-css.css")).toBe("string");
  });

  test("the dev server is told to pass the map on, unless the project said otherwise", () => {
    const asked = (userConfig: unknown) =>
      (ramondaCss().config.call({}, userConfig, { mode: "development" }) as { css?: { devSourcemap?: boolean } }).css;

    expect(asked({})).toEqual({ devSourcemap: true });
    expect(asked({ css: { devSourcemap: false } })).toBeUndefined();
  });

  /**
   * Vite 8.4 moved the setting to `dev.sourcemap.css` and warns about the old one on every start and every
   * test run — a warning about a setting the project never wrote. Found by the third trial, on 8.4.1. Vite
   * 8.3 has no `dev.sourcemap.css` at all and reads only `css.devSourcemap` (measured on 8.3.4), so there
   * the old one is still the one that works. Found by review: the first fix keyed on the major version,
   * and would have turned the maps off on 8.3.
   */
  test.each([
    ["8.3.4", { css: { devSourcemap: true } }],
    ["8.4.1", { dev: { sourcemap: { css: true } } }],
    ["9.0.0", { dev: { sourcemap: { css: true } } }],
  ])("on Vite %s the map is asked for where that version reads it", (version, expected) => {
    const asked = (userConfig: unknown) => {
      const { css, dev } = ramondaCss().config.call({ meta: { viteVersion: version } }, userConfig, {
        mode: "development",
      }) as { css?: unknown; dev?: unknown };
      return { ...(css === undefined ? {} : { css }), ...(dev === undefined ? {} : { dev }) };
    };
    expect(asked({})).toEqual(expected);
    // A project that said either, in either spelling, is left alone.
    expect(asked({ dev: { sourcemap: false } })).toEqual({});
    expect(asked({ css: { devSourcemap: false } })).toEqual({});
  });
});

/**
 * Source marks (DESIGN.md §19) on the dev server only, with the file's path from the project root.
 * A build and a test run have none — a test comparing a whole `className` must see what ships.
 */
describe("source marks", () => {
  /**
   * `inVitest: false` steps out of the runner this file is in. The plugin also refuses marks
   * whenever Vitest is running, in any mode a project starts it in — which is right for a project's
   * tests and would make the dev server's own case untestable here.
   */
  const compiledIn = (command: "serve" | "build", mode: string, inVitest = false) => {
    const was = process.env.VITEST;
    if (!inVitest) delete process.env.VITEST;
    try {
      const plugin = ramondaCss();
      plugin.config.call({}, { root: "/p" }, { mode, command });
      return plugin.transform.handler.call({}, STYLED, "/p/src/Card.tsx")?.code ?? "";
    } finally {
      if (was !== undefined) process.env.VITEST = was;
    }
  };

  test("the dev server marks each block with its path from the project root", () => {
    expect(compiledIn("serve", "development")).toContain(`"r:src:src/Card.tsx:1"`);
  });

  /**
   * In ANY mode the dev server is started in. Keyed on the mode's name first, `vite --mode staging`
   * served pages with no marks; a review found it. What decides is the command.
   */
  test("and in a mode of the project's own", () => {
    expect(compiledIn("serve", "staging")).toContain(`"r:src:src/Card.tsx:1"`);
  });

  test.each([
    ["a build", "build", "production"],
    ["a build in a mode of its own", "build", "staging"],
    ["a test run", "serve", "test"],
  ] as const)("%s has none", (_what, command, mode) => {
    expect(compiledIn(command, mode)).not.toContain("r:src:");
  });

  test("nor does a test run started in a mode of the project's own", () => {
    expect(compiledIn("serve", "staging", true)).not.toContain("r:src:");
  });
});
