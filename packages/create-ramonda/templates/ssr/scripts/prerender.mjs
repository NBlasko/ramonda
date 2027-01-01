// The SSG build step: routePlan → renderStatic per static route → write HTML files, and FAIL
// LOUDLY if a route marked prerender read per-request data (it cannot be baked safely). Run
// after the server bundle is built; `npm run build` wires this up.

import { mkdir, rename, rm, writeFile, readFile } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fillDocument, installDom } from "@ramonda/server";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const OUT = resolve(root, "dist/static");
const origin = "http://localhost:5173";

/**
 * A page, written beside its place and renamed in. `writeFile` creates or truncates the file before it
 * writes, so a server reading it meanwhile served an empty or cut-off page as `static`; a rename swaps
 * the whole file at once.
 */
async function writePage(file, html) {
  const partial = `${file}.partial`;
  await writeFile(partial, html);
  await rename(partial, file);
}

// The DOM must exist before the app module is imported (class fields/decorators run at import).
installDom(`${origin}/`);
const { staticPaths, prerender, notFoundPath } = await import("../dist/server/entry-server.js");
// The shell `scripts/build.mjs` wrote, with the built script and stylesheet already in it.
const template = await readFile(resolve(root, "dist/client/index.html"), "utf-8");

// Every page in the ISR cache was baked by the bundle this build just replaced, so serving one
// afterwards hands the browser old markup for a new client bundle — a hydration mismatch, and old
// content until that route's revalidate window happens to pass. A build is the deploy boundary, so
// clearing it here is the one place it cannot be forgotten.
await rm(resolve(root, "dist/isr"), { recursive: true, force: true });

// Emptied for the same reason, and this script is its only writer: a page baked by an earlier build —
// a route since deleted or renamed — stayed here, and `build:static` copies the whole folder into the
// site, so it stayed online. A file you add to every build (a `sitemap.xml`) is written after the loop.
await rm(OUT, { recursive: true, force: true });

const paths = staticPaths();
console.log(`Prerendering ${paths.length} static route(s): ${paths.join(", ") || "(none)"}\n`);

let blocked = 0;
let failures = 0;
for (const path of paths) {
  installDom(`${origin}${path}`); // point the DOM at this path so the router matches it
  const { html, title, head, lang, dir, data, portals, blockedBy, failed } = await prerender(path);

  if (blockedBy !== undefined) {
    console.error(`  ✗ ${path} — reads the request (${blockedBy}); cannot be prerendered.`);
    blocked++;
    continue;
  }
  // Written, it would stay on the site until the next build.
  if (failed !== undefined) {
    console.error(`  ✗ ${path} — its data did not arrive:`, failed);
    failures++;
    continue;
  }

  const file = path === "/" ? join(OUT, "index.html") : join(OUT, path, "index.html");
  await mkdir(dirname(file), { recursive: true });
  await writePage(file, fillDocument({ template, html, title, head, lang, dir, data, portals }));
  console.log(`  ✓ ${path}`);
}

// The page a static host serves for a path it has no file for: the app's own `"*"` route, rendered at
// a path no other route matches — `notFoundPath` asks the route table — and only if it does not read
// the request, like every other page baked here. A host that knows `404.html` serves it with the 404.
const missingAt = notFoundPath();
if (missingAt === undefined) {
  console.log('  – 404.html not baked: every path tried is another route\'s, so "*" has no URL to render at.');
} else {
  installDom(`${origin}${missingAt}`);
  const missing = await prerender(missingAt);
  if (missing.blockedBy !== undefined) {
    console.error(`  ✗ 404.html — the "*" route reads the request (${missing.blockedBy}); cannot be prerendered.`);
    blocked++;
  } else if (missing.failed !== undefined) {
    console.error("  ✗ 404.html — its data did not arrive:", missing.failed);
    failures++;
  } else {
    await mkdir(OUT, { recursive: true });
    // Filled as every page is, from the same fields: `data` is the `<html data-*>` the route's `Head` sets.
    const { html, title, head, lang, dir, data, portals } = missing;
    await writePage(join(OUT, "404.html"), fillDocument({ template, html, title, head, lang, dir, data, portals }));
    console.log("  ✓ 404.html");
  }
}

if (failures > 0) {
  console.error(`\n${failures} page(s) could not load their data, so they were not written. Is the API up?`);
}
if (blocked > 0) {
  console.error(`\n${blocked} route(s) marked prerender read per-request data. Fix the config or the route.`);
}
if (blocked + failures > 0) process.exit(1);
console.log(`\nPrerendered ${paths.length} route(s) into dist/static.`);
