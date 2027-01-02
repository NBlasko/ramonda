# @ramonda/server

## 0.5.0

### Minor Changes

- 2d1ddf1: Requests that arrive together each get their own page, and none waits for another's data. A server installs each request's DOM as the request arrives, and a page that waited for its turn or for its data went on with the address of the last request to arrive: on a server with pages that wait for data, a visitor could be sent another visitor's page. Every version before this one that renders on a server is affected.
  
  Each page now has its own `document`, address, head, portals and queue, in place while a piece of its work runs. With an API that answers in 100 ms, the last of thirty visitors waited three seconds, and now waits a tenth of one. Upgrade `@ramonda/core`, `@ramonda/server` and `@ramonda/router` together. Core and server need each other, and an older router sends a visitor to the wrong page when a guard navigates to a relative address after an `await`. Also, with an older `@ramonda/server` a page that renders beside another is stopped with an error. Call `renderPage` right after `installDom`, with no `await` in between.
  
  In a project made earlier, the development server awaits between the two. In `server.mjs`, in `renderDev`, call `installDom` once more on the line before `render()`, and hand `render` the address: ``render({ url: new URL(`http://localhost:${PORT}${url}`) })``. Between `installDom` and `renderPage`, `location` may not be read. In `renderProd`, write the address as ``new URL(`${origin}${url}`)``: `new URL(url, origin)` reads a path such as `//evil.com/x` as another host's.
  
  **Breaking:** after an `await` in a component, the global `document` and `location` on the server are nobody's page: an empty document at the address `/`. The first use of `location`, `history` or `document.title` there is logged, and nothing written to them is kept. The same holds once the page is done: take the title and the head from what `renderPage` returns. Read them before the first `await`, as `requestContext()` is read, and set a title with `Head`. `requestContext().url` follows the same rule in a page that is baked, where it could be read later.
  
  **Breaking:** two renders on one `document`, as in a build that walks a site on a single DOM, take turns, `renderStatic` among them. Once a page there has rendered for 30 seconds, the ones behind it are refused with an error.
  
  A component that throws while it renders again on the server, after its data came, fails its page: `renderPage` rejects with the error. It used to be an uncaught exception, which ends the process.

### Patch Changes

- a180df1: Dependencies moved to their latest minor: `magic-string` 1.5 and `oxc-parser` 0.165 (build, css), the MCP SDK 2.6 (mcp), `linkedom` 0.18.15 (server) and `@clack/prompts` 1.9 (create-ramonda); a new project's dev tools are the current ones, Vite 8.4 among them.
  
  `@ramonda/css` reads mdn-data 2.39: `text-autospace-size`, `text-decoration-skip-spaces` and `view-transition-group` are known properties now, a few initial values are corrected, and `margin-trim` and `scroll-marker-group`, whose grammars grew past a keyword list, are typed as any value — their words are still checked, the engines' own included, so `margin-trim: inline` passes as before.
  
  It also reads what Chromium 161, Firefox 162 and WebKit 27.2 — the engines Playwright 1.66 ships — report. `all` clears the properties they gained, `line-clamp` among them. `animation: auto` is still reported as read differently across engines although the newest three agree: a reader on an older Firefox or Safari still gets another animation, and a value once contested stays contested.

## 0.4.0

### Minor Changes

- 228dbe0: `Head` sets `data-*` on `<html>`: `this.use(Head, (self) => ({ data: { theme: self.theme } }))` is
  `<html data-theme="dark">`, by `lang`'s rules — the deeper `Head` wins per key, `undefined` says
  nothing, and a page that goes away hands back what `<html>` had. `renderPage` and `renderStatic` return
  `data`, `renderDocument` and `fillDocument` write it, so a theme is in the first paint. A key is
  written as it follows `data-`; `colorScheme` is refused, because HTML lowercases it and no
  `[data-color-scheme]` would match. The scaffolded server passes `data` through, and `dom-writes`
  names it as the answer for a value that belongs on `<html>` — the docs no longer show an ignore for it.

## 0.3.0

### Minor Changes

- e771b37: `Head` sets `<html lang>` and `<html dir>`: `this.use(Head, (self: App) => ({ lang: self.locale }))`. The deeper `Head` wins, a page that goes away hands back what `<html>` had unless something else changed it since, and the server writes it too — `renderPage` and `renderStatic` return `lang` and `dir`, `fillDocument` writes them over the shell's `<html>`, and `renderDocument` prefers them to its `lang` option. A bilingual app had no declarative way to say its language, and the imperative write the docs offered was refused by the checker.
  
  A server that fills its shell by hand passes `lang` and `dir` on, as it passes `title`; the scaffolded `server.mjs`, `prerender.mjs` and `entry-server.tsx` do. Left out, the server sends the shell's language and the client corrects it after hydration.

### Patch Changes

- 72719de: What a review of this release's changes found. A field's issue keeps its `message` when the validator's issues are class instances with `message` on the prototype. A field reading `issues` re-renders when an issue changes while its message does not — a `code` moving from `s:minLength` to `s:pattern`, which is what a translation reads. `fillDocument` reads the shell's `<html>` attributes instead of searching their text, so `class="x lang=fr"` is left alone and a valueless `<html lang>` is replaced rather than given a second `lang`. The SSR template empties `dist/client` before each build, so a file deleted from `public/` is not served from the last one, and it lists the files under `dist/client` once at startup, instead of asking the disk whether one exists on every request — each file is still read when it is served — and the build copies `public/` with every link resolved — a linked file or folder lands as what it points at, and a link that loops or points nowhere stops the build naming it — so the server serves only real files and follows no link; a file it listed and that has gone since, as a rebuild in place leaves it, is a 404 rather than a crash, which would have served whatever one pointed at, `.env` included. `fillDocument` writes `lang` and `dir` on the shell before the page goes in, so a shell with no `<html>` leaves a `<html` inside the rendered page alone. The router copies the hash records it takes and hands out, so an updater that edits `prev` and returns it is still a change and a record the app keeps is not the router's, and an owner spelled unencoded in a hand-written link is the same owner.

## 0.2.2

### Patch Changes

- ccc64fe: Every package's npm page carries the same four facts, and `homepage` points at its own docs

  The README is published, so this is a change to what a reader lands on. Measured before it was
  written: of eleven published packages, five carried no licence, three named no install command
  anywhere, one had no badges, and two linked to no documentation at all. `create-ramonda` and
  `@ramonda/devtools` had no README whatsoever — their npm pages were blank.

  Those facts are now generated from the sources that already held them — the package name, its
  `peerDependencies` (required ones appear in the install line; `bguard` is declared optional and
  so does not), and `homepage`, which now points at the package's own documentation section rather
  than at the site root. npm shows `homepage` beside the package, so that is a better npm page on
  its own as well as the one source the README link is written from.

  Nothing below the generated region changed. Each README keeps its own voice, and its own headings.

## 0.2.1

### Patch Changes

- 5632f32: The documentation is at **ramonda.dev**, and everything that names it says so.

  The site was reachable only at its Cloudflare Pages subdomain, `ramonda.pages.dev`, and that address was
  written into 63 places. The custom domain is attached now, so all of them name it: `homepage` in every
  published `package.json`, every README, the URL a diagnostic tells you to open, the scaffolder's closing
  line, both `create-ramonda` templates, and `BASE` in `apps/docs/src/entry-server.tsx`.

  **`BASE` is the one that mattered beyond tidiness.** Every `canonical`, `og:url`, `og:image` and the
  whole of `sitemap.xml` and `robots.txt` are built from it — its own docblock warned that a move would
  take the canonical tags and leave the sitemap behind. Left alone, every page on the new domain would
  have told a search engine that the real page is on `pages.dev`. Verified on a real build rather than
  assumed: `Sitemap: https://ramonda.dev/sitemap.xml`, `<loc>https://ramonda.dev/…`, and the canonical
  and `og:image` tags on the built pages.

  **Two places deliberately keep the old host.** The CHANGELOGs: those are published release notes, the
  links were correct when they were written, `pages.dev` still resolves, and rewriting them would be
  rewriting history. And `.github/workflows/README.md`, where `ramonda.pages.dev` is a FACT about
  Cloudflare — the project's name is its subdomain — so the sentence stays and gains the one that was
  missing: the site is served at the custom domain, and leaving anything on `pages.dev` is how a search
  engine is told the real page is elsewhere.

## 0.2.0

### Minor Changes

- ccb7629: A prerendered page keeps its named portal targets, and a hand-assembled shell can place them.

  `Portal`'s plan was that a portalled subtree should be indistinguishable from a normally mounted
  one — full SSR into any named target, state restored on hydration, `list()` working inside it.
  Every part of that had unit tests and **not one application used it**, in this repository or in the
  docs site. Rendering one through a real build found two holes, both silent:

  **`renderStatic` dropped `portals`.** `renderPage` returns them; the build-time render that bakes a
  static page did not, and did not reset its containers before rendering either. A prerendered page
  therefore lost every named portal block — the file looked correct, and the client built the subtree
  a SECOND time on hydration because there was no container to adopt. Only a real static build could
  show it.

  **A hand-assembled shell had nowhere to put them.** `renderDocument` emits a container per target,
  but an app that writes its own shell — which the SSR template and this repository's playground both
  do — had no supported way to. `fillDocument` now takes `portals` and fills a `<!--portals-->` marker:

  ```js
  res.end(fillDocument({ template, html, title, head, portals }));
  ```

  ```html
  <div id="app"><!--ssr--></div>
  <!--portals-->
  ```

  A shell with blocks to place and no marker **throws**, naming the targets. That is the one missing
  marker not returned quietly: a missing `<!--ssr-->` gives a page with no app in it, which announces
  itself, while a dropped portal gives a page that looks perfect and then duplicates a modal in the
  browser.

  The markup matches `renderDocument` exactly — same attribute, same escaping, same position after
  the app root — because the two disagreeing is itself a way to make hydration rebuild.

  **A scaffolded SSR project ships the head it renders, and has somewhere to put a portal.**

  It rendered with `renderToString`, which hands back the body and nothing else — no title, no meta,
  no portal blocks. A generated project that added a `<Head>` therefore shipped pages with **no title
  and no description**, invisible to exactly the crawlers server rendering exists for. Measured on a
  scaffolded project, not inferred. It now renders with `renderPage`, and the shell carries
  `<!--head-->` and `<!--portals-->`.

  The portals marker is there before anything uses one, on purpose: `fillDocument` refuses a render
  that collected blocks with no marker, so without it the first `<Portal target={portalTarget(…)}>`
  someone writes breaks their build, and the fix is one line in a file they had no reason to open.

  Its ISR entries now cache the **whole document** rather than the body. Filling the shell at send
  time works until the shell changes under a cached page — and with a head collected per page, the
  head is what goes stale first: one page's cached entry served with another's title.

  `fillDocument` also stops taking an EMPTY title literally. `renderPage` returns `""` when no `Head`
  set one, which is a report of absence; writing it emptied the shell's own `<title>`, and a
  scaffolded project shipped `<title></title>`. Found by building one.

  **A finished `renderPage` no longer leaves a page's portal containers standing.** It resets the head
  in its `finally` for a stated reason — keeping a long-lived server from carrying one request's tags
  into the next — and portals were missing it, though they hold whole DOM subtrees rather than a few
  tags. Measured: a container still held the last page's markup after the call returned, while
  `renderStatic` cleared both.

## 0.1.0

### Minor Changes

- 01c1f3a: New package: `@ramonda/server` — the plumbing a server render needs, so an app stops writing it.

  A DOM to render into, and the document the render goes into. Routing stays where it is: the route
  plan, the ISR cache and the render modes are `@ramonda/router/server`, and this package knows
  nothing about routes.

  ```js
  import { fillDocument, installDom, parseCookies } from "@ramonda/server";

  const dom = installDom(`http://localhost:5173${req.url}`);
  try {
    const { html, title, head } = await render({
      cookies: parseCookies(req.headers.cookie),
    });
    res.end(fillDocument({ template, html, title, head }));
  } finally {
    dom.close();
  }
  ```

  **It exists because the copies drifted, and one of them shipped.** Three separate faults, all the
  same shape:

  1. A project's `server.mjs` and its `scripts/prerender.mjs` each had a DOM installer. The server was
     moved from jsdom to linkedom; the prerender step was not. The build bundled successfully and then
     died at prerender with `ERR_MODULE_NOT_FOUND`.
  2. An unescaped `<title>` and a `$`-sequence corruption were found and fixed in ONE copy of the
     shell fill. **The scaffolded template shipped both until now:** `String.prototype.replace` reads
     `$&`, `` $` `` and `$$` in the replacement as patterns, so a page rendering "Save $$ today" put
     the marker back into its own output and still answered 200.

  A scaffolded SSR project now depends on `@ramonda/server` and carries no `installDom.mjs` of its
  own, so the next fix to any of this reaches projects that already exist.

  `linkedom` is a DEPENDENCY, not a peer, so a project that installs this names no DOM library at
  all. It was a peer for one afternoon, and the scaffolder put linkedom in `devDependencies` — which
  made `npm ci --omit=dev` produce a project that built and then died on `ERR_MODULE_NOT_FOUND`, the
  very fault being extracted. A peer is right when the consumer must choose the copy; nothing here is
  shared, and `installWindow` is already the seam for bringing your own.

  **`installWindow(url, window, { navigation })`** is the seam for a DOM you built yourself — a jsdom,
  to measure one implementation against the other, or to prerender a whole site on one document.
  `navigation: "dom"` takes that DOM's own `location`/`history`, so `pushState` between pages moves
  the URL; the default builds both from `url`, which is what a server answering one request wants.

  It is an argument rather than something detected, and that is measured rather than preferred:
  linkedom's window falls through to `globalThis` for anything it does not define, so the window built
  for the SECOND request reports the first request's location as its own — to `hasOwnProperty` as
  well. A "use the DOM's if it has one" rule reads as true from request two onward and serves every
  visitor the first URL's page.
