import { renderPage, renderDocument } from "@ramonda/core";
import { routePaths } from "@ramonda/router";
import { App } from "./App";
import { pages, routes } from "./routes";
import { textPath } from "../scripts/page-text.mjs";
import { brand } from "@ramonda/theme";

/**
 * Where the site is served from — used to build absolute og:image / canonical URLs.
 *
 * Exported because the sitemap needs the same origin, and a second copy of it in the prerender
 * script would be a fact written twice: a move would take the canonical tags with it and leave the
 * sitemap pointing at the old host, which is the one file nobody opens to check.
 */
export const BASE = "https://ramonda.dev";

const DESCRIPTION = "Ramonda — a UI framework. Explicit. Predictable. Readable.";

/** Escapes a value going into a double-quoted attribute. */
function attr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/**
 * The favicon set, theme colour, and social-card tags. Not modelled by
 * `renderDocument` (which handles charset/viewport/title), so it goes in as
 * `headExtra`. `og:url`/`canonical` are per-page; the rest is site-wide.
 */
export function headExtra(path: string, title: string): string {
  const url = BASE + (path === "/" ? "" : path);
  /**
   * Where the page is as Markdown, and the whole site as text. Found by the second trial: an agent
   * read the home page as HTML, found neither, and reached them only by guessing `/llms.txt`. A path
   * with no page — the 404 — has no Markdown, so it points nowhere rather than at a missing file.
   */
  const text = pages.some((page) => page.path === path)
    ? [
        `<link rel="alternate" type="text/markdown" href="${attr(BASE + textPath(path))}">`,
        `<link rel="alternate" type="text/plain" title="Every page, as text" href="${BASE}/llms.txt">`,
      ]
    : [];
  return [
    ...text,
    // Before the stylesheet is parsed: this is the face the first paragraph is set in, and asking
    // for it a round trip later is what makes a page flash from the fallback to the real thing.
    // Only the roman — the italic and the mono are wanted by some pages and not others, and the
    // browser fetches those itself when a rule actually uses them.
    '<link rel="preload" href="/assets/fonts/plex-sans-var.woff2" as="font" type="font/woff2" crossorigin>',
    '<link rel="icon" type="image/svg+xml" href="/favicon.svg">',
    '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">',
    '<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16.png">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    `<meta name="theme-color" content="${brand.purple}">`,
    // The per-page <Head> already emits <meta name="description"> for all 50
    // pages (from the page's own meta), so none is added here — a second one
    // would be a duplicate. og:/twitter: descriptions below are the site-wide
    // default, which the per-page Head does not set.
    `<link rel="canonical" href="${attr(url)}">`,
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Ramonda">',
    `<meta property="og:url" content="${attr(url)}">`,
    `<meta property="og:title" content="${attr(title)}">`,
    `<meta property="og:description" content="${attr(DESCRIPTION)}">`,
    `<meta property="og:image" content="${BASE}/og.png">`,
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${attr(title)}">`,
    `<meta name="twitter:description" content="${attr(DESCRIPTION)}">`,
    `<meta name="twitter:image" content="${BASE}/og.png">`,
  ].join("");
}

/**
 * Everything the prerender script needs, and nothing about the filesystem.
 *
 * The loop lives here rather than in the script because this is the side that
 * has the app: the script's job is to install a DOM and write files, and keeping
 * those two apart is what makes the pipeline testable without touching a disk.
 */
export function paths(): readonly string[] {
  const { paths, needsData } = routePaths(routes);
  if (needsData.length > 0) {
    // Every docs route is literal. If one ever is not, the build must say so
    // rather than quietly ship a site missing those pages.
    throw new Error(`[docs] These routes need concrete paths and none were supplied: ${needsData.join(", ")}`);
  }
  return paths;
}

/**
 * One page. The DOM the caller installed is already seeded at this path, so nothing navigates here
 * — `path` is wanted as a string, for the canonical and `og:url` tags.
 */
export async function renderOne(path: string): Promise<string> {
  const page = await renderPage(<App />);
  if (page.failed) throw new Error(`${path}: its data did not arrive`, { cause: page.failed });
  return renderDocument(page, {
    lang: "en",
    styles: ["/assets/tokens.css", "/assets/site.css"],
    scripts: ["/assets/client.js"],
    headExtra: headExtra(path, page.title),
    rootId: "app",
  });
}
