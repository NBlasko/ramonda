import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { ScaffoldOptions } from "../index";

/**
 * The BUILT entry, not the source, and that is the point: the version ranges are injected by
 * `tsup` at build time (see tsup.config.ts), so the source alone cannot tell you what a user
 * would get. Testing dist checks the artifact that ships, including that the injection
 * happened.
 */
let scaffold: (options: ScaffoldOptions) => { replaced: string[]; kept: string[] };
let nodeIsSupported: (version: string) => boolean;
let MIN_NODE: string;

beforeAll(async () => {
  const dist = join(here, "..", "..", "dist", "index.js");
  if (!existsSync(dist)) throw new Error("run `npm run build` first — these tests check the built CLI");
  const built = (await import(dist)) as {
    scaffold: typeof scaffold;
    nodeIsSupported: typeof nodeIsSupported;
    MIN_NODE: string;
  };
  scaffold = built.scaffold;
  nodeIsSupported = built.nodeIsSupported;
  MIN_NODE = built.MIN_NODE;
});

/**
 * What a scaffolded project must contain for its FIRST `install`, `dev` and `test` to work.
 *
 * Every case here stands for a defect that shipped, because the scaffolder had no tests and
 * nothing else could see these: CI installs from the workspace, and the failures only appear
 * against the registry, on pnpm 10+, in a fresh project. They are cheap to check at this
 * level — no network, no install — which is exactly why they belong here.
 */

const here = dirname(fileURLToPath(import.meta.url));
const workspace = join(here, "..", "..", "..", "..");
const dirs: string[] = [];

function make(mode: "spa" | "ssr", addons: ScaffoldOptions["addons"]) {
  const dir = mkdtempSync(join(tmpdir(), `ramonda-scaffold-${mode}-`));
  dirs.push(dir);
  scaffold({ targetDir: dir, name: `${mode}-app`, mode, addons });
  return {
    dir,
    pkg: JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      pnpm?: unknown;
    },
    read: (file: string) => readFileSync(join(dir, file), "utf8"),
  };
}

/** The version a package sits at in this workspace — what a range has to accept. */
function workspaceVersion(folder: string): string {
  return (JSON.parse(readFileSync(join(workspace, "packages", folder, "package.json"), "utf8")) as { version: string })
    .version;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("first-party versions", () => {
  test("every @ramonda range matches that package's workspace version", () => {
    const { pkg } = make("ssr", ["router", "query", "form", "lens", "devtools", "testing", "biome", "mcp"]);
    const all = { ...pkg.dependencies, ...pkg.devDependencies };

    /**
     * The defect this stands for: one hand-written constant for all of them (`~0.0.1`), so a
     * fresh install failed with `No matching version found for @ramonda/query@~0.0.1`. They do
     * not share a version line — core and query are on 0.1.x, router/lens/testing-library each
     * on their own 0.0.x — so a single range cannot be right for all.
     */
    for (const [name, folder] of [
      ["@ramonda/core", "core"],
      ["@ramonda/router", "router"],
      ["@ramonda/query", "query"],
      ["@ramonda/form", "form"],
      ["@ramonda/lens", "lens"],
      ["@ramonda/devtools", "devtools"],
      ["@ramonda/testing-library", "testing-library"],
      ["@ramonda/mcp", "mcp"],
    ] as const) {
      expect(all[name], `${name} is not in the generated package.json`).toBeDefined();
      expect(all[name], `${name} must track the workspace`).toBe(`~${workspaceVersion(folder)}`);
    }
  });

  test("a tilde, not a caret, because a caret on 0.0.z pins that exact patch", () => {
    const { pkg } = make("spa", ["router"]);
    expect(pkg.dependencies["@ramonda/router"]!.startsWith("~")).toBe(true);
  });
});

/**
 * Every project starts in modules — `src/modules/<name>/`, the layout `ramonda-check` checks the edges
 * of. No option: a project that starts flat stays flat, because nothing moves files once there are many
 * of them, and one layout is what the docs, the template and the reports can all describe.
 */
describe("the project starts in modules", () => {
  test.each([
    ["spa", [], "src/modules/home/Home.tsx"],
    ["spa", ["css"], "src/modules/home/Home.tsx"],
    ["ssr", [], "src/modules/home/HomePage.tsx"],
    ["ssr", ["css"], "src/modules/home/HomePage.tsx"],
  ] as const)("%s %j: the first page is a module the app imports", (mode, addons, page) => {
    const { dir, read } = make(mode, [...addons]);
    expect(existsSync(join(dir, page))).toBe(true);
    expect(read("src/App.tsx")).toContain(`from "./${page.slice("src/".length).replace(/\.tsx$/, "")}"`);
  });

  test("AGENTS.md says where code goes and what the checker holds it to", () => {
    const agents = make("spa", []).read("AGENTS.md");
    expect(agents).toContain("## Where code goes");
    expect(agents).toContain("`src/modules/`");
    expect(agents).toContain("the module that reads it");
  });
});

/**
 * The `mcp` add-on: the server a coding agent starts, and the line that tells the agent to use it.
 * Off unless chosen — a project nobody writes with an agent has no use for either.
 */
/** Found by the third trial: two sentences of AGENTS.md sent the agent the wrong way. */
describe("AGENTS.md says what the tools really take and give", () => {
  test("a JSON finding's keys, by name — `code`, not a rule", () => {
    const agents = make("spa", []).read("AGENTS.md");
    expect(agents).toContain("`code`, `severity`, `file`, `line`, `column`, `message` and `data`");
    expect(agents).not.toContain("with the rule, the file, the line and the message");
  });

  test("a row method handed to list() returns one element, typed `VNode`", () => {
    expect(make("spa", []).read("AGENTS.md")).toContain(
      "a row method handed to `list()` returns one element, typed `VNode`",
    );
  });
});

describe("the mcp add-on", () => {
  test("installs the server, tells a client how to start it, and tells the agent to check before showing code", () => {
    const { pkg, read } = make("spa", ["mcp"]);
    expect(pkg.devDependencies["@ramonda/mcp"]).toBe(`~${workspaceVersion("mcp")}`);
    expect(JSON.parse(read(".mcp.json"))).toEqual({
      mcpServers: { ramonda: { command: "npx", args: ["ramonda-mcp"] } },
    });
    expect(read("AGENTS.md")).toContain("`check_code`");
  });

  test("without it there is no server, no .mcp.json and no line about one", () => {
    const { pkg, dir, read } = make("spa", []);
    expect(pkg.devDependencies["@ramonda/mcp"]).toBeUndefined();
    expect(readdirSync(dir)).not.toContain(".mcp.json");
    expect(read("AGENTS.md")).not.toContain("check_code");
  });
});

/**
 * A package's devtools tab arrives with the package, not with the scaffolder.
 *
 * `@ramonda/query` and `@ramonda/form` each describe their own tab and register it from the
 * lifecycle of something the app mounts — a provider, a form. So there is nothing to add here when
 * an add-on is picked, and nothing to remove when it is not: the panel builds a tab for whatever
 * registered one.
 *
 * This test is the guard on that arrangement. If a future package needs the scaffolder to wire its
 * panel up, the wiring belongs with that package instead.
 */
describe("devtools tabs come from the packages", () => {
  test("each package with a tab gets its own import, under the dev guard", () => {
    const { dir } = make("spa", ["query", "form", "devtools"]);
    const entry = readFileSync(join(dir, "src", "main.tsx"), "utf8");

    expect(entry).toContain('void import("@ramonda/devtools")');
    expect(entry).toContain('void import("@ramonda/query/devtools")');
    expect(entry).toContain('void import("@ramonda/form/devtools")');

    /**
     * Imports rather than registrations, and that is the whole arrangement: a package ANNOUNCES
     * what it holds with an event and never imports the module that describes it, so the
     * description is only in the bundle of an app that asked for it.
     */
    expect(entry).not.toContain("registerDevtools");
    expect(entry).not.toContain("panelRegistry");
  });

  test("a package that was not picked contributes no import", () => {
    const { dir } = make("spa", ["query", "devtools"]);
    const entry = readFileSync(join(dir, "src", "main.tsx"), "utf8");

    expect(entry).toContain('void import("@ramonda/query/devtools")');
    expect(entry).not.toContain("@ramonda/form/devtools");
  });

  test("the panel is still offered without them, and they without it", () => {
    const alone = make("spa", ["devtools"]).pkg;
    expect(alone.devDependencies["@ramonda/devtools"]).toBeDefined();
    expect(alone.dependencies["@ramonda/form"]).toBeUndefined();

    // A form with no panel installed registers into a registry nobody reads, which costs one Map
    // and is why neither add-on has to imply the other.
    const quiet = make("spa", ["form"]).pkg;
    expect(quiet.dependencies["@ramonda/form"]).toBeDefined();
    expect(quiet.devDependencies["@ramonda/devtools"]).toBeUndefined();
  });
});

describe("third-party versions", () => {
  test("they are the ones this workspace is tested against", () => {
    const { pkg } = make("ssr", ["testing", "biome"]);
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    const core = JSON.parse(readFileSync(join(workspace, "packages", "core", "package.json"), "utf8")) as {
      devDependencies: Record<string, string>;
    };

    // vitest drifted to a whole major once: the template said ^3.2.4 while the framework was
    // on ^4.1.10, so a generated project tested against something core does not use.
    expect(all.vitest).toBe(core.devDependencies.vitest);
    expect(all.jsdom).toBe(`^${core.devDependencies.jsdom!.replace(/^[\^~]/, "")}`);
  });

  /** A formatter prints differently within a minor, so a new project gets the very Biome checked here. */
  test("Biome is the exact version this workspace runs, in the dependency and the config's schema", () => {
    const { pkg, dir } = make("ssr", ["testing", "biome"]);
    const root = JSON.parse(readFileSync(join(workspace, "package.json"), "utf8")) as {
      devDependencies: Record<string, string>;
    };
    const config = JSON.parse(readFileSync(join(dir, "biome.json"), "utf8")) as { $schema: string };

    expect(root.devDependencies["@biomejs/biome"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.devDependencies["@biomejs/biome"]).toBe(root.devDependencies["@biomejs/biome"]);
    expect(config.$schema).toBe(`https://biomejs.dev/schemas/${root.devDependencies["@biomejs/biome"]}/schema.json`);
  });

  test("TypeScript is the newest major the CSS compiler and the checker can read with", () => {
    /**
     * TS 7 has no JavaScript API, so both peer ranges stop below it. A project scaffolded on an
     * older major than the tools allow is held back for nothing; one on a newer major installs
     * a compiler neither tool can run against.
     */
    const { pkg } = make("spa", ["css"]);
    const major = (range: string) => Number(/\d+/.exec(range)![0]);
    for (const tool of ["css", "check"]) {
      const peer = (
        JSON.parse(readFileSync(join(workspace, "packages", tool, "package.json"), "utf8")) as {
          peerDependencies: Record<string, string>;
        }
      ).peerDependencies.typescript!;
      const below = Number(/<\s*(\d+)/.exec(peer)![1]);
      expect(major(pkg.devDependencies.typescript!), `@ramonda/${tool} takes ${peer}`).toBe(below - 1);
    }
  });

  test("vitest brings vite, which is its peer dependency", () => {
    /**
     * Without it vitest has no transform. Measured on a scaffolded SSR project: the .tsx
     * reached the runtime unchanged and the suite died with `SyntaxError: Invalid or unexpected
     * token`. The SPA template had vite already, which is why only SSR was broken.
     */
    for (const mode of ["ssr", "spa"] as const) {
      const { pkg } = make(mode, ["testing"]);
      expect(pkg.devDependencies.vite, `${mode} needs vite for vitest`).toBeDefined();
    }
  });

  test("SSR always has vite — it is the dev server, not just a test transform", () => {
    /**
     * SSR dev is a Vite middleware server (hot reload) rather than an esbuild build + Node
     * boot, so vite is a dependency of every SSR project, add-ons or none.
     */
    const { pkg } = make("ssr", []);
    expect(pkg.devDependencies.vite).toBeDefined();
  });
});

describe("the types a Vite project needs", () => {
  test("the SPA declares vite/client, so its css import and import.meta.env type-check", () => {
    /**
     * Both were reported on a project nobody had touched yet:
     *
     *   src/main.tsx  Cannot find module './style.css'
     *   src/main.tsx  Property 'env' does not exist on type 'ImportMeta'
     *
     * The code was right — Vite injects both — only the TYPES were missing, and the scaffolder
     * generates the `import.meta.env.DEV` guard itself, so it shipped a project that did not
     * type-check out of the box. Verified against a real scaffold: `tsc --noEmit` fails with the
     * second error without this file and passes with it.
     *
     * It is one `/// <reference types="vite/client" />`, where `npm create vite` puts it too.
     */
    const { read } = make("spa", []);
    const declaration = read("src/vite-env.d.ts");

    expect(declaration).toContain('/// <reference types="vite/client" />');
  });

  test("the SPA has vite to resolve those types against", () => {
    // A reference to a package that is not a dependency is a worse error than the one it fixes.
    const { pkg } = make("spa", []);
    expect(pkg.devDependencies.vite).toBeDefined();
  });

  test("SSR does not need it — esbuild, no css", () => {
    const { dir } = make("ssr", []);
    expect(existsSync(join(dir, "src", "vite-env.d.ts"))).toBe(false);
  });

  /**
   * A failed SSR load forgets Vite's module graph, so the next request loads afresh. Found by the
   * second trial and measured on Vite 8.3.4 alone: an import written before its file failed, and went
   * on failing after the file was created, until the dev server restarted — `invalidateAll()` was
   * what made the next load succeed.
   */
  test("the dev server recovers from a failed SSR load on the next request", () => {
    const server = make("ssr", []).read("server.mjs");
    const failed = server.slice(
      server.indexOf("async function renderDev"),
      server.indexOf("async function renderDev") + 1500,
    );
    expect(failed).toContain("vite.moduleGraph.invalidateAll()");
  });

  /**
   * The build is a PRODUCTION build whatever the shell says. `ramonda()` takes `import.meta.env.DEV`
   * from `NODE_ENV`, so a shell exporting `NODE_ENV=development` would ship every development branch —
   * the devtools import among them — in the production bundle; the script sets it before the plugin
   * reads it.
   */
  test("the build script says production before the plugin asks for the defines", () => {
    const script = make("ssr", []).read("scripts/build.mjs");
    const set = script.indexOf('process.env.NODE_ENV = "production"');
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(script.indexOf("plugins: [ramonda()]"));
  });

  /**
   * `__DEV__` is nowhere in a project. Found by the second trial: `vite.config.ts` defined it with no
   * word why, while the installation page says a project does not need it — and measured, nothing a
   * project installs reads it (every package picks its development or production build through its
   * `exports` conditions, and `__DEV__` appears in their `dist` only inside comments). An app's own
   * development branch is `import.meta.env.DEV`, which `@ramonda/build` defines on both halves.
   */
  test("and nothing in it defines or declares `__DEV__`", () => {
    const { read } = make("ssr", []);
    for (const file of ["vite.config.ts", "scripts/build.mjs", "global.d.ts"]) {
      expect(read(file), file).not.toContain("__DEV__");
    }
  });
});

describe("the SSR server's paths", () => {
  /**
   * A static host redirects `/x` to `/x/`, and the Router strips the slash before it matches. The
   * server's own static lookup did not, so `/about/` skipped the baked file and rendered live on every
   * request. The path is cut by a scan, not `\/+$`, which backtracks quadratically on a run of slashes.
   */
  test("the server strips a trailing slash before it looks a path up", () => {
    const server = make("ssr", []).read("server.mjs");
    const from = server.indexOf('const raw = url.split("?")[0];');
    const to = server.indexOf("const path = raw.slice(0, end);");
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    // The template's own lines, run: a page's path loses its trailing slashes, and `/` stays `/`.
    const split = new Function(
      "url",
      `${server.slice(from, to)}const path = raw.slice(0, end); return { raw, path };`,
    ) as (url: string) => { raw: string; path: string };
    expect(split("/about/?x=1")).toEqual({ raw: "/about/", path: "/about" });
    expect(split("/about")).toEqual({ raw: "/about", path: "/about" });
    expect(split("/")).toEqual({ raw: "/", path: "/" });
    expect(split("///")).toEqual({ raw: "///", path: "/" });
    expect(server.indexOf("staticSet.has(path)")).toBeGreaterThan(to);
    // Files and the bundle's 404 take the path as asked: `/assets/` is not a page.
    expect(server).toContain("clientFile(raw)");
    expect(server).toContain('raw.startsWith("/assets/")');
  });
});

describe("the SSR server's baked pages", () => {
  /**
   * A baked page that cannot be read is rendered, not a 500. The step checked `existsSync` and then
   * called `readFileSync` inside the handler's `try`, so a directory where `index.html` goes, or a file a
   * rebuild removed between the two calls, threw — and the catch answered 500 with the stack. The
   * template's own lines are run here, against a real directory.
   */
  test("one that cannot be read falls through to the next step", async () => {
    const server = make("ssr", []).read("server.mjs");
    const from = server.indexOf("// 1. STATIC");
    const to = server.indexOf("// 2. ISR");
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const STATIC = mkdtempSync(join(tmpdir(), "ramonda-static-"));
    try {
      mkdirSync(join(STATIC, "broken", "index.html"), { recursive: true });
      mkdirSync(join(STATIC, "good"));
      writeFileSync(join(STATIC, "good", "index.html"), "<p>baked</p>");
      const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
      const step = new AsyncFunction(
        "path",
        "staticSet",
        "STATIC",
        "res",
        "resolve",
        "existsSync",
        "readFileSync",
        "readFile",
        "sendHtml",
        `${server.slice(from, to)}\nreturn "fell through";`,
      ) as (...args: unknown[]) => Promise<string | undefined>;
      const answer = () => {
        const sent: { status?: number; headers: Record<string, string>; body?: string } = { headers: {} };
        const res = {
          set statusCode(value: number) {
            sent.status = value;
          },
          setHeader: (name: string, value: string) => {
            sent.headers[name.toLowerCase()] = value;
          },
          end: (body: string) => {
            sent.body = body;
          },
        };
        const sendHtml = (to: typeof res, html: string, mode: string) => {
          to.statusCode = 200;
          to.setHeader("X-Ramonda-Mode", mode);
          to.end(html);
        };
        return { sent, res, sendHtml };
      };
      const run = (path: string) => {
        const { sent, res, sendHtml } = answer();
        const staticSet = new Set(["/broken", "/good", "/gone"]);
        const quiet = console.error;
        const logged: string[] = [];
        console.error = (line: string) => logged.push(line);
        return step(path, staticSet, STATIC, res, resolve, existsSync, readFileSync, readFile, sendHtml)
          .then((result) => ({ result, sent, logged }))
          .finally(() => {
            console.error = quiet;
          });
      };

      const broken = await run("/broken");
      expect(broken.result).toBe("fell through");
      expect(broken.sent.body).toBeUndefined();
      // A directory is a deploy fault, and said so; a page never baked is ordinary, and falls through quietly.
      expect(broken.logged).toEqual([expect.stringContaining("EISDIR")]);
      const gone = await run("/gone");
      expect(gone.result).toBe("fell through");
      expect(gone.logged).toEqual([]);

      const good = await run("/good");
      expect(good.result).toBeUndefined();
      expect(good.sent.body).toBe("<p>baked</p>");
      expect(good.sent.headers["x-ramonda-mode"]).toBe("static");
    } finally {
      rmSync(STATIC, { recursive: true, force: true });
    }
  });
});

describe("pnpm can run the build scripts it needs", () => {
  test("a pnpm-workspace.yaml allows esbuild, in both spellings", () => {
    for (const mode of ["ssr", "spa"] as const) {
      const { read } = make(mode, []);
      const yaml = read("pnpm-workspace.yaml");

      /**
       * pnpm 10 and 11 refuse to run a dependency's build scripts until the project says which
       * are allowed, and exit NON-ZERO when any were skipped. esbuild's script places its
       * binary, so `pnpm dev` failed on every fresh project. The key was renamed between the
       * two versions, hence both.
       */
      expect(yaml).toContain("allowBuilds:");
      expect(yaml).toMatch(/esbuild: true/);
      expect(yaml).toContain("onlyBuiltDependencies:");
    }
  });

  test("the pnpm field in package.json is NOT used — pnpm 11 ignores it", () => {
    const { pkg } = make("spa", []);
    expect(pkg.pnpm).toBeUndefined();
  });
});

describe("the devtools panel", () => {
  test("is imported from the entry, behind the development-only guard", () => {
    /**
     * Core loads the panel through a dynamic import whose specifier is a variable marked
     * `@vite-ignore`, so a bundler leaves it, the browser cannot fetch it, and core's `.catch()`
     * swallows that by design. The add-on installed a package nothing imported, and no badge
     * ever appeared.
     */
    const ssr = make("ssr", ["devtools"]);
    expect(ssr.read("src/entry-client.tsx")).toContain("if (import.meta.env.DEV) {");
    expect(ssr.read("src/entry-client.tsx")).toContain('void import("@ramonda/devtools")');

    const spa = make("spa", ["devtools"]);
    expect(spa.read("src/main.tsx")).toContain("if (import.meta.env.DEV) {");
    expect(spa.read("src/main.tsx")).toContain('void import("@ramonda/devtools")');
  });

  test("is absent when the add-on was not chosen", () => {
    const { read, pkg } = make("spa", ["router"]);
    expect(read("src/main.tsx")).not.toContain("@ramonda/devtools");
    expect(pkg.devDependencies["@ramonda/devtools"]).toBeUndefined();
  });
});

describe("development is development", () => {
  test("SSR dev is the Vite server (development), and the build stays production", () => {
    const { pkg, read } = make("ssr", []);
    const scripts = (pkg as unknown as { scripts: Record<string, string> }).scripts;

    /**
     * `dev` is now a Vite middleware server with hot reload — `node server.mjs`, not an
     * esbuild build. Vite runs the app in development (diagnostics, strict render, devtools);
     * the development conditions pick core's development build. The production `build`/`start` path is unchanged
     * and still uses production conditions, so a scaffolded app never accidentally serves the
     * production core during development (the bug the old assertions guarded).
     */
    expect(scripts.dev).toBe("node server.mjs");
    expect(read("scripts/build.mjs")).toContain('conditions: ["production"]');
    // The defines are `ramonda()`'s, per build: one `define` in `shared` would hand the server bundle the
    // client's `import.meta.env.SSR`, false, since a build's own `define` wins over the plugin's.
    expect(read("scripts/build.mjs")).not.toContain("define:");
    expect(read("scripts/build.mjs")).toContain("plugins: [ramonda()]");
    expect(scripts.start).toContain("--prod");
  });
});

describe("ISR is cached somewhere a second instance can see", () => {
  test("the SSR server uses a store, not a Map of its own", () => {
    const { read, pkg } = make("ssr", []);
    const server = read("server.mjs");

    // A per-process Map was the original shape, and it is wrong the moment there are two
    // processes: each ages its own copy, so a visitor bounces between them, and a restart
    // renders every ISR route cold again.
    expect(server).toContain('from "@ramonda/router/server"');
    expect(server).toContain("createIsrCache");
    expect(server).toContain("fileStore");
    expect(server).not.toContain("isrCache = new Map");

    // server.mjs imports it at runtime, so the router has to be a real dependency — SSR always
    // adds it, add-on chosen or not.
    expect((pkg as unknown as { dependencies: Record<string, string> }).dependencies).toHaveProperty("@ramonda/router");
  });

  test("a build clears the cache, because those pages came from the old bundle", () => {
    const { read } = make("ssr", []);

    // Serving a page baked by the previous bundle against a new client bundle is a hydration
    // mismatch. The prerender step runs on every build, which makes it the one place this
    // cannot be forgotten.
    expect(read("scripts/prerender.mjs")).toContain('rm(resolve(root, "dist/isr")');
  });
});

describe("the scaffolded server shuts its DOM down through its own handle", () => {
  test("nothing reaches for jsdom's `window.close()`", () => {
    const { read } = make("ssr", []);
    const server = read("server.mjs");

    /**
     * The template renders into linkedom, which has a `window` but no `close` on it — so
     * `dom.window.close()` throws `TypeError` at the end of every ISR bake and every dynamic
     * render. It shipped that way: the line survived the move off jsdom because the only page a
     * test ever asked for was a prerendered static file, which is a file read and no render at all.
     *
     * The fix is that `installDom` answers with a handle rather than the DOM, so which DOM is
     * underneath stops being the caller's business. This asserts the shape, since a scaffolded
     * project's first ISR page is the thing that breaks.
     */
    expect(server).not.toContain("window.close()");
    expect(server).toContain("dom.close()");
  });

  test("and both the server and the prerender step take their DOM from the package", () => {
    const { dir, read, pkg } = make("ssr", []);

    // The two used to have an installer each, written into the project, and they drifted: the
    // server moved to linkedom and prerender stayed on jsdom, which nothing installs unless the
    // testing add-on was picked. Then they became one file in the template, which fixed the drift
    // between THEM and left every generated project holding its own copy of it.
    //
    // It ships from `@ramonda/server` now, so a fix reaches projects that already exist.
    expect(read("server.mjs")).toContain('from "@ramonda/server"');
    expect(read("scripts/prerender.mjs")).toContain('from "@ramonda/server"');
    expect(existsSync(join(dir, "installDom.mjs"))).toBe(false);
    expect((pkg as unknown as { dependencies: Record<string, string> }).dependencies).toHaveProperty("@ramonda/server");
  });

  test("the generated project names no DOM library, and cannot get it wrong", () => {
    const { pkg } = make("ssr", []);
    const deps = pkg as unknown as { dependencies: Record<string, string>; devDependencies: Record<string, string> };

    // `linkedom` was a devDependency while `server.mjs` needed it to START. `npm ci --omit=dev`
    // therefore produced a project that installed, built, and then died on `ERR_MODULE_NOT_FOUND`
    // the moment it was asked to serve a page — the exact fault `@ramonda/server` was extracted to
    // end, reintroduced one level up.
    //
    // The DOM comes with the package now, so there is nothing here to put in the wrong section.
    expect(deps.devDependencies).not.toHaveProperty("linkedom");
    expect(deps.dependencies).not.toHaveProperty("linkedom");
    expect(deps.dependencies).toHaveProperty("@ramonda/server");
  });

  test("a page's Head reaches the served HTML", () => {
    const { read } = make("ssr", []);

    // `renderToString` hands back the body and NOTHING else — no title, no meta, no portal blocks.
    // A scaffolded project rendering with it shipped pages with no title and no description, which
    // is invisible to exactly the crawlers server rendering exists for. Measured, not assumed.
    const entry = read("src/entry-server.tsx");
    expect(entry).toContain("renderPage(");
    // The CALL, not the word: the comment above it explains why the other one is wrong, and that
    // explanation is worth more in the generated project than a grep-clean file.
    expect(entry).not.toContain("renderToString(");
    expect(read("index.html")).toContain("<!--head-->");
  });

  test("the shell has somewhere to put a named portal target", () => {
    const { read } = make("ssr", []);

    // Nothing in the template uses one. It is here because `fillDocument` REFUSES a render that
    // collected portal blocks with no marker to put them in — so without this, adding a first
    // `<Portal target={portalTarget("modals")}>` breaks the build, and the fix is one line in a
    // file the reader had no reason to open.
    const shell = read("index.html");
    expect(shell).toContain("<!--portals-->");
    // After the app root: a subtree aims at a named target to escape a stacking context inside it.
    expect(shell.indexOf("<!--portals-->")).toBeGreaterThan(shell.indexOf('<div id="app">'));
  });

  test("an ISR entry caches the whole document, not just the body", () => {
    const { read } = make("ssr", []);

    // Caching the body and filling the shell at send time works until the shell changes under a
    // cached page — and with a head collected per page, it is the head that goes stale first:
    // page A's cached entry served with whatever title the last render left behind.
    const server = read("server.mjs");
    expect(server).toContain("return { html: fillDocument({ template: prodTemplate");
    expect(server).not.toContain("res.end(fillDocument({ template: prodTemplate, html }))");
  });

  test("a page whose data did not arrive is kept neither by the cache nor by the build", () => {
    const { read } = make("ssr", []);
    expect(read("server.mjs")).toMatch(/return \{ html: fillDocument\(.*\), failed \};/);
    const prerender = read("scripts/prerender.mjs");
    // The pages, and the `404.html` beside them.
    expect(prerender).toContain("if (failed !== undefined) {");
    expect(prerender).toContain("missing.failed !== undefined");
    expect(prerender).toContain("if (blocked + failures > 0) process.exit(1);");
  });

  test("the shell is filled through the package, never `String.replace`", () => {
    const { read } = make("ssr", []);

    // `String.prototype.replace` reads `$&`, `$$` and `` $` `` in the REPLACEMENT as patterns, so a
    // page rendering a price — "Save $$ today" — swapped the marker back into its own output and
    // still answered 200. It was found and fixed in this repository's playground; the scaffolded
    // template kept shipping it, which is the argument for the package in one line.
    for (const file of ["server.mjs", "scripts/prerender.mjs"]) {
      expect(read(file), `${file} fills the shell by hand`).not.toContain('replace("<!--ssr-->"');
      expect(read(file)).toContain("fillDocument(");
    }
  });
});

describe("the generated project declares what its own code needs", () => {
  // Found by the second trial: the comment sent a reader looking for a flower; the badge is a round R.
  test("the entry names the devtools badge as it looks", () => {
    const entry =
      make("spa", ["devtools"]).read("src/main.tsx") + make("ssr", ["devtools"]).read("src/entry-client.tsx");
    expect(entry).toContain("round R badge");
    expect(entry).not.toContain("flower");
  });

  test("the SSR template guards the devtools import with `import.meta.env.DEV`, which it declares", () => {
    const { read } = make("ssr", ["devtools"]);

    // The entry says `if (import.meta.env.DEV)`, so the project has to declare it or its own `tsc`
    // fails. `@ramonda/build` defines it per build: true for `dev`, false for `build`.
    expect(read("src/entry-client.tsx")).toContain("import.meta.env.DEV");
    expect(read("global.d.ts")).toContain("readonly DEV: boolean");
  });

  test("the SPA template has no globals to declare at all", () => {
    const { dir, read } = make("spa", ["devtools"]);
    // Vite provides `import.meta.env.DEV`, and the JSX factory is imported per file by the
    // automatic runtime — so there is nothing left for a `global.d.ts` to say.
    expect(existsSync(join(dir, "global.d.ts"))).toBe(false);
    expect(read("src/main.tsx")).toContain("import.meta.env.DEV");
  });
});

/**
 * The decorators are the public API, and they are not parseable JavaScript in any engine. A build
 * that does not transform them emits a file that dies with `SyntaxError: Invalid or unexpected
 * token` the moment a browser reads it — not at build time, not in a test, but on the first page
 * load, in the user's project.
 *
 * That shipped here once. It had been working by accident: `esbuild.jsxInject` put an import in
 * every module, which forced every module through the esbuild transform, and that transform is
 * what strips the decorators. Nobody had chosen it. Removing `jsxInject`, for an unrelated
 * reason, broke the output in silence.
 *
 * Measured against esbuild 0.28.1, on a project with a tsconfig — which every real one has:
 * `target: es2022` compiles decorators into helpers, `esnext` leaves them verbatim, and
 * `node --check` on that output is a SyntaxError. `esnext` is also esbuild's DEFAULT, so saying
 * nothing is the same as saying the wrong thing, and it reads like a modernisation besides.
 *
 * A generated project therefore configures **none** of the three settings that decide this. It
 * takes them from `@ramonda/build`, which is the whole reason that package exists: three values
 * that have to agree with each other, in as many places as an app runs a transform, is not
 * something to hand to somebody who just typed `npm create ramonda`. Then the build parses what it
 * emitted, so if it is somehow got wrong anyway, the build says so rather than the browser.
 */
describe("the decorators survive a scaffolded build", () => {
  /** Everywhere the generated project could configure a transform, with where it lives. */
  function couldConfigureTheTransform(read: (file: string) => string, scripts: Record<string, string>, mode: string) {
    return [
      ["vite.config.ts", read("vite.config.ts")],
      ...(mode === "ssr" ? [["scripts/build.mjs", read("scripts/build.mjs")] as const] : []),
      ...Object.entries(scripts),
    ] as [string, string][];
  }

  /** Comments name these settings on purpose — the question is whether anything SETS one. */
  const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  test("the project names none of the three settings — the package owns them", () => {
    for (const mode of ["spa", "ssr"] as const) {
      const { read, pkg } = make(mode, []);
      const scripts = (pkg as unknown as { scripts: Record<string, string> }).scripts;
      const places = couldConfigureTheTransform(read, scripts, mode);

      // A guard on the guard: if the template is ever restructured so none of these files is
      // found, every assertion below would pass over an empty list and say nothing.
      expect(places.length).toBeGreaterThan(2);

      for (const [where, source] of places) {
        for (const setting of [/\btarget\b\s*[:=]/, /\bjsx\b\s*[:=]/, /jsx-?[iI]mport-?[sS]ource/]) {
          expect(`${mode}/${where}`.concat("\n", code(source))).not.toMatch(setting);
        }
      }
    }
  });

  test("both modes take the settings from the package, in every place they run a transform", () => {
    for (const mode of ["spa", "ssr"] as const) {
      const { read, pkg } = make(mode, []);

      // The dev server and the SPA build, through the Vite plugin.
      expect(read("vite.config.ts")).toContain('from "@ramonda/build/vite"');
      expect(read("vite.config.ts")).toContain("ramonda()");

      // And the SSR production build, which is esbuild directly, through the options object. This
      // is the half that actually shipped broken, because esbuild's default target is the wrong one.
      if (mode === "ssr") {
        expect(read("scripts/build.mjs")).toContain('from "@ramonda/build/esbuild"');
        expect(read("scripts/build.mjs")).toContain("...ramondaOptions");
      }

      expect(pkg.devDependencies).toHaveProperty("@ramonda/build");
    }
  });

  test("the config says what the package is for, where the app would otherwise be configuring it", () => {
    // The reason has to be at the line somebody edits. `server.mjs` used to point at "the one
    // setting (es2022)" in a config that did not mention decorators at all, which is a reason
    // nobody reads at the moment it matters.
    for (const mode of ["spa", "ssr"] as const) {
      const { read } = make(mode, []);
      expect(read("vite.config.ts")).toMatch(/decorator/i);
    }
  });

  test("the build parses every file it emitted", () => {
    for (const mode of ["spa", "ssr"] as const) {
      const { pkg, read } = make(mode, []);
      const scripts = (pkg as unknown as { scripts: Record<string, string> }).scripts;

      // The check has to run over the build OUTPUT, so it has to come after the build, and the
      // `&&` chain has to keep it from running on a build that already failed.
      expect(scripts.build).toMatch(/&&\s*ramonda-check-bundle\s+\S+\s*$/);

      // And it has to be installable, which is the whole reason it moved out of the workspace's
      // private package: `@ramonda/check` is the one a generated project already has.
      expect(pkg.devDependencies).toHaveProperty("@ramonda/check");
      expect(read("package.json")).toContain("ramonda-check-bundle");
    }
  });
});

/**
 * Every package the generated project's own scripts import has to be one the scaffolder installs.
 *
 * This is a whole class of fault, and it stayed invisible for the same reason all the others here
 * did: the scaffolder's tests read files, and CI installs from the workspace, so a package that is
 * merely PRESENT in this monorepo resolves fine and only 404s in a user's project.
 *
 * It had already happened. `server.mjs` was moved from jsdom to linkedom and the scaffolder's
 * dependency list moved with it — but `scripts/prerender.mjs` was left importing jsdom, which now
 * arrives only with the `testing` add-on. So a scaffolded SSR project without that add-on installed,
 * built its bundles, and then died on `ERR_MODULE_NOT_FOUND` at the prerender step. Found by
 * scaffolding against the registry and running the build, which nothing automated had ever done.
 */
describe("the generated project can resolve everything its scripts import", () => {
  /** Every `.mjs` the template ships, wherever it sits. */
  function scripts(dir: string, prefix = ""): [string, string][] {
    const out: [string, string][] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...scripts(path, `${prefix}${entry.name}/`));
      else if (entry.name.endsWith(".mjs")) out.push([`${prefix}${entry.name}`, readFileSync(path, "utf8")]);
    }
    return out;
  }

  /** The package a bare specifier resolves to — `@scope/name/sub` → `@scope/name`, `a/b` → `a`. */
  function packageOf(specifier: string): string | undefined {
    if (specifier.startsWith(".") || specifier.startsWith("node:")) return undefined;
    const parts = specifier.split("/");
    return specifier.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
  }

  test.each(["spa", "ssr"] as const)("%s", (mode) => {
    const { dir, pkg } = make(mode, []);
    const declared = new Set([...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)]);
    const found = scripts(dir);

    // A guard on the guard: SSR ships three of these, and a run that found none would assert nothing.
    if (mode === "ssr") expect(found.length).toBeGreaterThan(0);

    for (const [where, source] of found) {
      for (const match of source.matchAll(/^import\s[^"']*from\s*["']([^"']+)["']/gm)) {
        const name = packageOf(match[1]);
        if (name === undefined) continue;
        expect(declared, `${mode}/${where} imports "${name}", which nothing installs`).toContain(name);
      }
    }
  });
});

/**
 * Type-checking a scaffolded project is NOT tested here, and that is deliberate: it needs a
 * real install to resolve `@ramonda/*` and `vitest`, and a symlink to this workspace's
 * `node_modules` does not provide them (pnpm's isolated layout keeps them in each package's
 * own directory). That check belongs to the end-to-end pass described in
 * `.claude/skills/update-dependencies` — scaffold, install, dev, test, against the registry.
 */

/**
 * The Node floor, which is a REFUSAL rather than a warning.
 *
 * `engines` in package.json is advisory — npm prints a line and `npm create` proceeds — so the number
 * there cannot be the mechanism. The mechanism is a check at the top of `main`, before anything is
 * written, because a project scaffolded on a Node whose toolchain cannot build it is worse than no
 * project: the failure arrives later, somewhere else, and looks like Ramonda's fault.
 *
 * Tested through the exported predicate rather than by spawning the CLI per version. That the CLI
 * actually refuses was verified by running the built entry with `process.versions.node` patched to
 * 22.9.0: it printed the message, exited 1, and wrote no files.
 */
describe("the Node floor", () => {
  test("accepts the pinned version, and rejects anything older and 25", () => {
    // jsdom, which the testing add-on installs, declares `^24.15.0` (measured: 30.1 and 31.3), so a
    // 24.0–24.14 got a project whose tests run on a jsdom that does not support it (review).
    expect(MIN_NODE).toBe("24.15");
    expect(nodeIsSupported("24.15.0")).toBe(true);
    expect(nodeIsSupported("24.16.2")).toBe(true);
    expect(nodeIsSupported("26.0.0")).toBe(true);
    expect(nodeIsSupported("28.1.0")).toBe(true);

    expect(nodeIsSupported("24.14.1")).toBe(false);
    expect(nodeIsSupported("24.0.0")).toBe(false);

    // An odd major jsdom and vitest leave out by name: `^24 || >=26`.
    expect(nodeIsSupported("25.0.0")).toBe(false);
    expect(nodeIsSupported("25.9.1")).toBe(false);

    expect(nodeIsSupported("23.11.0")).toBe(false);
    expect(nodeIsSupported("22.9.0")).toBe(false);
    expect(nodeIsSupported("18.20.4")).toBe(false);
  });

  test("agrees with the engines field, so the advisory and the refusal cannot disagree", () => {
    const pkg = JSON.parse(readFileSync(join(here, "..", "..", "package.json"), "utf8")) as {
      engines?: { node?: string };
    };
    expect(pkg.engines?.node).toBe(`^${MIN_NODE}.0 || >=26.0.0`);
  });
});

/**
 * The `css` add-on: style blocks from the first page, under the strictest config the package has.
 *
 * Read as text here, which is cheap and says WHAT was written. Whether it builds, serves and links
 * its stylesheet is the scaffold gate's question (`scripts/check-scaffold.mjs`), which installs and
 * builds both modes with this add-on.
 */
describe("the css add-on", () => {
  test.each(["spa", "ssr"] as const)("%s: the package, the config and a page written in blocks", (mode) => {
    const { pkg, read, dir } = make(mode, ["css"]);
    expect(pkg.dependencies["@ramonda/css"]).toMatch(/^~\d+\.\d+\.\d+$/);
    expect(existsSync(join(dir, "ramonda.css.ts"))).toBe(true);
    // Generated, and shipped: an editor opened before the first `dev` reads the tokens from here.
    expect(existsSync(join(dir, "css-system", "tokens.css"))).toBe(true);
    expect(existsSync(join(dir, "css-system", "index.ts"))).toBe(true);

    // The first page is a module; its blocks are written there (SSR's shared ones in `modules/ui`).
    const page = read(mode === "spa" ? "src/modules/home/Home.tsx" : "src/modules/ui/styles.ts");
    expect(page).toContain("@@(");
    // Every element's class is a block; a class written as a string has no rule anywhere now.
    for (const file of [
      "src/App.tsx",
      mode === "spa" ? "src/modules/home/Home.tsx" : "src/modules/home/HomePage.tsx",
    ]) {
      expect(read(file)).not.toMatch(/className="/);
    }
  });

  test.each(["spa", "ssr"] as const)("%s: the type check reads blocks, which `tsc` cannot", (mode) => {
    const scripts = (make(mode, ["css"]).pkg as unknown as { scripts: Record<string, string> }).scripts;
    expect(scripts.typecheck).toBe("ramonda-css");
  });

  test.each(["spa", "ssr"] as const)("%s: the plugin is in every build that compiles a block", (mode) => {
    const { read } = make(mode, ["css"]);
    expect(read("vite.config.ts")).toContain('import { ramondaCss } from "@ramonda/css/vite";');
    expect(read("vite.config.ts")).toMatch(/plugins: \[ramonda\(\), ramondaCss\(\)\]/);
    if (mode === "ssr") {
      const build = read("scripts/build.mjs");
      expect(build).toContain('import { ramondaCss } from "@ramonda/css/esbuild";');
      expect(build).toMatch(/plugins: \[ramonda\(\), ramondaCss\(\{ filter: /);
    }
  });

  test("ssr: production compiles the JSX, as the dev server does", () => {
    // Without the plugin, `dev` ran the compiled templates and a production build the plain `jsx()`
    // calls — two code paths, and a difference between them shows in one place only.
    const build = make("ssr", []).read("scripts/build.mjs");
    expect(build).toContain('import { ramonda, ramondaOptions } from "@ramonda/build/esbuild";');
    expect(build).toMatch(/\n  plugins: \[ramonda\(\)\],\n/);
  });

  /**
   * No import of `tokens.css` to remember: both plugins add it beside every file holding a block,
   * and every token this page reads, it reads in a block. The scaffold gate checks the tokens reach
   * the built page.
   */
  test.each(["spa", "ssr"] as const)("%s: the entry is the template's own", (mode) => {
    const entry = mode === "spa" ? "src/main.tsx" : "src/entry-client.tsx";
    expect(make(mode, ["css"]).read(entry)).toBe(make(mode, []).read(entry));
  });

  test.each(["spa", "ssr"] as const)("%s: the old stylesheet's rules are gone, and the scheme stays", (mode) => {
    const { read } = make(mode, ["css"]);
    const base = mode === "spa" ? read("src/style.css") : read("index.html");
    expect(base).not.toMatch(/\.card\b/);
    expect(base).toContain("color-scheme: light dark");
  });

  test("the config is the strict one: colours and lengths only from tokens", () => {
    const config = make("spa", ["css"]).read("ramonda.css.ts");
    expect(config).toContain('"<color>": { hardcoded: false }');
    expect(config).toContain('"<length>": { hardcoded: false }');
    expect(config).toContain("unknownCustomProperties: false");
    expect(config).toContain("styleOtherElements: false");
  });

  test.each(["spa", "ssr"] as const)("%s: without it, nothing of it", (mode) => {
    const { pkg, read, dir } = make(mode, []);
    expect(pkg.dependencies["@ramonda/css"]).toBeUndefined();
    expect(existsSync(join(dir, "ramonda.css.ts"))).toBe(false);
    expect(read("src/App.tsx")).not.toContain("@@(");
    expect((pkg as unknown as { scripts: Record<string, string> }).scripts.typecheck).toBe("tsc --noEmit");
    expect(read("vite.config.ts")).not.toContain("ramondaCss");
  });
});

/**
 * The tests go through the transform the app does. The config used to carry an `esbuild` block,
 * which Vite 8 only translates into Oxc's settings — and Oxc cannot lower a decorator, so a project
 * with the `testing` add-on failed its first `vitest run` with `SyntaxError: Invalid or unexpected
 * token`. Measured on a scaffolded project.
 */
describe("the testing add-on", () => {
  /** What it catches is planted in `scripts/check-scaffold.mjs`, which installs the project and runs it. */
  test("an SSR project gets a test for every page, naming each route of its table", () => {
    for (const addons of [["testing"], ["testing", "css"]] as const) {
      const ssr = make("ssr", [...addons]);
      const written = ssr.read("src/every-page.test.tsx");
      const routes = [...ssr.read("src/App.tsx").matchAll(/^ {2}"([^"]+)": </gm)].map((match) => match[1]);
      expect(routes).toHaveLength(4);
      for (const route of routes) expect(written).toContain(`  "${route}": "`);
      expect(ssr.read("AGENTS.md")).toContain("src/every-page.test.tsx");
    }
    expect(existsSync(join(make("spa", ["testing"]).dir, "src/every-page.test.tsx"))).toBe(false);
    const without = make("ssr", []);
    expect(existsSync(join(without.dir, "src/every-page.test.tsx"))).toBe(false);
    expect(without.read("AGENTS.md")).not.toContain("every-page");
  });

  test.each(["spa", "ssr"] as const)("%s: the tests take the app's plugin, not an esbuild block", (mode) => {
    const config = make(mode, ["testing"]).read("vitest.config.ts");
    expect(config).toContain('import { ramonda } from "@ramonda/build/vite";');
    expect(config).toMatch(/plugins: \[ramonda\(\)\]/);
    expect(config).not.toContain("esbuild");
  });

  test.each(["spa", "ssr"] as const)("%s: and with blocks, the plugin that reads them", (mode) => {
    const config = make(mode, ["testing", "css"]).read("vitest.config.ts");
    expect(config).toContain('import { ramondaCss } from "@ramonda/css/vite";');
    expect(config).toMatch(/plugins: \[ramonda\(\), ramondaCss\(\)\]/);
  });
});

/**
 * Biome with style blocks: `biome lint .` stops at the first `@@(`, measured on a scaffolded project.
 * So `src` — where blocks are written — goes through `ramonda-css`, which runs the project's own biome
 * over what it can parse, and biome's own run takes everything else.
 */
describe("the biome add-on with the css add-on", () => {
  test.each(["spa", "ssr"] as const)("%s: src goes through the wrapper, the rest through biome", (mode) => {
    const scripts = (make(mode, ["biome", "css"]).pkg as unknown as { scripts: Record<string, string> }).scripts;
    expect(scripts.lint).toBe("biome lint . && ramonda-css lint src");
    expect(scripts.format).toBe("biome format --write . && ramonda-css format src");
  });

  test("and biome's own run leaves out src, the build's output and the generated tokens", () => {
    const config = JSON.parse(make("spa", ["biome", "css"]).read("biome.json")) as { files: { includes: string[] } };
    expect(config.files.includes).toEqual(["**", "!src", "!dist", "!css-system"]);
  });

  test("without blocks, biome runs as it is", () => {
    const scripts = (make("spa", ["biome"]).pkg as unknown as { scripts: Record<string, string> }).scripts;
    expect(scripts.lint).toBe("biome lint .");
    expect(scripts.format).toBe("biome format --write .");
  });
});

/**
 * What a newcomer met in the files the scaffolder writes — found by an agent building an app from
 * the docs alone, each a minute lost or a wrong turn.
 */
describe("the generated project, read by a newcomer", () => {
  test("`test` runs once and exits; watching is its own script", () => {
    // `vitest` alone watches, so a pre-commit or CI step that ran `npm test` never returned.
    for (const mode of ["spa", "ssr"] as const) {
      const scripts = (make(mode, ["testing"]).pkg as unknown as { scripts: Record<string, string> }).scripts;
      expect(scripts.test).toBe("vitest run");
      expect(scripts["test:watch"]).toBe("vitest");
    }
  });

  test("`check` runs everything the project has, and only that", () => {
    const scriptsOf = (mode: "spa" | "ssr", addons: ScaffoldOptions["addons"]) =>
      (make(mode, addons).pkg as unknown as { scripts: Record<string, string> }).scripts;

    expect(scriptsOf("ssr", ["testing", "biome"]).check).toBe(
      "npm run lint && npm run format:check && npm test && npm run build",
    );
    expect(scriptsOf("spa", ["testing"]).check).toBe("npm test && npm run build");
    // `build` already runs the type check and `ramonda-check`, so nothing else is needed for a bare one.
    expect(scriptsOf("spa", []).check).toBe("npm run build");
    expect(scriptsOf("spa", []).build).toContain("typecheck");
  });

  /**
   * The pages moved out of `src/App.tsx` into `src/modules/`, and their comments with them — so every
   * source file is read, not the one the comments used to live in.
   */
  test("no comment names a file the project does not have", () => {
    for (const addons of [[], ["css"]] as ScaffoldOptions["addons"][]) {
      const { dir, read } = make("ssr", addons);
      const sources = readdirSync(join(dir, "src"), { recursive: true, encoding: "utf8" }).filter((path) =>
        /\.tsx?$/.test(path),
      );
      expect(sources).toContain(join("modules", "home", "HomePage.tsx"));
      for (const source of sources) {
        for (const named of read(join("src", source)).matchAll(/`([\w-]+\.(?:tsx?|mjs))`/g)) {
          const file = named[1];
          const there =
            readdirSync(join(dir, "src")).includes(file) ||
            readdirSync(dir).includes(file) ||
            readdirSync(join(dir, "scripts")).includes(file);
          expect(there, `src/${source} names \`${file}\``).toBe(true);
        }
      }
    }
  });

  test("the devtools guard is the one the docs teach, in both modes", () => {
    // The SSR entry used `__DEV__` while its own `global.d.ts` said a reader's code should use
    // `import.meta.env.DEV`; a newcomer copying the entry learned the other one.
    expect(make("spa", ["devtools"]).read("src/main.tsx")).toContain("if (import.meta.env.DEV) {");
    const ssr = make("ssr", ["devtools"]).read("src/entry-client.tsx");
    expect(ssr).toContain("if (import.meta.env.DEV) {");
    expect(ssr).not.toContain("__DEV__");
  });

  test("the pnpm settings file says npm and yarn ignore it", () => {
    // An npm project with a `pnpm-workspace.yaml` looks like a pnpm monorepo until this is said.
    expect(make("spa", []).read("pnpm-workspace.yaml")).toMatch(/npm and yarn ignore this file/);
  });
});

describe("the generated README", () => {
  /**
   * A package chosen at the start was installed and then never mentioned: no code used it and no
   * file said where to begin with it, so the first step with each started from a blank page.
   */
  test("names each package chosen, with the page to start from, and no other", () => {
    const readme = make("spa", ["query", "form", "css"]).read("README.md");
    expect(readme).toContain("## The packages you chose");
    expect(readme).toContain("https://ramonda.dev/query");
    expect(readme).toContain("https://ramonda.dev/forms");
    expect(readme).toContain("https://ramonda.dev/style-blocks");
    expect(readme).not.toContain("https://ramonda.dev/lens");
  });

  test("names the command to run before a commit, in every project", () => {
    for (const mode of ["spa", "ssr"] as const) expect(make(mode, []).read("README.md")).toContain("`npm run check`");
  });

  test("an SSR project says how to run it on another port", () => {
    expect(make("ssr", []).read("README.md")).toContain("PORT=");
  });

  test("with nothing chosen, the section is not there", () => {
    expect(make("spa", []).read("README.md")).not.toContain("## The packages you chose");
  });

  test("says what `typecheck` is when it is not `tsc`", () => {
    expect(make("spa", ["css"]).read("README.md")).toMatch(/`typecheck`[^\n]*`ramonda-css`/);
  });
});

/**
 * `AGENTS.md`, what a coding agent reads first. Found by the docs-only trial: the agent learned the
 * framework from its feedback loop, and had to discover the loop — the command that proves a change,
 * what a code means, the rules a habit from elsewhere breaks. What the file says is held to the docs
 * here, so a renamed page or a retired code fails this rather than sending an agent nowhere.
 */
describe("the generated AGENTS.md", () => {
  const docs = join(workspace, "apps", "docs", "content");
  const diagnostics = readFileSync(join(docs, "reference", "diagnostics.md"), "utf8");
  const combos = [
    ["spa", []],
    ["ssr", []],
    ["spa", ["router", "query", "form", "lens", "css", "devtools", "testing", "biome"]],
    ["ssr", ["router", "query", "form", "lens", "css", "devtools", "testing", "biome"]],
  ] as const;

  test("is written in every project, with a CLAUDE.md that points at it", () => {
    for (const [mode, addons] of combos) {
      const project = make(mode, [...addons]);
      expect(project.read("AGENTS.md")).toContain("`npm run check`");
      expect(project.read("CLAUDE.md")).toBe("@AGENTS.md\n");
    }
  });

  test("names every step the project's own `check` script runs, and no other", () => {
    for (const [mode, addons] of combos) {
      const project = make(mode, [...addons]);
      const check = (JSON.parse(project.read("package.json")) as { scripts: Record<string, string> }).scripts.check;
      const line =
        project
          .read("AGENTS.md")
          .split("\n")
          .find((l) => l.startsWith("Run `npm run check`")) ?? "";
      expect(line.includes("lint")).toBe(check.includes("npm run lint"));
      expect(line.includes("format check")).toBe(check.includes("format:check"));
      expect(line.includes("the tests")).toBe(check.includes("npm test"));
      expect(line).toContain("ramonda-check");
    }
  });

  test("every page it links is one the docs have", () => {
    for (const [mode, addons] of combos) {
      const text = make(mode, [...addons]).read("AGENTS.md");
      const links = [...text.matchAll(/https:\/\/ramonda\.dev(\/[a-z0-9/.-]*)?/g)].map((m) =>
        (m[1] ?? "/").replace(/\.$/, ""),
      );
      expect(links.length).toBeGreaterThan(3);
      // The text the docs build writes beside the pages — `apps/docs/scripts/page-text.mjs`.
      const built = readFileSync(join(workspace, "apps", "docs", "scripts", "build-content.mjs"), "utf8");
      for (const file of ["llms.txt", "llms-full.txt"]) expect(built).toContain(`"${file}"`);
      for (const link of links) {
        if (link === "/llms.txt" || link === "/llms-full.txt") continue;
        if (link.endsWith(".md")) {
          const page = link.slice(0, -3);
          expect(existsSync(join(docs, `${page}.md`)) || existsSync(join(docs, page, "index.md")), link).toBe(true);
          continue;
        }
        const code = /^\/reference\/diagnostics\/(rm[a-z]\d+)$/.exec(link);
        if (code) {
          expect(diagnostics, link).toMatch(new RegExp(`^## ${code[1].toUpperCase()} — `, "m"));
          continue;
        }
        const page = link.replace(/\/$/, "");
        const exists = existsSync(join(docs, `${page || "/index"}.md`)) || existsSync(join(docs, page, "index.md"));
        expect(exists, link).toBe(true);
      }
    }
  });

  test("every code it names is one the diagnostics page explains, and not a retired one", () => {
    for (const [mode, addons] of combos) {
      for (const [code] of make(mode, [...addons])
        .read("AGENTS.md")
        .matchAll(/\bRM[DQFL]\d{3}\b/g)) {
        expect(diagnostics, code).toMatch(new RegExp(`^## ${code} — (?!retired)`, "m"));
      }
    }
  });

  test("says only what the project has", () => {
    const bare = make("spa", []).read("AGENTS.md");
    expect(bare).not.toContain("<Select>");
    expect(bare).not.toContain("allowDiagnostics");
    expect(bare).not.toContain("ramonda-css");
    expect(bare).not.toContain("entry-server");
    const full = make("ssr", ["form", "testing", "css"]).read("AGENTS.md");
    expect(full).toContain("<Select>");
    expect(full).toContain('allowDiagnostics("RMD020")');
    expect(full).toContain("ramonda-css explain");
    expect(full).toContain("src/entry-server.tsx");
  });
});

/**
 * Writing into a folder that already holds files — `--overwrite`, and the common start: `git init`, a
 * README, a `.gitignore`, then the app. Found by the trial: its `.gitignore` listed `secret.env` and was
 * replaced without a word, so the next `git add -A` would have committed the secret.
 */
describe("a folder that already has files", () => {
  function into(files: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), "ramonda-scaffold-into-"));
    dirs.push(dir);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    const result = scaffold({ targetDir: dir, name: "into", mode: "spa", addons: ["css"] });
    return { dir, result, read: (file: string) => readFileSync(join(dir, file), "utf8") };
  }

  test("keeps every line of its .gitignore, and adds the template's", () => {
    const { read } = into({ ".gitignore": "secret.env\n" });
    const ignore = read(".gitignore");
    expect(ignore).toContain("secret.env");
    expect(ignore).toContain("node_modules");
  });

  test("keeps its README, and writes the project's beside it", () => {
    const { read } = into({ "README.md": "MY README\n" });
    expect(read("README.md")).toBe("MY README\n");
    expect(read("README.ramonda.md")).toContain("## Before a commit");
  });

  test("keeps its AGENTS.md and CLAUDE.md, and writes the project's beside them", () => {
    const { read, result } = into({ "AGENTS.md": "MY RULES\n", "CLAUDE.md": "MINE\n" });
    expect(read("AGENTS.md")).toBe("MY RULES\n");
    expect(read("CLAUDE.md")).toBe("MINE\n");
    expect(read("AGENTS.ramonda.md")).toContain("`npm run check`");
    expect(read("CLAUDE.ramonda.md")).toBe("@AGENTS.md\n");
    expect(result.replaced).toEqual([]);
    expect(result.kept).toEqual(["AGENTS.md", "CLAUDE.md"]);
  });

  /**
   * Found by the second trial: its `CLAUDE.md` was its own, but ended in `@AGENTS.md` — the one line
   * the project's file is — and a `CLAUDE.ramonda.md` was written beside it anyway, a file the user
   * had to decide about that did nothing.
   */
  test("says in the README why biome.json leaves src out, when blocks and Biome are both chosen", () => {
    const { read } = make("spa", ["css", "biome"]);
    expect(read("biome.json")).toContain('"!src"');
    expect(read("README.md")).toContain("`biome.json` leaves `src` out, and that is not `src` going unlinted");
    expect(make("spa", ["biome"]).read("README.md")).not.toContain("leaves `src` out");
  });

  test("writes no CLAUDE.ramonda.md beside a CLAUDE.md that already loads AGENTS.md", () => {
    const { read, result, dir } = into({ "CLAUDE.md": "# mine\n\nSome rules.\n\n@AGENTS.md\n" });
    expect(read("CLAUDE.md")).toBe("# mine\n\nSome rules.\n\n@AGENTS.md\n");
    expect(existsSync(join(dir, "CLAUDE.ramonda.md"))).toBe(false);
    expect(result.kept).toEqual([]);
  });

  test("names every other file it replaced, and only those", () => {
    const { result } = into({ "src/App.tsx": "mine\n", "notes.txt": "untouched\n", "README.md": "MY README\n" });
    expect(result.replaced).toEqual(["src/App.tsx"]);
  });

  test("a .gitignore that already has every line is kept as it was, and not said to have gained any", () => {
    const template = into({}).read(".gitignore");
    const { result, read } = into({ ".gitignore": template });
    expect(read(".gitignore")).toBe(template);
    expect(result.kept).toEqual([]);
  });

  test("a README identical to the project's is not written a second time", () => {
    const template = into({}).read("README.md");
    const { dir, result } = into({ "README.md": template });
    expect(existsSync(join(dir, "README.ramonda.md"))).toBe(false);
    expect(result.kept).toEqual([]);
  });

  test("README.ramonda.md is in the way only when it would be written", () => {
    const template = into({}).read("README.md");
    const dir = mkdtempSync(join(tmpdir(), "ramonda-scaffold-into-"));
    dirs.push(dir);
    writeFileSync(join(dir, "README.md"), template);
    mkdirSync(join(dir, "README.ramonda.md"));
    expect(() => scaffold({ targetDir: dir, name: "into", mode: "spa", addons: ["css"] })).not.toThrow();
  });

  test("a .gitignore ending in many blank lines is merged at once", () => {
    // CodeQL's find: the trailing line endings were cut with `(\r?\n)+$`, which retries from every
    // character — 4.3 s on 50,000 of them. The best of three, for a loaded runner.
    const times = [0, 1, 2].map(() => {
      const started = performance.now();
      into({ ".gitignore": `secret.env${"\n".repeat(50_000)}x` });
      return performance.now() - started;
    });
    expect(Math.min(...times)).toBeLessThan(1000);
  });

  test("a .gitignore's escaped trailing space is kept", () => {
    expect(into({ ".gitignore": "foo\\ \n" }).read(".gitignore")).toContain("foo\\ \n");
  });

  test("an empty .gitignore does not start with blank lines", () => {
    expect(into({ ".gitignore": "" }).read(".gitignore").startsWith("\n")).toBe(false);
  });

  test("an empty folder replaces nothing", () => {
    expect(into({}).result.replaced).toEqual([]);
  });

  // Found in review of the first version, each measured on the built scaffolder.
  test("names a package.json it replaced — the file most often already there", () => {
    const { result } = into({ "package.json": '{ "name": "mine" }\n', "src/App.tsx": "mine\n" });
    expect(result.replaced).toEqual(["package.json", "src/App.tsx"]);
  });

  test("adds only the lines the .gitignore lacks, once", () => {
    const lines = into({ ".gitignore": "node_modules\nsecret.env\n" }).read(".gitignore").split("\n");
    expect(lines.filter((line) => line === "node_modules")).toHaveLength(1);
    expect(lines).toContain("dist");
  });

  test("does not undo a line the .gitignore negates", () => {
    const lines = into({ ".gitignore": "!dist\n" }).read(".gitignore").split("\n");
    expect(lines).not.toContain("dist");
    expect(lines).toContain("node_modules");
  });

  test("keeps the .gitignore's own line endings", () => {
    const text = into({ ".gitignore": "secret.env\r\n" }).read(".gitignore");
    expect(text).toContain("node_modules\r\n");
    expect(text.replaceAll("\r\n", "")).not.toContain("\n");
  });

  test("does not read a file the template does not write", () => {
    // Unreadable stands in for a 2 GB video: the scaffolder used to read the whole folder first.
    const dir = mkdtempSync(join(tmpdir(), "ramonda-scaffold-unread-"));
    dirs.push(dir);
    writeFileSync(join(dir, "huge.bin"), "x");
    chmodSync(join(dir, "huge.bin"), 0o000);
    expect(() => scaffold({ targetDir: dir, name: "x", mode: "spa", addons: [] })).not.toThrow();
  });

  describe("a path in the way is refused before anything is written", () => {
    function blocked(arrange: (dir: string, outside: string) => void, named: string) {
      const dir = mkdtempSync(join(tmpdir(), "ramonda-scaffold-way-"));
      const outside = mkdtempSync(join(tmpdir(), "ramonda-scaffold-outside-"));
      dirs.push(dir, outside);
      writeFileSync(join(outside, "theirs.txt"), "theirs\n");
      arrange(dir, outside);
      // The sentence, naming the path — an errno mentioning it passed this once (`ENOTDIR … src/App.tsx`).
      expect(() => scaffold({ targetDir: dir, name: "x", mode: "spa", addons: [] })).toThrow(
        new RegExp(`^In the way in .*: ${named.replace(".", "\\.")}(,|\\.)`),
      );
      expect(existsSync(join(dir, "package.json"))).toBe(false);
      expect(readFileSync(join(outside, "theirs.txt"), "utf8")).toBe("theirs\n");
    }

    test("a link where the template writes — never followed out of the folder", () => {
      blocked((dir, outside) => symlinkSync(join(outside, "theirs.txt"), join(dir, "index.html")), "index.html");
      blocked((dir, outside) => symlinkSync(join(outside, "theirs.txt"), join(dir, ".gitignore")), ".gitignore");
    });

    test("a folder where the template writes a file", () => {
      blocked((dir) => mkdirSync(join(dir, "index.html")), "index.html");
    });

    test("a file where the template needs a folder", () => {
      blocked((dir) => writeFileSync(join(dir, "src"), "x"), "src");
    });
  });
});

/** Found by the agent building an app from the docs alone, on its first real use of each add-on. */
describe("the add-ons, as a first real use meets them", () => {
  const scriptsOf = (mode: "spa" | "ssr", addons: ScaffoldOptions["addons"]) =>
    (make(mode, addons).pkg as unknown as { scripts: Record<string, string> }).scripts;

  test("`check` checks the formatting too, without writing — unformatted code passed it", () => {
    expect(scriptsOf("spa", ["biome", "css"])["format:check"]).toBe("biome format . && ramonda-css format --check src");
    expect(scriptsOf("spa", ["biome"])["format:check"]).toBe("biome format .");
    expect(scriptsOf("spa", ["biome"]).check).toContain("npm run format:check");
  });

  test("`form` installs bguard, which every example on the Forms pages imports", () => {
    const { pkg } = make("spa", ["form"]);
    expect(pkg.dependencies.bguard).toMatch(/^\^?\d/);
    expect(make("spa", []).pkg.dependencies.bguard).toBeUndefined();
  });

  test("the test config registers the cleanup that unmounts each test's tree", () => {
    // Without `globals: true` the second test that mounted the app found the first one's Router live.
    expect(make("spa", ["testing"]).read("vitest.config.ts")).toContain("globals: true");
  });

  test("the SSR build compiles a style block in a `.ts` file, as dev and the tests do", () => {
    expect(make("ssr", ["css"]).read("scripts/build.mjs")).toContain("filter: /src\\/.*\\.tsx?$/");
  });

  test("biome counts <Select> and <TextArea> as the controls a label names", () => {
    const biome = JSON.parse(make("spa", ["biome"]).read("biome.json"));
    expect(biome.linter.rules.a11y.noLabelWithoutControl.options.inputComponents).toEqual(["Select", "TextArea"]);
  });
});
