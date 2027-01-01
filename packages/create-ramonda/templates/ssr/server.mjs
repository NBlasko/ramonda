import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createIsrCache, fileStore } from "@ramonda/router/server";
import { escapeHtml, fillDocument, installDom, mimeFor, parseCookies } from "@ramonda/server";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 5173);
// `--prod` (or NODE_ENV) picks the production path; `--prod` works on every shell,
// including Windows where `NODE_ENV=… node` does not.
const isProd = process.env.NODE_ENV === "production" || process.argv.includes("--prod");

function sendRedirect(res, redirect) {
  res.statusCode = redirect.status;
  res.setHeader("Location", redirect.url);
  res.end();
}

// ── DEV: Vite middleware, hot reload, no build step ─────────────────────────────
// The server module is loaded through `ssrLoadModule`, which re-evaluates it when a
// file changes — so editing a component is picked up on the next request with no
// restart, and the browser gets HMR for the client half. The transform itself comes
// from `@ramonda/build` — see vite.config.ts.
let vite;
// ── PROD: the esbuild bundle. Serves each route by its mode — a baked static file, an
//    ISR page (cached + revalidated), or a fresh per-request render. See src/entry-server.tsx.
let prodRender;
let prodPlan;
let prodPrerender;
let prodTemplate;
let staticSet;
let isr;
const STATIC = resolve(here, "dist/static");
/** What the build wrote for the browser: the bundle under `assets/`, and everything from `public/`. */
const CLIENT = resolve(here, "dist", "client");
/** Every file under `CLIENT` by its URL, read once at startup — see `listClientFiles`. */
let clientFiles = new Map();
const origin = `http://localhost:${PORT}`;

// Made before Vite, which takes it for hot reload. `vite` is set below, before the first request.
const server = createServer((req, res) => {
  if (isProd) return void renderProd(req, res);
  // Let Vite serve its own routes (client modules, HMR, /@vite/*); fall through to SSR.
  vite.middlewares(req, res, () => renderDev(req, res));
});

if (isProd) {
  const bundle = resolve(here, "dist/server/entry-server.js");
  if (!existsSync(bundle)) {
    console.error("Build first: `npm run build` (production serves the built output).");
    process.exit(1);
  }
  // The DOM must exist before the app module is imported: class fields and
  // decorators run at import time and some touch `window`.
  installDom(`http://localhost:${PORT}/`);
  const mod = await import(bundle);
  prodRender = mod.render;
  prodPrerender = mod.prerender;
  prodPlan = mod.plan();
  staticSet = new Set(prodPlan.static);
  clientFiles = listClientFiles();
  isr = createIsrCache({
    plan: prodPlan,
    // Where baked ISR pages live. A directory, so the cache survives a restart and is shared by
    // every instance that mounts it — a plain Map would give each process its own copy and let a
    // visitor bounce between a fresh and a stale one. Instances that share no disk want a store
    // over something they DO share: an `IsrStore` is three methods — `get`, `set` and `delete`.
    // `npm run build` clears this directory, because pages in it were baked by the old bundle.
    store: fileStore({ dir: resolve(here, "dist/isr") }),
    render: bakeShared,
  });
  // The shell `scripts/build.mjs` wrote, with the built script and stylesheet already in it.
  prodTemplate = readFileSync(resolve(here, "dist/client/index.html"), "utf8");
} else {
  const { createServer: createViteServer } = await import("vite");
  vite = await createViteServer({
    root: here,
    appType: "custom",
    // Hot reload over this server's own port, so two apps side by side do not both reach for Vite's
    // default HMR port — the second one's hot reload silently never connected.
    server: { middlewareMode: true, hmr: { server } },
  });
}

async function renderDev(req, res) {
  const url = req.url ?? "/";
  try {
    const address = `http://localhost:${PORT}${url}`;
    // The app's modules may read the DOM as they load.
    installDom(address);
    const rawHtml = await readFile(resolve(here, "index.html"), "utf8");
    const template = await vite.transformIndexHtml(url, rawHtml);
    const { render } = await vite.ssrLoadModule("/src/entry-server.tsx");

    // Again, with nothing awaited in between: another request may have installed its own since, and a
    // render keeps the DOM it is called with.
    installDom(address);
    const { html, title, head, lang, dir, data, portals, redirect, status } = await render({
      url: new URL(address),
      cookies: parseCookies(req.headers.cookie),
    });
    if (redirect) return sendRedirect(res, redirect);

    res.statusCode = status ?? 200;
    res.setHeader("Content-Type", "text/html");
    res.end(fillDocument({ template, html, title, head, lang, dir, data, portals }));
  } catch (error) {
    // Rewrites the stack to your source, not the transformed module.
    vite.ssrFixStacktrace(error);
    // Forget what failed, so the next request loads afresh. Measured on Vite 8: an import written
    // before its file kept failing after the file existed, until a restart.
    vite.moduleGraph.invalidateAll();
    res.statusCode = 500;
    res.end(`<pre>${escapeHtml(error?.stack ?? error)}</pre>`);
    console.error(error);
  }
}

/**
 * Sends a whole document.
 *
 * The FULL document is what goes in the ISR cache, head included — caching the body alone and
 * filling the shell at send time works until the shell changes under a cached page, and the head is
 * what would silently go stale: page A's cached entry served with whatever title the last render
 * happened to leave.
 */
function sendHtml(res, html, mode, status = 200) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html");
  res.setHeader("X-Ramonda-Mode", mode);
  res.end(html);
}

/** Renders an ISR/prerender path with the request context poisoned (shared cache, no per-request data). */
async function bakeShared(path) {
  const dom = installDom(`${origin}${path}`);
  try {
    const { html, title, head, lang, dir, data, portals, blockedBy, failed } = await prodPrerender(path);
    if (blockedBy !== undefined) throw new Error(`Route ${path} is cached but read the request (${blockedBy}).`);
    // `failed` when the page's data did not arrive: the cache then does not keep it.
    return { html: fillDocument({ template: prodTemplate, html, title, head, lang, dir, data, portals }), failed };
  } finally {
    dom.close();
  }
}

/**
 * Every file under `dist/client`, by the URL it is served at — read ONCE, when production starts.
 *
 * A lookup per request instead of a disk check per request: every page asked the disk first, for a
 * file that almost never exists. The build writes `dist/client` and nothing changes it while the
 * server runs. The shell, `index.html`, is left out — it still holds `<!--ssr-->`; pages are rendered.
 */
function listClientFiles() {
  const files = new Map();
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      // Real files and folders only. The build copies `public/` with links resolved, so a link here
      // was put here by hand after the build, and following one could serve anything it points at —
      // `..`, a folder holding `.env`, the whole disk. It is not followed.
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) files.set(`/${relative(CLIENT, file).split(sep).join("/")}`, file);
    }
  };
  walk(CLIENT);
  files.delete("/index.html");
  return files;
}

/**
 * The file a URL names under `dist/client`, or `undefined`. Only one the build wrote: a path that
 * climbs out with `..`, encoded or not, names nothing on the list.
 */
function clientFile(path) {
  let decoded;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return undefined;
  }
  return clientFiles.get(decoded);
}

async function renderProd(req, res) {
  const url = req.url ?? "/";
  const raw = url.split("?")[0];
  // A page's path: a trailing slash is the same route, as the Router has it — a static host redirects
  // `/x` to `/x/`. Files and the `/assets/` guard below take the path as asked, so `/assets/` is still
  // a plain 404 and `/robots.txt/` is not a file. A loop, not a regex: `\/+$` backtracks
  // quadratically on a long run of slashes.
  let end = raw.length;
  while (end > 1 && raw[end - 1] === "/") end--;
  const path = raw.slice(0, end);

  const file = clientFile(raw);
  if (file !== undefined) {
    // Listed at startup, and possibly gone since — a rebuild in place empties `dist/client`. Read
    // outside any `try`, a missing file was an unhandled rejection and the process exited.
    let body;
    try {
      body = readFileSync(file);
    } catch {
      res.statusCode = 404;
      res.end("Not found");
      return;
    }
    res.setHeader("Content-Type", mimeFor(file));
    res.end(body);
    return;
  }
  // A missing bundle file is a 404, not a page: a browser asking for a script must not get HTML.
  if (raw.startsWith("/assets/")) {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }

  try {
    // 1. STATIC — serve the file the build baked; fall through to a live render if it is missing or
    //    cannot be read. One read, not a check and then a read: a rebuild that clears dist/static under
    //    a running server, or a directory where the file goes, must not answer 500.
    if (staticSet.has(path)) {
      const file = path === "/" ? resolve(STATIC, "index.html") : resolve(STATIC, `.${path}`, "index.html");
      const html = await readFile(file, "utf8").catch((error) => {
        // Missing is ordinary; anything else — permissions, a directory — is a deploy fault worth seeing.
        if (error.code !== "ENOENT") console.error(`static ${file} unreadable (${error.code}); rendering instead`);
        return undefined;
      });
      if (html !== undefined) return sendHtml(res, html, "static");
    }

    // 2. ISR — serve the cached copy, refreshing it behind the visitor once it is older than
    //    `revalidate`. `serve` answers undefined for anything that is not an ISR route, so a
    //    dynamic route falls straight through to 3.
    const page = await isr.serve(path);
    if (page) return sendHtml(res, page.html, page.mode);

    // 3. DYNAMIC — render per request (url + cookies for requestContext).
    installDom(`${origin}${url}`);
    const { html, title, head, lang, dir, data, portals, redirect, status } = await prodRender({
      // Joined and not resolved: `new URL("//evil.com/x", origin)` is another host's address.
      url: new URL(`${origin}${url}`),
      cookies: parseCookies(req.headers.cookie),
    });
    if (redirect) return sendRedirect(res, redirect);
    sendHtml(
      res,
      fillDocument({ template: prodTemplate, html, title, head, lang, dir, data, portals }),
      "dynamic",
      status,
    );
  } catch (error) {
    // The stack is for the log. In the answer it would show a visitor the server's own paths.
    console.error(error);
    res.statusCode = 500;
    res.end("Something went wrong.");
  }
}

server.on("error", (error) => {
  if (error.code !== "EADDRINUSE") throw error;
  console.error(
    `Port ${PORT} is in use — another server is running there. Start this one on another port: PORT=${PORT + 1} npm run ${isProd ? "start" : "dev"}`,
  );
  process.exit(1);
});

server.listen(PORT, () => {
  console.log(`Ramonda SSR on http://localhost:${PORT}  (${isProd ? "production" : "dev — hot reload"})`);
});
