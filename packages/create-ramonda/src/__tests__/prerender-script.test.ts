import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

/**
 * The scaffolded `scripts/prerender.mjs`, RUN — not read.
 *
 * It is the only writer of `dist/static`, and it never emptied it: a page baked by an earlier build
 * — a route since deleted or renamed, a `sitemap.xml` written then — stayed in the folder, and
 * `build:static` copies the whole folder into the site. Found by the second trial: a stale
 * `sitemap.xml` went out with a test address in it.
 *
 * `@ramonda/server` is not this package's dependency, so the project gets a stand-in for the two
 * functions the script calls. What is measured is what the script does with files, which the
 * stand-in does not touch.
 */
const template = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "templates",
  "ssr",
  "scripts",
  "prerender.mjs",
);

let project: string;
afterEach(() => rmSync(project, { recursive: true, force: true }));

/** The stand-in's `fillDocument` by default: the page's markup, the rest of the document ignored. */
const MARKUP_ONLY = "({ html }) => html";

function arrange(paths: string[], missingAt?: string, fill = MARKUP_ONLY): void {
  project = mkdtempSync(join(tmpdir(), "ramonda-prerender-"));
  mkdirSync(join(project, "scripts"));
  cpSync(template, join(project, "scripts", "prerender.mjs"));
  const server = join(project, "node_modules", "@ramonda", "server");
  mkdirSync(server, { recursive: true });
  writeFileSync(
    join(server, "package.json"),
    JSON.stringify({ name: "@ramonda/server", type: "module", exports: "./index.js" }),
  );
  writeFileSync(
    join(server, "index.js"),
    `export const installDom = () => {};\nexport const fillDocument = ${fill};\n`,
  );
  mkdirSync(join(project, "dist", "client"), { recursive: true });
  writeFileSync(join(project, "dist", "client", "index.html"), "<!doctype html>");
  mkdirSync(join(project, "dist", "server"), { recursive: true });
  writeFileSync(
    join(project, "dist", "server", "entry-server.js"),
    `export const staticPaths = () => ${JSON.stringify(paths)};\n` +
      `export const notFoundPath = () => ${JSON.stringify(missingAt)};\n` +
      "export const prerender = async (path) => ({ html: `<p>${path}</p>`, title: 't', head: '<meta>', lang: 'en', dir: 'ltr', data: { theme: 'dark' }, portals: {} });\n",
  );
}

function prerender(preload?: string): void {
  const flags = preload === undefined ? [] : ["--import", preload];
  const run = spawnSync(process.execPath, [...flags, join(project, "scripts", "prerender.mjs")], {
    cwd: project,
    encoding: "utf8",
  });
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
}

describe("the scaffolded prerender script", () => {
  test("bakes each static route", () => {
    arrange(["/", "/about"]);
    prerender();
    expect(existsSync(join(project, "dist", "static", "index.html"))).toBe(true);
    expect(existsSync(join(project, "dist", "static", "about", "index.html"))).toBe(true);
  });

  /**
   * The not-found page is a page like the others: the document around it is filled from every field the route
   * gives, `data` included — the `<html data-*>` its `Head` sets. Left out, `404.html` lost the theme every other
   * page carries. The stand-in writes the names of the fields it was handed, so a field left out of either call
   * shows as a difference.
   */
  test("fills the 404 page from the same fields as every other page", () => {
    arrange(
      ["/"],
      "/missing",
      "(document) => Object.keys(document).filter((name) => document[name] !== undefined).sort().join()",
    );
    prerender();
    const page = readFileSync(join(project, "dist", "static", "index.html"), "utf8");
    const missing = readFileSync(join(project, "dist", "static", "404.html"), "utf8");
    expect({ page, missing }).toEqual({ page: "data,dir,head,html,lang,portals,template,title", missing: page });
  });

  test("leaves nothing from an earlier build: a route since removed, a file written then", () => {
    arrange(["/"]);
    mkdirSync(join(project, "dist", "static", "old-route"), { recursive: true });
    writeFileSync(join(project, "dist", "static", "old-route", "index.html"), "<p>old</p>");
    writeFileSync(join(project, "dist", "static", "sitemap.xml"), "<urlset>http://test.example</urlset>");

    prerender();

    expect(existsSync(join(project, "dist", "static", "index.html"))).toBe(true);
    expect(existsSync(join(project, "dist", "static", "old-route"))).toBe(false);
    expect(existsSync(join(project, "dist", "static", "sitemap.xml"))).toBe(false);
  });

  /**
   * A page is never written where the server reads it. `writeFile` creates or truncates the file before
   * it writes, so a request landing in between read an empty or cut-off page and served it as `static`
   * with a 200. Written beside it and renamed over, a reader sees no page — the folder was cleared, and
   * the server renders instead — or the whole new one.
   * Measured by recording every `writeFile` the script makes.
   */
  test("writes each page beside its place and renames it in", () => {
    arrange(["/", "/about"], "/missing");
    const log = join(project, "writes.log");
    const spy = join(project, "spy.mjs");
    writeFileSync(
      spy,
      [
        'import { appendFileSync } from "node:fs";',
        'import fs from "node:fs/promises";',
        'import { syncBuiltinESMExports } from "node:module";',
        "const original = fs.writeFile;",
        `fs.writeFile = (file, ...rest) => { appendFileSync(${JSON.stringify(log)}, String(file) + "\\n"); return original(file, ...rest); };`,
        "syncBuiltinESMExports();",
      ].join("\n"),
    );
    prerender(spy);
    const writes = readFileSync(log, "utf8").trim().split("\n");
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(writes.some((file) => file.includes("404.html"))).toBe(true);
    for (const file of writes) expect(/(index|404)\.html$/.test(file), file).toBe(false);
    expect(readFileSync(join(project, "dist", "static", "about", "index.html"), "utf8")).toBe("<p>/about</p>");
    expect(readdirSync(join(project, "dist", "static", "about"))).toEqual(["index.html"]);
  });
});
