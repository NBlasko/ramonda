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

/** The repository, whose `node_modules` a temp project resolves the package through. */
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
import { createServer as createServer8, type ViteDevServer } from "vite";
import { createServer as createServer7 } from "vite-7";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { ramondaCss } from "../adapters/vite";

/**
 * A real dev server, saving a file — the only thing that can say what an author SEES after a save.
 *
 * `vite.test.ts` calls the hooks directly and `viteBuild.test.ts` runs a production build. Neither
 * can ask this, because the fault is an ordering one and it only exists while a server is running:
 * a save invalidates the file and its stylesheet, Vite sends both in one update payload, and the
 * client fetches them together. The stylesheet is a string out of a Map and the file has to run the
 * compiler, so the stylesheet always answers first — and, before `handleHotUpdate` existed, it
 * answered out of a sheet still holding the previous save's blocks. Measured here, three saves in a
 * row, every one of them exactly one save behind.
 */

/**
 * Both majors an app may be on. Vite 8 resolves the stylesheet's id, runs the transform and serves
 * the update through code that is not Vite 7's, so a save is asked of each.
 */
const VITES = [
  ["Vite 8", createServer8],
  ["Vite 7", createServer7 as unknown as typeof createServer8],
] as const;

/** The Vite the tests in the current `describe.each` run against. */
let createServer: typeof createServer8 = createServer8;

const servers: ViteDevServer[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (const one of servers.splice(0)) await one.close();
  for (const one of roots.splice(0)) rmSync(one, { recursive: true, force: true });
});

/** The classes the emitted JavaScript names, and the classes the stylesheet defines. */
/** One quoted string may hold SEVERAL classes — a split shorthand is `_merge("r-pt-… r-pr-… …")`. */
const named = (code: string) =>
  [...code.matchAll(/"((?:r-[\w-]+ ?)+)"/g)].flatMap((each) => (each[1] ?? "").trim().split(" "));
const defined = (code: string) => [...code.matchAll(/\.(r-[\w-]+)/g)].map((each) => each[1]);

async function serve(source: string, config?: string, alongside?: string, before: readonly object[] = []) {
  /**
   * `realpathSync`, and it had to be measured: on macOS a temporary directory is `/var/…`, which is
   * a symlink to `/private/var/…`. Vite resolves the id through the real path and then checks it
   * against `server.fs.allow`, which still holds the symlinked root — so nothing under it is allowed
   * to load and every request comes back *Does the file exist?* about a file that does.
   */
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ramonda-css-hmr-")));
  roots.push(root);
  /**
   * A config's `import { kind } from "@ramonda/css/config"` is RUN, so it has to resolve.
   *
   * It used to resolve through `NODE_PATH`, which pnpm points at its hoisted `.pnpm/node_modules` —
   * an artefact of one machine's install history that a clean checkout does not have. The
   * REPOSITORY's, not the package's: a package does not contain itself.
   */
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "src"), { recursive: true });
  const runtime = join(root, "runtime.js");
  writeFileSync(runtime, "export const block = (...a) => a;\nexport const merge = (...a) => a;\n");
  const file = join(root, "src", "main.ts");
  writeFileSync(file, source);
  const configPath = join(root, "ramonda.css.ts");
  if (config !== undefined) writeFileSync(configPath, config);
  const second = join(root, "src", "second.ts");
  if (alongside !== undefined) writeFileSync(second, alongside);

  /** Keeps a request in the middle of its transforms, as a slow one is, until it is let go. */
  const holding = {
    suffix: undefined as string | undefined,
    reached: () => {},
    at: "transform",
    until: Promise.resolve(),
    async here(at: string, id: string) {
      if (holding.at !== at || holding.suffix === undefined || !id.endsWith(holding.suffix)) return false;
      holding.suffix = undefined;
      holding.reached();
      await holding.until;
      return true;
    },
    plugin: {
      name: "hold-a-request",
      async load(id: string) {
        // The text as it was when the request began, whatever is written while it waits.
        const text = id.endsWith("main.ts") ? readFileSync(file, "utf8") : null;
        return (await holding.here("load", id)) ? text : null;
      },
      async transform(_code: string, id: string) {
        await holding.here("transform", id);
        return null;
      },
    },
  };
  /** Asks for a module and answers once the request is held, with the way to let it finish. */
  async function hold(url: string, at = "transform") {
    holding.at = at;
    let letGo = () => {};
    holding.until = new Promise((resolve) => (letGo = resolve));
    const reached = new Promise<void>((resolve) => (holding.reached = resolve));
    holding.suffix = url;
    const answer = server.transformRequest(url);
    await reached;
    return async () => {
      letGo();
      await answer;
    };
  }

  const server = await createServer({
    root,
    logLevel: "silent",
    // The real watcher OFF, and that is what makes this test deterministic rather than nearly so.
    // Measured: chokidar fires its own event for the same write, so `sent.length` grew from a
    // payload that belonged to the PREVIOUS save and the fetch ran before this one was handled.
    // The trace showed 3 and 4 payloads where the test had made 2 and 3 saves. Nothing here is
    // about chokidar noticing a file; the change event is emitted below, which is the input the
    // plugin is under test for.
    server: { middlewareMode: true, ws: false, watch: null },
    plugins: [...(before as never[]), ramondaCss({ runtime }) as never, holding.plugin as never],
  });
  servers.push(server);

  /** Every update payload the server would have sent, so a save can be waited for rather than slept on. */
  const sent: { type: string }[] = [];
  (server.hot as unknown as { send: (payload: { type: string }) => void }).send = (payload) => {
    sent.push(payload);
  };

  /**
   * A save, and the wait for the server to have finished handling it.
   *
   * **One save is one payload, because the real watcher is off** — see `createServer` above. It was
   * not, and this waited for `sent.length` to grow by any amount: chokidar fired its own event for
   * the same write, so the wait could be satisfied by a payload belonging to the PREVIOUS save and
   * the fetch ran before this one had been handled. Measured over repeated whole-suite runs, it
   * failed about one run in four, only under the load of the other files — and a trace showed 3 and
   * 4 payloads where the test had made 2 and 3 saves.
   *
   * The first repair was a longer wait, which is what one reaches for when the cause is a guess. It
   * made the window smaller and left the race. Vitest's own timeout is what should end a hang.
   */
  async function save(next: string) {
    const before = sent.length;
    writeFileSync(file, next);
    server.watcher.emit("change", file);
    for (let waited = 0; sent.length === before && waited < 30_000; waited += 10) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(sent.length).toBeGreaterThan(before);
  }

  /**
   * A cold load: the file, then its stylesheet. That is the real order — the client learns the
   * stylesheet exists only from the import the transform appended, so it cannot ask for it first.
   */
  async function firstLoad() {
    const js = await server.transformRequest("/src/main.ts");
    const css = await server.transformRequest("/src/main.ts.ramonda-css.css");
    return { css: defined(css?.code ?? ""), js: named(js?.code ?? "") };
  }

  /**
   * After a save, both modules are already in the graph and the client fetches them TOGETHER — with
   * the stylesheet answering first, which is the order the race actually produces.
   */
  async function fetchBoth() {
    const [css, js] = await Promise.all([
      server.transformRequest("/src/main.ts.ramonda-css.css"),
      server.transformRequest("/src/main.ts"),
    ]);
    return { css: defined(css?.code ?? ""), js: named(js?.code ?? "") };
  }

  /**
   * A save of `ramonda.css.ts`, through the WATCHER — so the server's own plugin instance handles
   * it, which is the whole point.
   *
   * Calling `ramondaCss(…).handleHotUpdate` directly was the first version and it measured nothing:
   * a fresh plugin has an empty memo, so it regenerated the stylesheet (which is filesystem state)
   * and invalidated no module (which is instance state). The test passed the half it could not have
   * failed and failed the half that works.
   */
  async function saveConfig(next: string) {
    writeFileSync(configPath, next);
    server.watcher.emit("change", configPath);
    // The config path is not in the module graph, so no payload is sent and there is nothing to
    // wait for by counting one. The hook is awaited by the server before it returns from the event.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  /** What `css-system/tokens.css` currently says one variable is. */
  const variable = () => {
    const sheet = join(root, "css-system", "tokens.css");
    if (!existsSync(sheet)) return "(no file)";
    return /--space-gutter:\s*([^;]+)/.exec(readFileSync(sheet, "utf8"))?.[1] ?? "(not in it)";
  };

  return { sent, save, saveConfig, variable, firstLoad, fetchBoth, hold, server, second };
}

const withDisplay = (display: string) =>
  `const a = @@( display: ${display}; );\nexport default a;\nif (import.meta.hot) import.meta.hot.accept();\n`;

describe.each(VITES)("on %s", (_name, create) => {
  beforeAll(() => {
    createServer = create;
  });

  test("the stylesheet a save serves defines the class that save's JavaScript names", async () => {
    const { save, firstLoad, fetchBoth } = await serve(withDisplay("flex"));

    const first = await firstLoad();
    expect(first.js).toEqual(first.css);
    expect(first.js).toEqual(["r-disp-flex"]);

    // Three in a row, because being one behind looks identical to being right on the first save.
    for (const display of ["grid", "block", "inline-flex"]) {
      await save(withDisplay(display));
      const both = await fetchBoth();
      expect(both.css).toEqual(both.js);
      expect(both.js).toEqual([`r-disp-${display}`]);
    }
  });

  test("a file that loses its last block loses its rules on the same save", async () => {
    const { save, firstLoad, fetchBoth } = await serve(withDisplay("flex"));
    expect((await firstLoad()).css).toEqual(["r-disp-flex"]);

    await save(`export default 1;\nif (import.meta.hot) import.meta.hot.accept();\n`);
    const both = await fetchBoth();
    expect(both.js).toEqual([]);
    expect(both.css).toEqual([]);
  });

  test("a save that cannot compile is not reported by the watcher, and is reported by the transform", async () => {
    const { save, firstLoad, server } = await serve(withDisplay("flex"));
    await firstLoad();

    // The hot update swallows it: this is not where an author should meet a diagnostic.
    await expect(save(`const a = @@( display: ; );\nexport default a;\n`)).resolves.toBeUndefined();

    // The transform is, at the author's own line.
    await expect(server.transformRequest("/src/main.ts")).rejects.toThrow();
  });

  /**
   * SAVING `ramonda.css.ts` while the server is running.
   *
   * The config is the file the playground's own copy calls *here to be CHANGED* — a variable's value,
   * a unit list, a property switched off. Measured, saving it did NOTHING: `recompile` takes only
   * files that hold a block, and a config holds none, so it returned at the first line.
   *
   * Two halves, and the second is the sharp one:
   *
   * - every already-compiled file keeps the rules the OLD config gave it, so a narrowed `units` or a
   *   newly forbidden property is not enforced until each file is touched by hand;
   * - `css-system/tokens.css` is written by codegen at `buildStart` and never again, so a design
   *   token changed from `16px` to `40px` still served `16px`. That file is a plain stylesheet the
   *   project imports once — nothing else was ever going to regenerate it.
   *
   * Both are invisible: the page is simply wrong, and a restart is the only thing that fixes it.
   */
  test("saving the config regenerates the variables stylesheet", async () => {
    const gutter = (value: string) =>
      `import { kind } from "@ramonda/css/config";\n` +
      `export default { tokens: { $space: kind("length", { gutter: "${value}" }) } };\n`;

    const { saveConfig, firstLoad, variable } = await serve(withDisplay("flex"), gutter("16px"));
    await firstLoad();
    expect(variable()).toBe("16px");

    await saveConfig(gutter("40px"));
    expect(variable()).toBe("40px");
  });

  test("and every file already compiled is checked against the new config", async () => {
    const units = (unit: string) => `export default { units: { length: ["${unit}"] } };\n`;
    const block = `const a = @@( padding: 2rem; );\nexport default a;\nif (import.meta.hot) import.meta.hot.accept();\n`;

    const { saveConfig, firstLoad, server } = await serve(block, units("rem"));
    // It compiles under the config it was written for, which is the control.
    expect((await firstLoad()).js).toEqual(["r-p-", "r-pt-2rem", "r-pr-2rem", "r-pb-2rem", "r-pl-2rem"]);

    await saveConfig(units("px"));

    // `2rem` is not permitted any more, and the author is told at their own line rather than on a
    // page that quietly kept the old rule.
    await expect(server.transformRequest("/src/main.ts")).rejects.toThrow(/unit-not-allowed/);
  });

  test("and a config that is saved with a fault in it does not take the server down", async () => {
    const { saveConfig, firstLoad } = await serve(
      withDisplay("flex"),
      `export default { units: { length: ["px"] } };\n`,
    );
    await firstLoad();

    // Half-typed, which is what a config looks like for most of the time it is being edited.
    await expect(saveConfig(`export default { units: {{{ };\n`)).resolves.toBeUndefined();
  });

  /**
   * TWO files, which every test above is not — each of them saves one file and asks about it.
   *
   * A shared atom is where review passes 10 and 11 both found a fault: two files naming
   * `display: flex` mean ONE rule, and what happens to it when one of them stops naming it is not a
   * question a single-file test can ask. It is right, and these are here so it stays right.
   */
  test("a file keeps a rule another file has stopped naming", async () => {
    const { server, save, second } = await serve(
      `const a = @@( display: flex; color: red; );\nexport default a;\n`,
      undefined,
      `const b = @@( display: flex; color: blue; );\nexport default b;\n`,
    );

    /**
     * The JS FIRST, then its stylesheet — and that order is not a convenience.
     *
     * The transform appends `import "<absolute path>.ramonda-css.css"`, so a client learns the
     * stylesheet's URL only by reading the JavaScript. Asking for the URL before the JS has ever been
     * transformed hits `load` with an id Vite has not resolved to a path, and the sheet has nothing
     * under that key — which measured as an empty stylesheet and looked exactly like a bug. It is a
     * request a browser cannot make.
     */
    const ask = async (name: string) => {
      await server.transformRequest(`/src/${name}`);
      return defined((await server.transformRequest(`/src/${name}.ramonda-css.css`))?.code ?? "");
    };

    expect(await ask("main.ts")).toEqual(["r-disp-flex", "r-c-red"]);
    expect(await ask("second.ts")).toEqual(["r-disp-flex", "r-c-blue"]);

    // The first file stops using the shared atom. The second still needs it.
    await save(`const a = @@( display: grid; color: red; );\nexport default a;\n`);
    expect(await ask("main.ts")).toEqual(["r-disp-grid", "r-c-red"]);
    expect(await ask("second.ts")).toEqual(["r-disp-flex", "r-c-blue"]);

    // And it survives the first file losing its block altogether.
    await save(`export default 1;\n`);
    expect(await ask("main.ts")).toEqual([]);
    expect(await ask("second.ts")).toEqual(["r-disp-flex", "r-c-blue"]);
    void second;
  });

  /**
   * Vite asks for a stylesheet by itself, in the background, so the request can land while a save is
   * being handled: after the text on disk changed and before the hook compiled it. Vite 8 KEEPS that
   * answer, being newer than the update, and the page wore the previous save's rules until the next one.
   *
   * Two saves a round: the first drops the stylesheet from Vite's cache, so the second finds it asked for.
   */
  test("a stylesheet asked for while a save is handled has the new rules", async () => {
    const source = (px: number) =>
      `const a = @@( padding-top: ${px}px; );\nexport default a;\nif (import.meta.hot) import.meta.hot.accept();\n`;
    const { server, save, fetchBoth, firstLoad } = await serve(source(0));
    await firstLoad();
    for (let px = 2; px <= 10; px += 2) {
      await save(source(px - 1));
      const saved = save(source(px));
      const early = server.transformRequest("/src/main.ts.ramonda-css.css");
      await saved;
      await early;
      expect((await fetchBoth()).css).toEqual([`r-pt-${px}px`]);
    }
  });

  /**
   * A request that began before a save and ends after it has the old text. Vite drops such an answer when the
   * module was invalidated meanwhile, but a save counts only as an update: it kept the old one until the next.
   */
  test.each(["/src/main.ts.ramonda-css.css", "/src/main.ts"])(
    "a request for %s still under way when the file is saved is not kept",
    async (url) => {
      const { save, hold, firstLoad, fetchBoth } = await serve(withDisplay("flex"));
      await firstLoad();
      await save(withDisplay("grid"));
      const finish = await hold(url);
      await save(withDisplay("block"));
      await finish();
      expect(await fetchBoth()).toEqual({ css: ["r-disp-block"], js: ["r-disp-block"] });
    },
  );

  test("a file read before a save and compiled after it does not put its old rules back", async () => {
    const { save, hold, firstLoad, server } = await serve(withDisplay("flex"));
    await firstLoad();
    await save(withDisplay("grid"));
    const finish = await hold("/src/main.ts", "load");
    await save(withDisplay("block"));
    await finish();
    const css = await server.transformRequest("/src/main.ts.ramonda-css.css");
    expect(defined(css?.code ?? "")).toEqual(["r-disp-block"]);
  });

  test("a file read while it had no block does not empty the stylesheet its save filled", async () => {
    const { hold, save, server } = await serve("export default 1;\nif (import.meta.hot) import.meta.hot.accept();\n");
    await server.transformRequest("/src/main.ts");
    const graph = server.environments.client.moduleGraph;
    const main = await graph.getModuleByUrl("/src/main.ts");
    if (main !== undefined) graph.invalidateModule(main);
    const finish = await hold("/src/main.ts", "load");
    await save(withDisplay("grid"));
    // The new JavaScript is what tells a browser the stylesheet exists.
    await server.transformRequest("/src/main.ts");
    await finish();
    // Asked for again: Vite already holds the answer it gave before the old request ended.
    const sheet = await graph.getModuleByUrl("/src/main.ts.ramonda-css.css");
    if (sheet !== undefined) graph.invalidateModule(sheet);
    const css = await server.transformRequest("/src/main.ts.ramonda-css.css");
    expect(defined(css?.code ?? "")).toEqual(["r-disp-grid"]);
  });

  test("a text only a request saw, written between two saves, does not put its rules back", async () => {
    const { hold, save, firstLoad, fetchBoth, server } = await serve(withDisplay("flex"));
    await firstLoad();
    const graph = server.environments.client.moduleGraph;
    const main = await graph.getModuleByUrl("/src/main.ts");
    writeFileSync(join(server.config.root, "src", "main.ts"), withDisplay("grid"));
    if (main !== undefined) graph.invalidateModule(main);
    const finish = await hold("/src/main.ts", "load");
    await save(withDisplay("block"));
    await finish();
    expect((await fetchBoth()).css).toEqual(["r-disp-block"]);
  });

  /** The rules follow what the transform was handed, whatever the disk says. */
  test("a file an earlier plugin rewrites keeps the rewritten rules through its saves", async () => {
    const brand = {
      name: "brand",
      enforce: "pre",
      transform: {
        order: "pre",
        handler: (code: string) => (code.includes("BRAND") ? code.replace("BRAND", "grid") : null),
      },
    };
    const { save, firstLoad, fetchBoth } = await serve(withDisplay("BRAND"), undefined, undefined, [brand]);
    expect(await firstLoad()).toEqual({ css: ["r-disp-grid"], js: ["r-disp-grid"] });
    // `grid` and then `BRAND`: what the plugin writes is then a text the disk held one save ago.
    for (const display of ["BRAND", "flex", "BRAND", "BRAND", "grid", "BRAND", "grid"]) {
      await save(withDisplay(display));
      const wants = display === "BRAND" ? "r-disp-grid" : `r-disp-${display}`;
      expect(await fetchBoth()).toEqual({ css: [wants], js: [wants] });
      expect(await firstLoad()).toEqual({ css: [wants], js: [wants] });
    }
  });

  test("a file rewritten for the browser only keeps those rules, though the server read it as written", async () => {
    const brand = {
      name: "brand-in-the-browser",
      enforce: "pre",
      transform: {
        order: "pre",
        handler: (code: string, _id: string, options?: { ssr?: boolean }) =>
          options?.ssr ? null : code.replace("display: flex", "display: grid"),
      },
    };
    const { save, firstLoad, server } = await serve(withDisplay("flex"), undefined, undefined, [brand]);
    await server.transformRequest("/src/main.ts", { ssr: true });
    expect(await firstLoad()).toEqual({ css: ["r-disp-grid"], js: ["r-disp-grid"] });
    await save(`${withDisplay("flex")}// saved\n`);
    await server.transformRequest("/src/main.ts", { ssr: true });
    expect(await firstLoad()).toEqual({ css: ["r-disp-grid"], js: ["r-disp-grid"] });
  });

  /**
   * The browser is about to get the old JavaScript, and Vite tells it nothing: it sends no update for a module it
   * has not read yet. A lazy page nobody opened has not been read either, and its save must not reload the page.
   */
  test("a file saved during its first request reloads the page, and one nobody asked for does not", async () => {
    const page = (display: string) => `const p = @@( display: ${display}; );\nexport default p;\n`;
    const { hold, save, sent, server, second } = await serve(
      `import("./second");\n${withDisplay("flex")}`,
      undefined,
      page("flex"),
    );
    const reloads = () => sent.filter((one) => one.type === "full-reload").length;
    await server.transformRequest("/src/main.ts");
    const saveSecond = async (display: string) => {
      writeFileSync(second, page(display));
      server.watcher.emit("change", second);
      await new Promise((resolve) => setTimeout(resolve, 100));
    };
    await saveSecond("grid");
    expect(reloads()).toBe(0);

    const finish = await hold("/src/second.ts");
    await saveSecond("block");
    await finish();
    expect(reloads()).toBe(1);

    await save(withDisplay("inline"));
    expect(reloads()).toBe(1);
  });

  test("a file whose first request failed does not reload the page at every save", async () => {
    const broken = (n: number) => `const p = @@( display: nonsense${n}; );\nexport default p;\n`;
    const { sent, server, second } = await serve(`import("./second");\n${withDisplay("flex")}`, undefined, broken(0));
    await server.transformRequest("/src/main.ts");
    await expect(server.transformRequest("/src/second.ts")).rejects.toThrow();
    for (const n of [1, 2, 3]) {
      writeFileSync(second, broken(n));
      server.watcher.emit("change", second);
      await new Promise((resolve) => setTimeout(resolve, 100));
      // The page asks again, as one that uses the file does.
      await expect(server.transformRequest("/src/second.ts")).rejects.toThrow();
    }
    expect(sent.filter((one) => one.type === "full-reload")).toHaveLength(0);
  });

  test("a file refused for a token its package needs does not reload the page when it is saved", async () => {
    const { sent, server } = await serve(
      `import("./league/card");\n${withDisplay("flex")}`,
      `import { kind } from "@ramonda/css/config";\nexport default { tokens: { $space: kind("length", { a: "1px" }) } };\n`,
    );
    const league = join(server.config.root, "src", "league");
    mkdirSync(league);
    writeFileSync(
      join(league, "ramonda.css.ts"),
      `import { kind } from "@ramonda/css/config";\nexport default { needs: { $color: kind("color", ["accent"]) } };\n`,
    );
    const card = join(league, "card.ts");
    writeFileSync(card, withDisplay("flex"));
    await server.transformRequest("/src/main.ts");
    await expect(server.transformRequest("/src/league/card.ts")).rejects.toThrow(/accent/);
    writeFileSync(card, withDisplay("grid"));
    server.watcher.emit("change", card);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sent.filter((one) => one.type === "full-reload")).toHaveLength(0);
  });

  test("a file another tool refuses reloads the page once at most", async () => {
    const broken = (n: number) => `const = ${n};\n`;
    const { sent, server, second } = await serve(`import("./second");\n${withDisplay("flex")}`, undefined, broken(0));
    await server.transformRequest("/src/main.ts");
    await expect(server.transformRequest("/src/second.ts")).rejects.toThrow();
    for (const n of [1, 2, 3]) {
      writeFileSync(second, broken(n));
      server.watcher.emit("change", second);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await expect(server.transformRequest("/src/second.ts")).rejects.toThrow();
    }
    expect(sent.filter((one) => one.type === "full-reload").length).toBeLessThanOrEqual(1);
  });

  test("a first request under way when its file loses its last block reloads the page too", async () => {
    const page = `const p = @@( display: flex; );\nexport default p;\n`;
    const { hold, sent, server, second } = await serve(`import("./second");\n${withDisplay("flex")}`, undefined, page);
    await server.transformRequest("/src/main.ts");
    // Held in `load`, before anything here has seen the block.
    const finish = await hold("/src/second.ts", "load");
    writeFileSync(second, "export default 1;\n");
    server.watcher.emit("change", second);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await finish();
    expect(sent.filter((one) => one.type === "full-reload")).toHaveLength(1);
  });

  test("a save told of after the first request read it does not reload the page", async () => {
    const page = `const p = @@( display: flex; );\nexport default p;\n`;
    const { hold, sent, server, second } = await serve(`import("./second");\n${withDisplay("flex")}`, undefined, page);
    await server.transformRequest("/src/main.ts");
    const finish = await hold("/src/second.ts");
    server.watcher.emit("change", second);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await finish();
    expect(sent.filter((one) => one.type === "full-reload")).toHaveLength(0);
  });

  test("a file only the server read gives the browser its rules, and not its text", async () => {
    const { server, second } = await serve(
      withDisplay("flex"),
      undefined,
      `const secret = "NOT-FOR-THE-BROWSER";\nconst p = @@( display: flex; );\nexport default [p, secret];\n`,
    );
    await server.transformRequest("/src/second.ts", { ssr: true });
    const answer = await server.transformRequest(`${second}.ramonda-css.css`);
    expect(defined(answer?.code ?? "")).toEqual(["r-disp-flex"]);
    const encoded = [...(answer?.code ?? "").matchAll(/base64,([\w+/=]+)/g)].map((one) => atob(one[1] ?? ""));
    expect(JSON.stringify([answer, encoded])).not.toContain("NOT-FOR-THE-BROWSER");
  });

  /** The text of the file goes into the stylesheet's source map, so the address must not name just any file. */
  test("a stylesheet's address does not hand out a file the server never compiled", async () => {
    const { server, firstLoad } = await serve(withDisplay("flex"));
    await firstLoad();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "ramonda-css-outside-")));
    roots.push(outside);
    for (const secret of [join(outside, "secret.txt"), join(outside, "secret.ts"), join(server.config.root, ".env")]) {
      writeFileSync(secret, "NOT-FOR-THE-BROWSER");
      const answer = await server.transformRequest(`${secret}.ramonda-css.css`).catch(() => null);
      const encoded = [...(answer?.code ?? "").matchAll(/base64,([\w+/=]+)/g)].map((one) => atob(one[1] ?? ""));
      expect(JSON.stringify([answer, encoded])).not.toContain("NOT-FOR-THE-BROWSER");
    }
  });

  test("a save that puts an earlier text back serves that text's rules", async () => {
    const { save, firstLoad, fetchBoth } = await serve(withDisplay("flex"));
    await firstLoad();
    for (const display of ["grid", "flex", "grid", "flex"]) {
      await save(withDisplay(display));
      expect(await fetchBoth()).toEqual({ css: [`r-disp-${display}`], js: [`r-disp-${display}`] });
    }
  });

  /** An editor may empty a file before it writes it, and a request landing between the two reads nothing. */
  test("a stylesheet asked for while its file is empty keeps its rules", async () => {
    const { server, firstLoad } = await serve(`const a = @@( color: red; );\nexport default a;\n`);
    await firstLoad();
    writeFileSync(join(server.config.root, "src", "main.ts"), "");
    const graph = server.environments.client.moduleGraph;
    const sheet = await graph.getModuleByUrl("/src/main.ts.ramonda-css.css");
    if (sheet !== undefined) graph.invalidateModule(sheet);
    const css = await server.transformRequest("/src/main.ts.ramonda-css.css");
    expect(defined(css?.code ?? "")).toEqual(["r-c-red"]);
  });

  /**
   * A long editing session, which is the shape a stale rule hides in.
   *
   * Every save makes a new atom and abandons the last one, and a page still carrying `padding: 0px`
   * from forty saves ago is the kind of wrong nobody suspects the tool for.
   *
   * **What this asserts is what a file SERVES**, which is `byFile` being replaced on each save rather
   * than added to — measured by breaking that line, which fails this and the test above. It does NOT
   * assert that the sheet's own `rules` map is bounded: breaking the withdraw loop leaves dead entries
   * there and every file still serves the right CSS. That is a memory question and it needs the sheet
   * asked directly, which `sheet.test.ts` is the place for.
   */
  test("fifty saves leave a file serving its own two rules and no more", async () => {
    const { server, save, fetchBoth, firstLoad } = await serve(
      `const a = @@( padding: 0px; color: red; );\nexport default a;\nif (import.meta.hot) import.meta.hot.accept();\n`,
    );
    await firstLoad();

    for (let n = 1; n <= 50; n++) {
      await save(
        `const a = @@( padding: ${n}px; color: red; );\nexport default a;\nif (import.meta.hot) import.meta.hot.accept();\n`,
      );
      await server.transformRequest("/src/main.ts");
    }

    const { css } = await fetchBoth();
    // `padding` reaches the sheet as its four longhands, and the point stands: only the LAST save's
    // rules are served, however many rules one declaration makes.
    expect(css).toEqual(["r-pt-50px", "r-pr-50px", "r-pb-50px", "r-pl-50px", "r-c-red"]);
  });

  test("a file that gains its first block is picked up", async () => {
    const { save, firstLoad, server } = await serve(`export default 1;\n`);

    /**
     * The JavaScript ONLY, because a file with no block has no stylesheet to ask for.
     *
     * `firstLoad` asks for both, and asking for a stylesheet nothing imports is a request a browser
     * cannot make — the URL is only ever learnt from the `import` the transform appends. Measured, it
     * creates the module empty and Vite caches that, so the save afterwards looked like it had been
     * missed. The fault was in the asking.
     */
    expect(named((await server.transformRequest("/src/main.ts"))?.code ?? "")).toEqual([]);

    await save(`const a = @@( color: green; );\nexport default a;\nif (import.meta.hot) import.meta.hot.accept();\n`);
    // `firstLoad`'s order, because that is what a client does here: it has never seen this file's
    // stylesheet and can only learn the URL from the JavaScript it is about to fetch.
    const both = await firstLoad();
    expect(both.js).toEqual(["r-c-green"]);
    expect(both.css).toEqual(["r-c-green"]);
  });

  test("a change to a file that is not source is left alone", async () => {
    const { server } = await serve(withDisplay("flex"));
    const hot = ramondaCss().handleHotUpdate;
    await expect(
      hot.call(undefined, { file: join(server.config.root, "src", "styles.css"), read: () => "" }),
    ).resolves.toBeUndefined();
  });

  /**
   * The dependency SCAN, through the server that runs it rather than through the shape of the option.
   *
   * The scan is how this broke the first time — reported from a real `pnpm dev`, every bare import
   * left unbundled because the walk could not parse a block — and it is the pass Vite 8 rewrote:
   * Rolldown walks the entries now, and an esbuild plugin handed to it is only translated. A unit test
   * can say the plugin is handed over in the right shape; only a server can say the walk got past the
   * block to the import behind it.
   */
  test("the dependency scan reads past a block to the bare import behind it", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ramonda-css-scan-")));
    roots.push(root);
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
    mkdirSync(join(root, "src"), { recursive: true });
    const runtime = join(root, "runtime.js");
    writeFileSync(runtime, "export const block = (...a) => a;\nexport const merge = (...a) => a;\n");
    // `mdn-data`: a bare name the repository's own `node_modules` resolves, AFTER the block.
    writeFileSync(
      join(root, "src", "main.ts"),
      `const a = @@( display: flex; );\nimport data from "mdn-data";\nconsole.log(a, data);\n`,
    );

    const server = await createServer({
      root,
      logLevel: "silent",
      optimizeDeps: { entries: ["src/main.ts"], force: true },
      server: { middlewareMode: true, ws: false, watch: null },
      plugins: [ramondaCss({ runtime }) as never],
    });
    servers.push(server);

    const optimizer = (
      server.environments as unknown as Record<
        string,
        { depsOptimizer?: { scanProcessing?: Promise<void>; metadata: { discovered: Record<string, unknown> } } }
      >
    ).client?.depsOptimizer;
    await optimizer?.scanProcessing;
    expect(Object.keys(optimizer?.metadata.discovered ?? {})).toContain("mdn-data");
  });
});
