/**
 * Scaffolds a project from THIS working tree and builds it, the way a user would.
 *
 * ## Why this exists
 *
 * Nothing else in this repository does it, and that gap has cost more shipped bugs than any
 * other. Every one of these reached a released package, and not one was visible to `pnpm check`:
 *
 * - `ramonda-check` refused the SSR template's own router-kit destructure (since replaced by a registered table), so a scaffolded
 *   routed project could not run `npm run build` at all — exit 1, empty `dist`.
 * - `scripts/prerender.mjs` imported jsdom while the scaffolder installed linkedom. The project
 *   type-checked, bundled both halves, and died on `ERR_MODULE_NOT_FOUND` at the last step.
 * - The template rendered with `renderToString`, which returns the body and nothing else, so every
 *   generated project shipped pages with no title and no description.
 * - `linkedom` sat in `devDependencies` while `server.mjs` needed it to start, so `npm ci
 *   --omit=dev` produced a project that installed, built, and then failed on the first request.
 * - `fillDocument` took an empty title literally and emitted `<title></title>`.
 *
 * The gate could not see any of them: it runs `ramonda-check` over `apps/docs` only, and the
 * scaffolder's own tests read template files as TEXT. A template is not source in this repository
 * — it is data — so the only way to know it works is to run it.
 *
 * ## Why tarballs and not the registry
 *
 * Installing from npm tests what already SHIPPED. This packs the working tree, so it tests what is
 * about to. The two answer different questions and only the second one can fail a pull request.
 *
 * The `@ramonda/*` packages depend on each other through PEER dependencies, so a project holding
 * `@ramonda/core` as a `file:` tarball satisfies `@ramonda/router`'s peer with that same copy —
 * there is no path by which a published version sneaks into this run.
 *
 * Usage: node scripts/check-scaffold.mjs [spa|ssr]
 */
import { execFileSync, spawn as spawnChild } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Every server this starts, stopped when this process ends — however it ends. `fail()` exits at
 * once, so a `finally` never ran on a failing check, and each one left its servers running: eighteen
 * piled up across runs, and one sat on the port a later run picked, failing it for nothing.
 */
const running = new Set();
process.on("exit", () => {
  for (const child of running) child.kill("SIGKILL");
});
// A cancelled CI job or a timeout ends this with a signal, and "exit" does not fire on one by itself.
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
]) {
  process.on(signal, () => process.exit(code));
}
function spawn(...args) {
  const child = spawnChild(...args);
  running.add(child);
  child.on("exit", () => running.delete(child));
  return child;
}

/** A port nothing on this machine is listening on, from the system rather than a guess. */
function freePort() {
  return new Promise((done, failed) => {
    const probe = createNetServer();
    probe.once("error", failed);
    probe.listen(0, () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] === "spa" ? "spa" : "ssr";
/**
 * `css` scaffolds with the `css` add-on — what `npm create ramonda` picks by default: the page in
 * style blocks, the strict config and its tokens — and with `biome`, whose lint and format are run
 * because biome cannot read a block, and with `testing`, whose suite is RUN: its config
 * once held an `esbuild` block that Vite 8 does not lower decorators with, and every project with the
 * add-on failed its first `vitest run` while this gate, which never ran one, stayed green. Without
 * `css` the project starts with no CSS, and this adds `@ramonda/css` the way the setup page tells an
 * existing project to.
 */
const withAddon = process.argv[3] === "css";

/**
 * `SELFTEST=<fault>` plants that fault in the GENERATED project and passes only if this check
 * reports it — the same shape `check-side-effects.mjs` uses, and for the same reason.
 *
 * A check nobody has seen fail is a check nobody knows still works. This one is especially prone
 * to going quiet: it asserts on strings in emitted HTML, and a template rewrite that changed a
 * marker or a selector would leave every assertion vacuously true.
 */
const selftest = process.env.SELFTEST;
const PLANTED = {
  // Deletes the shell's head marker, so the head has nowhere to land and the marker survives.
  head: { where: "index.html", expect: "the head never reached the HTML" },
  // Removes the marker the app itself lands in, so the page ships with no app.
  app: { where: "index.html", expect: "carries no rendered app" },
  // A file that does not type-check. Vite strips types without reading them, so nothing else in the
  // build would stop on it — and `ssr` meets it through `tsc`, `spa` through `ramonda-css`.
  types: { where: "src/planted.ts", expect: "stopped on a type error" },
  // An import of a package that is not installed, in the code the dev server serves first.
  dev: { where: mode === "spa" ? "src/main.tsx" : "src/entry-client.tsx", expect: "the dev server could not resolve" },
  // The devtools import behind a guard no build can fold — true in every browser, so the panel ships.
  devtools: { where: mode === "spa" ? "src/main.tsx" : "src/entry-client.tsx", expect: "ships the devtools panel" },
  // A `.mcp.json` naming a command the project does not have, so an agent's client cannot start it.
  mcp: { where: ".mcp.json", expect: "the MCP server the project names did not answer" },
};
if (selftest !== undefined && PLANTED[selftest] === undefined) {
  console.error(`[scaffold] SELFTEST=${selftest} is not one of: ${Object.keys(PLANTED).join(", ")}`);
  process.exit(2);
}

/** Everything a generated project resolves to this workspace rather than to npm. */
const FIRST_PARTY = ["core", "router", "server", "check", "build", "css", "testing-library", "devtools", "mcp"];

/**
 * `@ramonda/css` is not in either template, and that is right — it is a separate package a project
 * opts into. But the install the documentation teaches had never been RUN: the scaffolder's own
 * tests read templates as text, and this gate packed every first-party package except that one.
 *
 * So both runs do what a reader does after scaffolding — add the dependency, put the plugin in the
 * array that is already there, write a block — and build. `ssr` builds TWICE: once as scaffolded,
 * which is the project with no CSS at all, and once with the block, because its production build is
 * esbuild and its page is assembled by the template's own scripts. A block there once compiled, put
 * its class on the page, wrote `client.css` beside the bundle — and the page linked nothing, so it
 * shipped unstyled and every step exited 0.
 *
 * The plugin goes AFTER `ramonda()` on purpose. It declares `enforce: "pre"`, so the array's order
 * is not supposed to matter, and the place a reader would paste it is the end.
 */
function addCssDependency(app, tarball) {
  const manifest = join(app, "package.json");
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  pkg.dependencies = { ...pkg.dependencies, "@ramonda/css": `file:${tarball}` };
  writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`);
}

function addStyleBlocks(app) {
  // The production build of `ssr` is esbuild, so the reader puts the plugin there as well — with
  // the `filter` the setup page tells them to set.
  if (mode === "ssr") {
    const script = join(app, "scripts", "build.mjs");
    const before = readFileSync(script, "utf8");
    const after = before
      .replace(
        'import { ramonda, ramondaOptions } from "@ramonda/build/esbuild";',
        'import { ramonda, ramondaOptions } from "@ramonda/build/esbuild";\nimport { ramondaCss } from "@ramonda/css/esbuild";',
      )
      .replace("plugins: [ramonda()]", "plugins: [ramonda(), ramondaCss({ filter: /src\\/.*\\.tsx$/ })]");
    if (!after.includes("ramondaCss({")) fail("could not wire `ramondaCss()` into the generated scripts/build.mjs");
    writeFileSync(script, after);
  }

  const config = join(app, "vite.config.ts");
  const before = readFileSync(config, "utf8");
  const after = before
    .replace(
      'import { ramonda } from "@ramonda/build/vite";',
      'import { ramonda } from "@ramonda/build/vite";\nimport { ramondaCss } from "@ramonda/css/vite";',
    )
    .replace("plugins: [ramonda()]", "plugins: [ramonda(), ramondaCss()]");
  if (after === before) fail("could not wire `ramondaCss()` into the generated vite.config.ts");
  writeFileSync(config, after);

  // The first page lives in its module now — `src/modules/home/` — and that is where a block goes.
  const source = ["Home.tsx", "HomePage.tsx"]
    .map((file) => join(app, "src", "modules", "home", file))
    .find((file) => existsSync(file));
  if (source === undefined) fail("the generated project has no page in src/modules/home");
  const app_ = readFileSync(source, "utf8");
  const styled = app_.replace(
    '<main className="card">',
    "<main className={@@( display: flex; gap: 8px; padding: 8px; padding-left: 40px; &:hover { gap: 12px; } )}>",
  );
  if (styled === app_) fail("could not put a style block in the generated first page");
  writeFileSync(source, styled);

  // And the type check, which the setup page says to move the moment a file holds a block: `tsc`
  // cannot read one, and `ramonda-css` is the same check with blocks read.
  const manifest = join(app, "package.json");
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  if (pkg.scripts?.typecheck !== "tsc --noEmit") fail("the generated project has no `typecheck` script to move");
  pkg.scripts.typecheck = "ramonda-css";
  writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`);
}

/**
 * The project's MCP server, asked through the protocol's own client — the one `@ramonda/mcp` tests
 * with, from its devDependencies here, since the generated project has no reason to install a client.
 */
async function mcpAnswers() {
  const config = JSON.parse(readFileSync(join(app, ".mcp.json"), "utf8")).mcpServers?.ramonda;
  if (config === undefined) fail("the generated .mcp.json names no `ramonda` server");
  const from = createRequire(join(repo, "packages", "mcp", "package.json"));
  const { Client } = from("@modelcontextprotocol/client");
  const { StdioClientTransport, getDefaultEnvironment } = from("@modelcontextprotocol/client/stdio");
  const client = new Client({ name: "check-scaffold", version: "1.0.0" });
  const ask = async (path, code) => {
    const result = await client.callTool({ name: "check_code", arguments: { path, code } });
    return JSON.parse(result.content.map((one) => one.text).join(""));
  };
  /**
   * Cleared once the server answers. It was not, and an armed 60-second timer keeps Node alive after
   * everything else is done: measured, both `css` runs took 75 s, ~60 of them waiting on this, while
   * every command they start adds up to ~13 s.
   */
  let timer;
  try {
    await Promise.race([
      client.connect(
        new StdioClientTransport({
          command: config.command,
          args: config.args,
          cwd: app,
          env: getDefaultEnvironment(),
          stderr: "pipe",
        }),
      ),
      new Promise((_, timedOut) => {
        timer = setTimeout(() => timedOut(new Error("no answer in 60 s")), 60_000);
      }),
    ]);
  } catch (error) {
    fail("the MCP server the project names did not answer", String(error));
  } finally {
    clearTimeout(timer);
  }
  try {
    const page = join("src", "App.tsx");
    const clean = await ask(page, readFileSync(join(app, page), "utf8"));
    if (clean.tool !== "ramonda-mcp" || clean.ok !== true) {
      fail("the MCP server reported the project's own page as faulty", JSON.stringify(clean, null, 2));
    }
    const planted = await ask(join("src", "mcp-probe.ts"), 'export const n: number = "seven";\n');
    if (planted.ok !== false || !planted.findings.some((one) => one.code === "TS2322")) {
      fail("the MCP server did not report a type error in a file not yet saved", JSON.stringify(planted, null, 2));
    }
  } finally {
    await client.close();
  }
}

/** The stylesheets a baked page links, read off the disk — failing on a link to nothing. */
function sheetsLinkedBy(html) {
  return stylesheetsOf(html).map((href) => {
    const file = join(app, "dist", "client", href);
    if (!href.startsWith("/assets/") || !existsSync(file))
      fail(`the baked page links ${href}, which the build did not write`);
    return readFileSync(file, "utf8");
  });
}

/**
 * The `css` add-on's page, as the build emitted it: the tokens declared, the blocks' rules reading
 * them, and the markup naming compiled classes rather than `@@(`.
 *
 * Each one is a separate way to ship an unstyled page with a green build — no `tokens.css` import
 * (every `var()` resolves to its initial value), no plugin (no rules), the plugin in only one build.
 */
function pageInBlocks(sheets, markup) {
  const css = sheets.join("\n");
  if (!/--color-page:/.test(css)) {
    fail("no stylesheet declares the tokens — css-system/tokens.css is not imported", css.slice(0, 400));
  }
  // Registered in a form a browser accepts: a minifier that put a `var()` into `initial-value`
  // unregistered every token, silently — see `lightHalf` in @ramonda/css.
  const registration = /@property --color-page\s*\{[^}]*\}/.exec(css)?.[0];
  if (registration === undefined || registration.includes("var(")) {
    fail("the tokens are not registered in a form a browser accepts", registration ?? css.slice(0, 400));
  }
  if (!/background-color:\s*var\(--color-page\)/.test(css)) {
    fail("no stylesheet carries the page's block rules", css.slice(0, 400));
  }
  if (!/\br-[a-zA-Z0-9_.:-]+/.test(markup)) fail("no compiled class reached the page");
  if (markup.includes("@@(")) fail("`@@(` survived into the build — the plugin did not run");
  return "a page in style blocks, with its tokens, and tests, lint and format that pass";
}

/** The `href` of every `<link rel="stylesheet">` in a page. */
function stylesheetsOf(html) {
  return [...html.matchAll(/<link\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => /\brel="stylesheet"/.test(tag))
    .map((tag) => /\bhref="([^"]+)"/.exec(tag)?.[1] ?? "");
}

/** Every file under `dir`, at any depth. */
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", stdio: "pipe", ...options });
}

/**
 * Everything a failed command said, from BOTH streams.
 *
 * `String(error.stdout ?? error.stderr)` was the bug that hid a real CI failure: `??` falls through only
 * on `null` and `undefined`, and a command that writes its error to stderr leaves `stdout` as `""`. So the
 * detail was the empty string, `if (detail)` was false, and the gate printed a headline with no reason
 * under it — `npm ci --omit=dev` failed in CI and the log said nothing about why.
 */
function outputOf(error) {
  const parts = [error?.stdout, error?.stderr].map((part) => String(part ?? "").trim()).filter(Boolean);
  return parts.length > 0 ? parts.join("\n") : String(error);
}

function fail(what, detail) {
  if (selftest !== undefined) {
    const expected = PLANTED[selftest].expect;
    if (what.includes(expected)) {
      console.log(`[scaffold] SELFTEST=${selftest}: reported it — "${what}"`);
      process.exit(0);
    }
    console.error(`[scaffold] SELFTEST=${selftest}: failed for the WRONG reason.`);
    console.error(`  expected a message containing: ${expected}`);
    console.error(`  got: ${what}`);
    process.exit(1);
  }
  console.error(`\n[scaffold] ${what}`);
  // 25 lines was too few for an `npm ci` failure, whose useful line sits above a wall of peer output.
  if (detail) console.error(detail.trim().split("\n").slice(-60).join("\n"));
  process.exit(1);
}

/**
 * Starts the built server and asks it for pages, because "it built" is not "it runs".
 *
 * A dynamic route as well as the baked one: they take different paths through the server — a file
 * read versus a live render — and only the second one needs the DOM, the router and everything a
 * production install might have dropped.
 */
/** What the check puts in `public/robots.txt`, and expects back. */
const ROBOTS = "User-agent: *\nAllow: /\n";

async function serves(port, attempt = 0) {
  port ??= await freePort();
  const server = spawn(process.execPath, ["server.mjs", "--prod"], {
    cwd: app,
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));

  try {
    const get = async (path) => {
      // Waits for the port rather than sleeping: a cold Node start on a loaded CI runner is not
      // fast, and a fixed sleep is either flaky or wasteful.
      for (let tries = 0; tries < 100; tries++) {
        if (server.exitCode !== null) {
          // A port this machine was already using is not a fault in the generated project. Twice,
          // then it is something else and worth reporting.
          if (log.includes("EADDRINUSE") && attempt < 2) return "retry";
          fail(`the generated server exited with ${server.exitCode} before answering`, log);
        }
        try {
          const response = await fetch(`http://localhost:${port}${path}`);
          return {
            status: response.status,
            type: response.headers.get("content-type") ?? "",
            body: await response.text(),
          };
        } catch {
          await new Promise((r) => setTimeout(r, 150));
        }
      }
      fail(`the generated server never answered on ${path}`, log);
    };

    for (const path of ["/", "/hello/world"]) {
      const answer = await get(path);
      if (answer === "retry") return "retry";
      const { status, body } = answer;
      if (status !== 200) fail(`the generated server answered ${status} for ${path}`, log);

      // The head on the LIVE path too, not only in the baked file. They are rendered by different
      // functions — `renderStatic` bakes, `renderPage` serves — and a project once shipped with
      // the second one dropping the head while the first kept it. Checking one proves nothing
      // about the other.
      const title = /<title>([^<]*)<\/title>/.exec(body)?.[1] ?? "";
      if (title.trim() === "") fail(`${path} was served with an empty <title>`, body.slice(0, 400));
      for (const marker of ["<!--ssr-->", "<!--head-->", "<!--portals-->"]) {
        if (body.includes(marker)) fail(`${path} was served still containing ${marker}`);
      }
    }

    // The sheet the page links, from the server that serves the page: a link the server answers
    // with a 404, or with `index.html`, styles nothing exactly as no link does.
    const page = await get("/");
    if (page === "retry") return "retry";
    for (const href of stylesheetsOf(page.body)) {
      const sheet = await get(href);
      if (sheet === "retry") return "retry";
      if (sheet.status !== 200 || !sheet.type.startsWith("text/css")) {
        fail(`${href} was served as ${sheet.status} ${sheet.type}, not as a stylesheet`, log);
      }
    }

    // A file from `public/`, served as itself; nothing outside `dist/client`; and never the raw shell.
    if (mode === "ssr") {
      const robots = await get("/robots.txt");
      if (robots === "retry") return "retry";
      if (robots.status !== 200 || robots.body !== ROBOTS || !robots.type.startsWith("text/plain")) {
        fail(`/robots.txt from public/ was served as ${robots.status} ${robots.type}`, robots.body.slice(0, 200));
      }
      const inFolder = await get("/images/logo.txt");
      if (inFolder === "retry") return "retry";
      if (inFolder.status !== 200 || inFolder.body !== ROBOTS) {
        fail(`/images/logo.txt, in a symlinked folder in public/, was served as ${inFolder.status} ${inFolder.type}`);
      }
      const leftover = await get("/deleted-since.txt");
      if (leftover === "retry") return "retry";
      if (leftover.body.includes("no longer in public"))
        fail("/deleted-since.txt, left by a previous build, was still served");
      const escaped = await get("/escape/package.json");
      if (escaped === "retry") return "retry";
      if (escaped.body.includes('"dependencies"'))
        fail("/escape/package.json served the project through a link in dist/client");
      const linked = await get("/linked.txt");
      if (linked === "retry") return "retry";
      if (linked.status !== 200 || linked.body !== ROBOTS) {
        fail(
          `/linked.txt, a symlink in public/, was served as ${linked.status} ${linked.type}`,
          linked.body.slice(0, 200),
        );
      }
      // A file the server listed at startup, gone while it runs — a rebuild in place empties
      // `dist/client`. The read sat outside every `try`, so it was an unhandled rejection and the
      // process exited. A file that is not there is a 404, and the server goes on answering.
      rmSync(join(app, "dist", "client", "linked.txt"));
      const gone = await get("/linked.txt");
      if (gone === "retry") return "retry";
      if (gone.status !== 404) fail(`/linked.txt, deleted while the server ran, was answered ${gone.status}`, log);
      const after = await get("/");
      if (after === "retry") return "retry";
      if (after.status !== 200) fail("the server stopped answering after a listed file was deleted", log);
      // Two levels up is the project root, where `server.mjs` and `package.json` are. Encoded, because
      // `fetch` takes a plain `..` out of the URL before it is sent.
      for (const escape of [
        "/..%2F..%2Fserver.mjs",
        "/%2e%2e/%2e%2e/package.json",
        "/assets/..%2F..%2F..%2Fserver.mjs",
      ]) {
        const answer = await get(escape);
        if (answer === "retry") return "retry";
        if (answer.body.includes("createServer") || answer.body.includes('"dependencies"')) {
          fail(`${escape} served a file from outside dist/client`, answer.body.slice(0, 200));
        }
      }
      const shell = await get("/index.html");
      if (shell === "retry") return "retry";
      if (shell.body.includes("<!--ssr-->")) fail("/index.html served the raw shell, markers and all");
    }

    // A page that does not exist is a 404 with the app's own Not found page in it. Served as 200 it
    // reads, to a crawler, as a real page at every mistyped URL — found by an end-to-end run.
    const missing = await get("/no-such-page");
    if (missing === "retry") return "retry";
    if (missing.status !== 404) fail(`a page that does not exist was served as ${missing.status}, not 404`, log);
    if (!/<!--c\d+/.test(missing.body))
      fail("the 404 was served without the app's page in it", missing.body.slice(0, 400));

    // And the dynamic route's title is ITS OWN, not the layout's — which is what says the head a
    // per-request render produced actually travelled.
    const greeting = await get("/hello/world");
    if (greeting === "retry") return "retry";
    if (!/<title>[^<]*world[^<]*<\/title>/.test(greeting.body)) {
      fail("the dynamic route was served without its own title", greeting.body.slice(0, 400));
    }
  } finally {
    server.kill("SIGTERM");
  }
  return "served";
}

/**
 * Starts the project's dev server, asks for the page and every script it loads — which is what
 * makes Vite transform the app and pre-bundle its dependencies — and reads the server's log for an
 * import it could not resolve.
 */
async function devIsQuiet() {
  const port = await freePort();
  const args =
    mode === "spa"
      ? [join(app, "node_modules", "vite", "bin", "vite.js"), "--port", String(port), "--strictPort"]
      : ["server.mjs"];
  const server = spawn(process.execPath, args, {
    cwd: app,
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));
  try {
    let page;
    for (let tries = 0; tries < 200 && page === undefined; tries++) {
      if (server.exitCode !== null) fail(`the dev server exited with ${server.exitCode} before answering`, log);
      try {
        page = await (await fetch(`http://localhost:${port}/`)).text();
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    if (page === undefined) fail("the dev server never answered", log);
    for (const [, src] of page.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) await fetch(`http://localhost:${port}${src}`);
    // Pre-bundling and its transforms finish after the response; give them a moment to log.
    await new Promise((r) => setTimeout(r, 3000));
    const unresolved = log.split("\n").find((line) => /Failed to resolve import/.test(line));
    if (unresolved !== undefined) fail(`the dev server could not resolve an import: ${unresolved.trim()}`, log);
    if (mode === "ssr") await besideAnother(port);
  } finally {
    server.kill("SIGTERM");
  }
}

/**
 * A second SSR dev server while one runs — two projects, or one that did not exit. On another port it
 * must start with hot reload of its own: both used to reach for Vite's one default HMR port, and the
 * second's reload silently never connected. On the SAME port it must say so and exit 1, not die with
 * an unhandled `EADDRINUSE` and a stack.
 */
async function besideAnother(taken) {
  const start = (port) => {
    const child = spawn(process.execPath, ["server.mjs"], {
      cwd: app,
      env: { ...process.env, PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = { child, log: "" };
    child.stdout.on("data", (d) => (out.log += d));
    child.stderr.on("data", (d) => (out.log += d));
    return out;
  };

  const other = await freePort();
  const second = start(other);
  try {
    for (let tries = 0; tries < 200 && !/Ramonda SSR on/.test(second.log); tries++) {
      if (second.child.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!/Ramonda SSR on/.test(second.log)) fail("a second dev server, on another port, did not start", second.log);
    await (await fetch(`http://localhost:${other}/`)).text();
    await new Promise((r) => setTimeout(r, 1500));
    if (/already in use|EADDRINUSE/.test(second.log)) {
      fail("a second dev server, on another port, clashed with the first", second.log);
    }
    // Hot reload that ANSWERS, on the second server's own port — a log with no clash line is not that:
    // with the socket switched off, or the browser sent to another port, it was just as quiet. So the
    // client the page loads must not name another port, and a socket there must say it is connected.
    const client = await (await fetch(`http://localhost:${other}/@vite/client`)).text();
    const hmrPort = /const hmrPort = ([^;]+);/.exec(client)?.[1];
    if (hmrPort !== "null" && hmrPort !== String(other)) {
      fail(`a second dev server sends the browser's hot reload to port ${hmrPort}, not its own`, second.log);
    }
    // As a BROWSER connects: with an Origin and the token the client carries. Vite lets a socket with no
    // Origin in without the token, so a probe without one passed while a browser would be refused.
    const token = /const wsToken = "([^"]*)"/.exec(client)?.[1];
    if (token === undefined)
      fail("the dev server's client carries no hot-reload token to connect with", client.slice(0, 400));
    const connected = await new Promise((done) => {
      const socket = new WebSocket(`ws://localhost:${other}/?token=${token}`, {
        protocols: "vite-hmr",
        headers: { origin: `http://localhost:${other}` },
      });
      const timer = setTimeout(() => done(false), 5000);
      socket.onmessage = (message) => {
        clearTimeout(timer);
        socket.close();
        done(String(message.data).includes('"connected"'));
      };
      socket.onerror = () => {
        clearTimeout(timer);
        done(false);
      };
    });
    if (!connected) fail("a second dev server's hot reload did not answer on its own port", second.log);
  } finally {
    second.child.kill("SIGTERM");
  }

  const third = start(taken);
  const code = await new Promise((done) => third.child.on("exit", done));
  if (code !== 1 || !third.log.includes(`Port ${taken} is in use`) || /\n\s+at /.test(third.log)) {
    fail(`a dev server on a port in use did not say so plainly (exit ${code})`, third.log);
  }
}

/** Retries once on a port this machine was already using; anything else is the project's fault. */
async function servesSomewhere() {
  for (let attempt = 0; attempt < 3; attempt++) {
    if ((await serves(undefined, attempt)) === "served") return;
  }
  fail("could not find a free port to serve the generated project on");
}

const work = mkdtempSync(join(tmpdir(), "ramonda-scaffold-check-"));
// On every exit, not in a `finally`: `fail()` exits at once, and each failing run left ~80 MB behind.
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
const packed = join(work, "packed");
const app = join(work, "app");

try {
  /* ── 1. pack the working tree ─────────────────────────────────────────────────────────────── */
  // `npm pack` reads `files`, so this is the exact tarball a publish would push — including the
  // mistake of forgetting to list a file, which is itself a fault this can catch.
  mkdirSync(packed, { recursive: true });
  const tarballs = new Map();
  for (const name of FIRST_PARTY) {
    const dir = join(repo, "packages", name);
    // `--json`, so the filename is REPORTED rather than reconstructed from the package name. The
    // scoped-name mangling npm does is its business, not something to reimplement here and get
    // subtly wrong the day it changes.
    const packedJson = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", packed], { cwd: dir }));
    const file = packedJson[0]?.filename;
    if (!file) fail(`npm pack produced no tarball in ${dir}`);
    tarballs.set(packedJson[0].name, join(packed, file));
  }

  /* ── 2. scaffold, with the scaffolder this tree builds ────────────────────────────────────── */
  const cli = join(repo, "packages", "create-ramonda", "dist", "index.js");
  if (!existsSync(cli)) fail("create-ramonda is not built — run `pnpm --filter create-ramonda build` first");
  const scaffolder = `
    import { scaffold } from ${JSON.stringify(cli)};
    scaffold({ targetDir: ${JSON.stringify(app)}, name: "scaffold-check", mode: ${JSON.stringify(mode)}, addons: ${withAddon ? '["css", "testing", "biome", "devtools", "mcp"]' : "[]"} });
  `;
  run(process.execPath, ["--input-type=module", "-e", scaffolder]);

  if (selftest === "types") {
    writeFileSync(join(app, PLANTED.types.where), 'export const planted: number = "a string";\n');
  } else if (selftest === "dev") {
    const file = join(app, PLANTED.dev.where);
    writeFileSync(
      file,
      `${readFileSync(file, "utf8")}\n// @ts-expect-error — planted: not installed\nvoid import("@ramonda/not-installed").catch(() => {});\n`,
    );
  } else if (selftest === "devtools") {
    const file = join(app, PLANTED.devtools.where);
    const source = readFileSync(file, "utf8");
    const broken = source.replace(
      /if \((?:import\.meta\.env\.DEV|__DEV__)\) \{/,
      `if (typeof window !== "undefined") {`,
    );
    if (broken === source) {
      console.error(`[scaffold] SELFTEST=devtools: no development-only guard in ${PLANTED.devtools.where}`);
      process.exit(2);
    }
    writeFileSync(file, broken);
  } else if (selftest === "mcp") {
    if (!withAddon) {
      console.error("[scaffold] SELFTEST=mcp needs the `css` run, which is the one with the mcp add-on");
      process.exit(2);
    }
    // A local path that is not there, never a package name: `npx` would go to the registry for one.
    // Laid out as the project's formatter wants, so it is the server that fails and not `format:check`.
    const file = join(app, ".mcp.json");
    writeFileSync(file, readFileSync(file, "utf8").replace('["ramonda-mcp"]', '["./node_modules/.bin/not-there"]'));
  } else if (selftest !== undefined) {
    const file = join(app, PLANTED[selftest].where);
    const source = readFileSync(file, "utf8");
    const broken = selftest === "head" ? source.replace("<!--head-->", "") : source.replace("<!--ssr-->", "");
    if (broken === source) {
      console.error(`[scaffold] SELFTEST=${selftest}: could not plant the fault in ${PLANTED[selftest].where}`);
      process.exit(2);
    }
    writeFileSync(file, broken);
  }

  // A file in `public/`, where Vite serves static files from in dev. The SSR production build never
  // copied it and its server answered only `/assets/*`, so the same URL was a 404 after
  // `npm run build && npm start` — found by an agent publishing a JSON file with its site.
  mkdirSync(join(app, "public"), { recursive: true });
  writeFileSync(join(app, "public", "robots.txt"), ROBOTS);
  // And links — to a file and to a folder — which the build copies as what they point at. The server
  // follows no link, so these are served only because the copy resolved them. Reviews found a linked
  // favicon and a linked folder of images each becoming a rendered 404.
  symlinkSync("robots.txt", join(app, "public", "linked.txt"));
  mkdirSync(join(app, "shared-images"), { recursive: true });
  writeFileSync(join(app, "shared-images", "logo.txt"), ROBOTS);
  symlinkSync(join(app, "shared-images"), join(app, "public", "images"));

  // A block in a `.ts` file with no markup, which the docs say works like one in a `.tsx`. Dev, the
  // tests and the type check took it; the SSR production build did not — its plugin filter named only
  // `.tsx`, and esbuild stopped at the `@`. Imported for its side, so it is in the build and nothing
  // has to read it.
  if (withAddon) {
    writeFileSync(join(app, "src", "shared-block.ts"), "export const row = @@(\n  display: flex;\n);\n");
    const entry = join(app, "src", "App.tsx");
    writeFileSync(entry, `import "./shared-block";\n${readFileSync(entry, "utf8")}`);
  }

  // A reader's next step, once they want styles: the documented install, on the project they were
  // just given. `ssr` writes its block only after a first build without one — see `addCssDependency`.
  if (!withAddon) {
    addCssDependency(app, tarballs.get("@ramonda/css"));
    if (mode === "spa") addStyleBlocks(app);
  }

  /* ── 3. point its first-party deps at the tarballs ────────────────────────────────────────── */
  const manifest = join(app, "package.json");
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  let rewritten = 0;
  for (const section of ["dependencies", "devDependencies"]) {
    for (const name of Object.keys(pkg[section] ?? {})) {
      const tarball = tarballs.get(name);
      if (tarball === undefined) continue;
      pkg[section][name] = `file:${tarball}`;
      rewritten++;
    }
  }
  // A guard on the guard: a run that rewrote nothing would be testing the published packages and
  // reporting a pass for code that is not in this tree.
  if (rewritten === 0) fail(`the generated ${mode} project names no @ramonda/* package to test`);
  writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`);

  /* ── 4. install and build, exactly as a reader would ──────────────────────────────────────── */
  try {
    run("npm", ["install", "--no-audit", "--no-fund"], { cwd: app });
  } catch (error) {
    fail("`npm install` failed in the generated project", outputOf(error));
  }

  // The dev server, before the build: `npm run dev` is what a newcomer runs first. A project without
  // devtools printed `Failed to resolve import "@ramonda/devtools"` there on every start — the page
  // worked, and the first thing a reader saw was a red error. Nothing ran a dev server until this.
  const checks = [];
  if (!withAddon) {
    await devIsQuiet();
    checks.push("a dev server that starts with no unresolved import");
  }

  // What a PREVIOUS build left in `dist/client` — a file since deleted from `public/`. The build copied
  // `public/` over whatever was there and cleaned nothing, so the server listed the leftover and kept
  // serving it at its old URL. Found by the final review.
  if (mode === "ssr") {
    mkdirSync(join(app, "dist", "client"), { recursive: true });
    writeFileSync(join(app, "dist", "client", "deleted-since.txt"), "a file no longer in public/\n");
  }

  /**
   * `src/every-page.test.tsx` fails for the two faults nothing else in a new project sees: a query read
   * into the markup of a page baked without one, and a page with a `:param` that throws, which no build
   * renders. Planted here, because a test that passes on a clean project says nothing about either.
   */
  const everyPageTestSees = () => {
    const planted = [
      {
        where: "src/App.tsx",
        edits: [
          [
            "    return (\n      <div className={page}>",
            "    return (\n      <div className={page} data-from={window.location.search}>",
          ],
        ],
        at: "/about?from=mail",
        expect: "RMD007",
      },
      {
        where: "src/modules/greeting/GreetingPage.tsx",
        edits: [["  render() {", '  render() {\n    JSON.parse("{");']],
        at: "/about",
        expect: "SyntaxError",
      },
      {
        // Outside the app's own markup, so only a test that puts the server's block in the page sees it.
        where: "src/App.tsx",
        edits: [
          ["import { Component } from", "import { Component, Portal, portalTarget } from"],
          [
            "  router = this.use(Router);",
            '  router = this.use(Router);\n  banner = this.use(Portal, () => ({ target: portalTarget("banner"), children: <p>{window.location.search}</p> }));',
          ],
        ],
        at: "/about?from=mail",
        expect: "RMD007",
      },
    ];
    const test = join(app, "src/every-page.test.tsx");
    const testSource = readFileSync(test, "utf8");
    for (const { where, edits, at, expect } of planted) {
      const file = join(app, where);
      const source = readFileSync(file, "utf8");
      let faulty = source;
      for (const [from, to] of edits) {
        if (!faulty.includes(from)) fail(`could not plant a fault in ${where} for every-page.test.tsx`);
        faulty = faulty.replace(from, () => to);
      }
      writeFileSync(file, faulty);
      writeFileSync(test, testSource.replace('"/about": "/about"', `"/about": "${at}"`));
      let said;
      try {
        run("npx", ["vitest", "run", "every-page"], { cwd: app });
      } catch (error) {
        said = outputOf(error);
      }
      writeFileSync(file, source);
      if (said === undefined) fail(`every-page.test.tsx passed with a fault planted in ${where}`);
      if (!said.includes(expect)) fail(`every-page.test.tsx failed, and not on the ${expect} planted`, said);
    }
    writeFileSync(test, testSource);
  };
  const buildProject = () => {
    try {
      run("npm", ["run", "build"], { cwd: app });
    } catch (error) {
      const output = outputOf(error);
      // Said apart, so a planted type error is known to have stopped the build for that reason.
      if (/\bTS\d{4}\b/.test(output)) fail("`npm run build` stopped on a type error", output);
      fail("`npm run build` failed in the generated project", output);
    }
  };
  buildProject();

  if (withAddon) {
    // The project's own scripts, as a reader runs them: `test` runs once, and `format:check` is what
    // `check` uses to refuse unformatted code.
    try {
      run("npm", ["test"], { cwd: app });
    } catch (error) {
      fail("the generated project's own tests failed", outputOf(error));
    }
    if (mode === "ssr") everyPageTestSees();
    // And its linter and formatter: biome cannot read a block, so `src` goes through the wrapper.
    // The format is CHECKED, both halves of the project's `format` script, so a template that is
    // not formatted the way it tells a project to format fails here rather than in a first commit.
    for (const [what, command, args] of [
      ["npm run lint", "npm", ["run", "lint"]],
      ["npm run format:check", "npm", ["run", "format:check"]],
    ]) {
      try {
        run(command, args, { cwd: app });
      } catch (error) {
        fail(`the generated project's own \`${what}\` failed`, outputOf(error));
      }
    }
  }

  // The MCP server, started the way an agent's client starts it: the command `.mcp.json` names, in the
  // project's folder. Asked about a file twice — as written, and with a type error planted — because a
  // server that answers "ok" to everything would pass the first question alone.
  if (withAddon) {
    await mcpAnswers();
    checks.push("an MCP server that starts from .mcp.json and checks a file before it is saved");
  }

  /* ── 5. what the build EMITTED, not just that it exited 0 ─────────────────────────────────── */
  // Three of the faults above left the build perfectly green. A page with no title is not an
  // error anywhere — it is a page nobody can find.

  // The devtools panel is development-only: the entry imports it behind a guard the production build
  // folds to false. A guard the build does NOT fold — a name it never defines — leaves the import in,
  // and every page ships the panel with no error anywhere. So the emitted files are read for it.
  if (withAddon) {
    const shipped = filesUnder(join(app, "dist")).filter(
      (file) => /\.(?:m?js|html)$/.test(file) && readFileSync(file, "utf8").includes("ramonda-devtools"),
    );
    if (shipped.length > 0) fail("the production build ships the devtools panel", shipped.join("\n"));
    checks.push("no devtools panel in the production build");
  }
  // The client bundle is what crosses the network, and an unminified one was a fifth bigger
  // compressed (FINDING-37: 86 KB against 69 KB gzipped). Counted as INDENTED lines, not lines: the
  // readable output of the starter app is thousands of them, minified output none — while a string
  // the bundle carries may hold line breaks of its own, as the CSS package's table of shorthands does,
  // so a plain line count called a minified bundle of 106 lines unminified. The source map beside it
  // keeps a production stack trace pointing at the reader's own files.
  if (mode === "ssr") {
    const bundle = join(app, "dist/client/assets/client.js");
    const code = existsSync(bundle) ? readFileSync(bundle, "utf8") : "";
    const indented = code.split("\n").filter((line) => /^ {2,}\S/.test(line)).length;
    if (code === "" || indented > 20) {
      fail(`the client bundle is not minified: ${indented} indented lines in dist/client/assets/client.js`);
    }
    if (!code.includes("//# sourceMappingURL=client.js.map") || !existsSync(`${bundle}.map`)) {
      fail("the client bundle has no source map beside it");
    }
    checks.push("a minified client bundle with its source map");
  }
  if (mode === "ssr") {
    const baked = join(app, "dist/static/index.html");
    if (!existsSync(baked)) fail("the build produced no dist/static/index.html");
    const html = readFileSync(baked, "utf8");

    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "";
    if (title.trim() === "")
      fail("the baked page has an empty <title> — the head never reached the HTML", html.slice(0, 400));
    if (!html.includes('name="description"')) {
      fail('the baked page carries no <meta name="description"> — the head never reached the HTML');
    }
    // The app is IN the file. A shell that lost its `<!--ssr-->` still produces a valid page with
    // a title and a description — and nothing in it. The component markers are the structural
    // proof: the server writes a pair around each component's nodes during the render, so they
    // cannot be there unless the app was. They used to be a `data-ramonda-state` attribute on each
    // component's host element, and a component has no host.
    if (!/<!--c\d+/.test(html)) {
      fail("the baked page carries no rendered app — no component markers in it", html.slice(0, 400));
    }

    // Left behind by a shell whose markers nothing filled.
    for (const marker of ["<!--ssr-->", "<!--head-->", "<!--portals-->"]) {
      if (html.includes(marker)) fail(`the baked page still contains ${marker}, so nothing filled it`);
    }
    checks.push(`title "${title}"`, "a description");

    if (withAddon) {
      checks.push(pageInBlocks(sheetsLinkedBy(html), html));
    } else {
      // With no CSS in the project, a link would point at a file the build never wrote.
      if (stylesheetsOf(html).length > 0) {
        fail("the baked page of a project with no CSS links a stylesheet", stylesheetsOf(html).join("\n"));
      }

      /**
       * **Then the block, built and baked.** Its class on the page proves only that the server bundle
       * compiled it. The page has to LINK a sheet, and the sheet has to hold the rule — the shape that
       * shipped was the first without the second.
       */
      addStyleBlocks(app);
      buildProject();
      const styled = readFileSync(baked, "utf8");
      if (styled.includes("@@(")) fail("`@@(` survived into the baked page — the plugin did not run");
      if (!/class="[^"]*\br-[a-zA-Z0-9_.:-]+/.test(styled)) fail("no compiled class reached the baked page");
      const linked = stylesheetsOf(styled);
      if (linked.length === 0) {
        fail("the baked page links no stylesheet — its classes style nothing", styled.slice(0, 600));
      }
      const sheets = linked.map((href) => {
        const file = join(app, "dist", "client", href);
        if (!href.startsWith("/assets/") || !existsSync(file))
          fail(`the baked page links ${href}, which the build did not write`);
        return readFileSync(file, "utf8");
      });
      if (!sheets.some((text) => /padding-left:\s*40px/.test(text))) {
        fail("the stylesheet the baked page links does not carry the block's rules", sheets.join("\n").slice(0, 400));
      }
      checks.push("a style block that compiled and is linked");
    }
  } else if (withAddon) {
    if (!existsSync(join(app, "dist/index.html"))) fail("the build produced no dist/index.html");
    const assets = join(app, "dist", "assets");
    const emitted = existsSync(assets) ? readdirSync(assets) : [];
    const css = emitted.filter((file) => file.endsWith(".css")).map((file) => readFileSync(join(assets, file), "utf8"));
    const js = emitted.filter((file) => file.endsWith(".js")).map((file) => readFileSync(join(assets, file), "utf8"));
    checks.push(pageInBlocks(css, js.join("\n")));
  } else {
    const index = join(app, "dist/index.html");
    if (!existsSync(index)) fail("the build produced no dist/index.html");
    checks.push("an index");

    /**
     * **And the block really compiled**, which "it built" does not say.
     *
     * A block that produced nothing leaves a perfectly green build and an unstyled page — the exact
     * shape of the fault the plugin's own note records, where one stylesheet for the whole app
     * shipped empty because a bundler does not wait for a transform. So the emitted CSS is read: the
     * declarations have to be in it, the class has to be in the markup or the script, and the `@@(`
     * has to be gone.
     */
    const assets = join(app, "dist", "assets");
    const emitted = existsSync(assets) ? readdirSync(assets) : [];
    const css = emitted.filter((file) => file.endsWith(".css")).map((file) => readFileSync(join(assets, file), "utf8"));
    const js = emitted.filter((file) => file.endsWith(".js")).map((file) => readFileSync(join(assets, file), "utf8"));
    const all = [...css, ...js, readFileSync(index, "utf8")].join("\n");

    if (!css.some((text) => text.includes("padding-left:40px") || text.includes("padding-left: 40px"))) {
      fail("the style block compiled to no CSS — the project built green and unstyled", css.join("\n").slice(0, 400));
    }
    if (!css.some((text) => text.includes(":hover"))) fail("the block's nested rule reached no stylesheet");
    if (!/\br-[a-zA-Z0-9_.-]+/.test(all)) fail("no compiled class name reached the built output");
    if (all.includes("@@(")) fail("`@@(` survived into the build — the plugin did not run");
    checks.push("a style block that compiled");
  }

  /* ── 5b. the site as one folder, for a host that only serves files ────────────────────────── */
  // FINDING-38: every route prerendered and nothing said what to upload — the pages in dist/static,
  // the scripts in dist/client — and with no 404.html, so a host showed its own. And the plan the
  // server and the build read was asked with no paths, so marking a `:param` route static threw
  // the moment either one started.
  if (mode === "ssr") {
    const notFound = join(app, "dist/static/404.html");
    if (!existsSync(notFound) || !readFileSync(notFound, "utf8").includes("Not found")) {
      fail('the build wrote no dist/static/404.html from the "*" route');
    }

    // The starter app has routes that render per request, so there is no static site to make.
    let refused = "";
    try {
      run("npm", ["run", "build:static"], { cwd: app });
    } catch (error) {
      refused = outputOf(error);
    }
    if (!refused.includes("/about") || !refused.includes("/hello/:name")) {
      fail("`build:static` did not refuse, by name, the routes that are not static", refused || "(it succeeded)");
    }

    // Every route static, a `:param` one included — and a `/:page` route that `/404` would match, so
    // the 404 page has to be baked from a path only `"*"` matches. One folder, ready to upload.
    const appFile = join(app, "src", "App.tsx");
    const originalApp = readFileSync(appFile, "utf8");
    const withPage = originalApp.replace(
      '"/about": <AboutPage />,',
      '"/about": <AboutPage />,\n  "/:page": <AboutPage />,',
    );
    if (withPage === originalApp)
      fail("the SSR template's route table changed — update check-scaffold's all-static edit");
    writeFileSync(appFile, withPage);
    // The type check asks for its address, as it does for its mode in `entry-server.tsx`.
    const pagesFile = join(app, "src", "every-page.test.tsx");
    const originalPages = withAddon ? readFileSync(pagesFile, "utf8") : "";
    if (withAddon) {
      writeFileSync(pagesFile, originalPages.replace('"/about": "/about",', '"/about": "/about",\n  "/:page": "/x",'));
    }
    const entry = join(app, "src", "entry-server.tsx");
    const original = readFileSync(entry, "utf8");
    const edits = [
      ['"/about": { revalidate: 60 }', '"/about": { prerender: true }'],
      ['"/hello/:name": {}', '"/hello/:name": { prerender: true },\n  "/:page": { prerender: true }'],
      ["const PRERENDER_PATHS: string[] = [];", 'const PRERENDER_PATHS: string[] = ["/hello/world", "/x"];'],
    ];
    let allStatic = original;
    for (const [from, to] of edits) {
      if (!allStatic.includes(from))
        fail(`the SSR template no longer has \`${from}\` — update check-scaffold's all-static edit`);
      allStatic = allStatic.replace(from, to);
    }
    writeFileSync(entry, allStatic);
    try {
      run("npm", ["run", "build:static"], { cwd: app });
    } catch (error) {
      fail("`build:static` failed on a project whose every route is static", outputOf(error));
    }
    const site = join(app, "dist", "site");
    for (const file of ["index.html", "about/index.html", "hello/world/index.html", "404.html", "assets/client.js"]) {
      if (!existsSync(join(site, file))) fail(`dist/site has no ${file}`);
    }
    if (readFileSync(join(site, "index.html"), "utf8").includes("<!--ssr-->")) {
      fail("dist/site/index.html is the page shell, not the baked home page");
    }
    if (!readFileSync(join(site, "404.html"), "utf8").includes("Not found")) {
      fail('dist/site/404.html is another route\'s page — baked from a path a route other than "*" matches');
    }
    writeFileSync(entry, original);
    writeFileSync(appFile, originalApp);
    if (withAddon) writeFileSync(pagesFile, originalPages);
    run("npm", ["run", "build"], { cwd: app });
    checks.push("a static site in one folder, with its 404.html");
  }

  /* ── 6. a PRODUCTION install, and a page served from it ───────────────────────────────────── */
  if (mode === "ssr") {
    // `--omit=dev` is the whole point of this step: a package the server needs at RUNTIME, filed
    // under devDependencies, installs and builds and then fails on the first request. That
    // shipped, and nothing but starting the thing could have caught it.
    try {
      run("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: app });
    } catch (error) {
      fail("`npm ci --omit=dev` failed — a production install of the generated project", outputOf(error));
    }
    // A link put into what the server serves AFTER the build, pointing at the project itself. The
    // server follows no link, so nothing under it is served — a fourth review found that following
    // links would have served `server.mjs`, `package.json` and `.env` through one like this.
    symlinkSync(app, join(app, "dist", "client", "escape"));
    await servesSomewhere();
    checks.push("a production install that serves");
  }

  if (selftest !== undefined) {
    console.error(`[scaffold] SELFTEST=${selftest}: the fault was planted and this check PASSED anyway.`);
    process.exit(1);
  }

  console.log(
    `[scaffold] ${mode}: ${rewritten} workspace package(s), installed, built, and it has ${checks.join(", ")}`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
