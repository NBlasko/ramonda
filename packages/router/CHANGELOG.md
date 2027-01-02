# @ramonda/router

## 0.16.0

### Minor Changes

- 80b0b2c: **Breaking:** a page whose data did not arrive is no longer kept.
  
  With the API down, an ISR page that said "could not load" was stored over the good copy and served until the next successful rebake, and a build wrote such a page to the site. Now the good copy stays, a visitor with no copy to get is sent the page and it is not stored, and `npm run build` stops and names the page.
  
  - `renderStatic` and `renderPage` return `failed`, an `Error`, beside the page. A `Query` with no data, an `AsyncLoad` and an `ErrorBoundary` that shows its fallback report theirs, and a `@mounted` of your own reports one by rejecting. A component that catches its error and shows it says so with the new `reportServerFailure`.
  - The `render` of `createIsrCache` may return `{ html, failed }`. `IsrMode` has a fourth value, `isr-failed`.
  - A page that failed is tried again after ten seconds, or after `revalidate` if that is shorter, and not on the next visit.
  
  Upgrade `@ramonda/core` together with `@ramonda/query`: this version of `query` does not start with an older `core`.
  
  A new project has this. In one made earlier, change two files.
  
  In `server.mjs`, `bakeShared` takes `failed` from `prerender(path)` and returns `{ html: fillDocument({ … }), failed }` in place of the document.
  
  In `scripts/prerender.mjs`, take `failed` from `prerender(path)` and add this after the check of `blockedBy`. Do the same for the page written as `404.html`:
  
  ```js
  if (failed !== undefined) {
    console.error(`  ✗ ${path} — its data did not arrive:`, failed);
    blocked++;
    continue;
  }
  ```
  
  `blocked` is what makes the script exit with 1, so the build stops. Without it, the site is published with the page missing.
  
  When a page is fine without some of its data, catch the error in the query's `fetch` and return an answer such as `null`. Do the same for a 404: a `fetch` that throws on a removed item keeps the item's old page in the cache.
- 64eb5cb: **Breaking:** `parseUrlString`, `buildUrl` and `matchParams` are no longer exported. Each takes or gives a string nothing checks, a second way beside the typed routes and `params` that answer the same questions, and no app used them. The router keeps them inside.
  
  Two stay: `matchCompiled`, which a server uses to tell which route a request is (the SSR template sets its 404 status with it), and `sanitizeHref`, the guard for an href built from data. If you used `matchParams(path, "/players/:id")` in the app, the route's own `params` already hold the values. A server that asked it which route a request is asks `matchCompiled(path, routes)` of the table it registered, and compares the `key` it returns: `"*"` is the fallback, whether the table has one or not. A plain script with no route table has no replacement; copy the pattern match it needs.

### Patch Changes

- 01a4b43: `matchCompiled` strips a trailing slash before it matches, as the Router does. A server that set its status with it, as the SSR template does, answered `/players/8/` with a 404 while rendering the player.
  
  The ISR cache strips it too, so `/about/` is the cached `/about` and not a live render on every request; and the SSR template's server strips it before it looks a page up among the baked static pages; files and the `/assets/` 404 still take the path as asked.
- 8c96680: An ISR page rebaked while its own eviction was in flight is kept. The rebake used to write first, and
  the delete already on its way then removed the new page and left its key counted with nothing behind
  it, so the next page evicted a live one too. The cache now waits for the delete of that key before
  writing, so a store receives "delete, then set". `IsrStore` is unchanged.
- 2d1ddf1: Requests that arrive together each get their own page, and none waits for another's data. A server installs each request's DOM as the request arrives, and a page that waited for its turn or for its data went on with the address of the last request to arrive: on a server with pages that wait for data, a visitor could be sent another visitor's page. Every version before this one that renders on a server is affected.
  
  Each page now has its own `document`, address, head, portals and queue, in place while a piece of its work runs. With an API that answers in 100 ms, the last of thirty visitors waited three seconds, and now waits a tenth of one. Upgrade `@ramonda/core`, `@ramonda/server` and `@ramonda/router` together. Core and server need each other, and an older router sends a visitor to the wrong page when a guard navigates to a relative address after an `await`. Also, with an older `@ramonda/server` a page that renders beside another is stopped with an error. Call `renderPage` right after `installDom`, with no `await` in between.
  
  In a project made earlier, the development server awaits between the two. In `server.mjs`, in `renderDev`, call `installDom` once more on the line before `render()`, and hand `render` the address: ``render({ url: new URL(`http://localhost:${PORT}${url}`) })``. Between `installDom` and `renderPage`, `location` may not be read. In `renderProd`, write the address as ``new URL(`${origin}${url}`)``: `new URL(url, origin)` reads a path such as `//evil.com/x` as another host's.
  
  **Breaking:** after an `await` in a component, the global `document` and `location` on the server are nobody's page: an empty document at the address `/`. The first use of `location`, `history` or `document.title` there is logged, and nothing written to them is kept. The same holds once the page is done: take the title and the head from what `renderPage` returns. Read them before the first `await`, as `requestContext()` is read, and set a title with `Head`. `requestContext().url` follows the same rule in a page that is baked, where it could be read later.
  
  **Breaking:** two renders on one `document`, as in a build that walks a site on a single DOM, take turns, `renderStatic` among them. Once a page there has rendered for 30 seconds, the ones behind it are refused with an error.
  
  A component that throws while it renders again on the server, after its data came, fails its page: `renderPage` rejects with the error. It used to be an uncaught exception, which ends the process.

## 0.15.0

### Minor Changes

- a6b6dae: A route table can be put together from parts: `createRoutes(playerRoutes, { "/": <Home /> })` takes tables other modules made, literal ones, and `undefined` for a part a condition leaves out — matched in the order given. A spread could not do this, because the table `createRoutes` returns is compiled.
  
  `createRoutes` now refuses, when the table is built, a path two parts both name, a second `"*"`, and a route an earlier pattern matches first (`"/players/new"` after `"/players/:id"`), which could never be reached.
  
  **Breaking:** tables are registered under a name — `declare module "@ramonda/router" { interface Routes { app: typeof routes } }` replaces `interface Register { routes: typeof routes }`. The name lets a module lifted into a package register its own routes beside the app's. Rename the two words in your registration; nothing else changes.

## 0.14.0

### Minor Changes

- c210b57: `<Link>` passes every attribute it does not consume to its anchor — `lang`, `hreflang`, `title`, `rel`, `target`, `aria-*`, `data-*` — where the type used to refuse them. Found by the second trial: a language switch could not say `lang="en"`. An `onclick` on a `Link` runs before it navigates, and `preventDefault()` in it stops the navigation; a link with `target` (other than `_self`) or `download` is left to the browser.
  
  `@ramonda/core` exports `forwarded(this, consumed)`, which `Select` and `Link` are built on: every prop a component does not consume, to spread onto the one element it wraps. `{...this.props}` spreads nothing, because props are read key by key.
  
  The router now needs `@ramonda/core` 0.29 or later, for `forwarded`: update the two together. A project made by `create-ramonda` gets them together already.
- b8dc4a4: The route table is registered once instead of handed to `createRouter`. `createRouter` and `TypedRouterKit` are gone; `Link`, `Navigator` and `route` are imported from `@ramonda/router`, typed against the table an app registers beside it:
  
  ```ts
  export const routes = createRoutes({ "/": <Home />, "/u/:id": <Profile /> });
  
  declare module "@ramonda/router" {
    interface Register {
      routes: typeof routes;
    }
  }
  ```
  
  The kit had to be imported from the module that holds the table, which imports every page, so every page and that module imported each other. A page now imports only the package. Without a registration the first `<Link href>` fails to compile, with the line to write in the message. `Href` is every href the registered table accepts — what a component in a package types an href prop with, so the app's table checks what the app passes. The brand `route()` returns is `BuiltHref`. The SSR templates register their table.

## 0.13.0

### Minor Changes

- c9d06e4: The hash is read the way the query is, and a key can own what is written below it. `nav.hashParams` is `#a=1&b=2` → `{ a: "1", b: "2" }`, `updateHashParams` changes it, and `HashParamsUpdater` is its type — replacing `hashTags`, `updateHashTags`, `HashTag` and `HashTagsUpdater`, whose hash held one pair per `#` segment: `#access_token=…&state=…`, the shape an OAuth redirect hands back, kept the first pair and dropped the rest without a word.
  
  `<HashLevel of="nav">` says that what is written to the hash inside it belongs to the key `nav`: `#nav=video#nav:tab=comments`, each `#` segment after the first naming its owner before a `:`, and `&` between its keys. A change to a key clears what it owns, at every depth, and nothing another key owns, so switching `nav` takes `tab` with it and leaves a sibling `<HashLevel of="panel">` alone. A component does not know its parent; the parent says it where it places the child, and the owners live in the URL, so a reload and Back keep them. `updateHashParams` hands its updater the caller's own keys, and `hashParams` reads the caller's own line: the top and every owner down to its own, the nearer winning a key both use, and no sibling's keys.
  
  A bare `#install` is `{ install: "" }`, the name of a section, and is written back bare. A component re-renders on a hash change only if it reads `hashParams`, as with `searchParams`.
  
  To move: `nav.hashTags.find((t) => t.key === "tab")?.value` is `nav.hashParams.tab`; `updateHashTags([{ key: "tab", value: "film", level: 0 }])` is `updateHashParams({ tab: "film" })`, and a tag at `level: 1` is written from a component inside `<HashLevel of="…">`, under the key it belongs to. `RouterState` has `hashScopes`, one record per owner, in place of `hashTags`. A page the previous version baked or cached still hydrates: its state is read as an empty hash until the URL is read on mount.

### Patch Changes

- 72719de: What a review of this release's changes found. A field's issue keeps its `message` when the validator's issues are class instances with `message` on the prototype. A field reading `issues` re-renders when an issue changes while its message does not — a `code` moving from `s:minLength` to `s:pattern`, which is what a translation reads. `fillDocument` reads the shell's `<html>` attributes instead of searching their text, so `class="x lang=fr"` is left alone and a valueless `<html lang>` is replaced rather than given a second `lang`. The SSR template empties `dist/client` before each build, so a file deleted from `public/` is not served from the last one, and it lists the files under `dist/client` once at startup, instead of asking the disk whether one exists on every request — each file is still read when it is served — and the build copies `public/` with every link resolved — a linked file or folder lands as what it points at, and a link that loops or points nowhere stops the build naming it — so the server serves only real files and follows no link; a file it listed and that has gone since, as a rebuild in place leaves it, is a 404 rather than a crash, which would have served whatever one pointed at, `.env` included. `fillDocument` writes `lang` and `dir` on the shell before the page goes in, so a shell with no `<html>` leaves a `<html` inside the rendered page alone. The router copies the hash records it takes and hands out, so an updater that edits `prev` and returns it is still a change and a record the app keeps is not the router's, and an owner spelled unencoded in a hand-written link is the same owner.
- 1df5c20: A component re-renders only when the part of the URL it reads moves. A `push` to a new path, and back/forward, re-parsed the whole URL into new objects, so a component reading only `searchParams` or the hash re-rendered on every path change.

## 0.12.0

### Minor Changes

- 4c0351c: Three exports removed, none of which had a caller

  A count of the public surface against everything in this repository that could use
  it — both apps, the scaffolder, and both templates — found 99 of 223 names with no
  consumer. Most of that is not a finding: `FormState` is a hook a user mounts and
  `seedRequest` is called by a user's server, so of course the framework does not
  call them itself. Three were different.

  **`matchRoute` is removed from `@ramonda/router`.** Nothing called it — not the
  router, not the apps, not the templates; its only appearances were its own export
  line and its own test. The outlet matches with `matchCompiled`, and `matchRoute`
  took an array of pattern strings, which is not a shape anything here produces. It
  was a convenience for a shape nobody has.

  **`parseUrl` is no longer exported from `@ramonda/router`.** It is
  `parseUrlString(location.href)` with the argument taken away, and taking the
  argument away is exactly what made it browser-only — the one caveat its
  documentation had to carry. The function stays inside the package, where `Router`
  uses it for the initial state and for back and forward; a consumer that wants the
  URL it is on hands `location.href` to `parseUrlString`.

  **`filesOf` is no longer exported from `@ramonda/check`.** The whole
  implementation is `new Set(ids.map((id) => id.split("#")[0])).size`, and the fact
  it encodes — that a declaration id is `file#name` — is stated on the checker's
  page. A caller who wants the count writes the line. It stays internal, for the
  CLI's `--split` output.

  **And the coverage check now looks both ways.** It could already fail on an
  export missing from the API reference; it could not fail on a reference row for
  something that is not exported. Removing these three proved why that matters —
  one stale row survived the edit and was found by hand. A row's first cell is
  read as a claim, and a claim that nothing exports fails the build.

  Pre-1.0, so this is a `minor` that removes API. Nothing in this repository used
  any of the three.

## 0.11.0

### Minor Changes

- c468786: A component owns a range of nodes rather than being one element, and `@Host` is gone with the
  element it named.

  A component's markup is what its `render()` returns, and nothing else. One element, several, or
  none — a component that renders `null` has state, a lifecycle and hooks and no nodes at all. So two
  `<td>` from one component sit inside the `<tr>` where an element would be foster-parented out in
  front of the whole table, and a component that exists only to toggle other components costs the page
  nothing.

  The host element was never for the author. It was the diff's ANCHOR, and it charged for that
  everywhere else: the tag was declared away from the markup, `display: contents` removed the box but
  not the node so `.card > p` could not reach through a component, and a component could not produce
  two siblings. The anchor does not have to be a node — `DiffAndMerge`'s ordering pass never searched
  for one, it builds the target order for a block and walks it backwards — so a component is now a
  third kind of `RecordEntry` beside `ListRegion`, and `isRegion` stays blind to which kind.

  **Removed:** `@Host`, `@onElement`, `ref` on a component, and the `<ramonda-host>` element.
  `RMD010`, `RMD042` and `RMD045` leave with the faults they described, and so does `@ramonda/check`'s
  `listener-on-the-default-host`. Write the element in the render, put the listener and the ref on it,
  and give a custom element a dashed tag — `JSX.IntrinsicElements` now accepts one, because `@Host` did.

  **Server markup carries a comment pair per component**, with its state blob on the opening one:
  `<tr><!--c7 {"state":{…}}--><td>…</td><td>…</td><!--/c7--></tr>`. Served markup is text and nothing in
  plain HTML says where one component's run of nodes ends, so the server says it — in comments, because
  a comment is the only thing the parser leaves alone inside a `<tr>`. Hydration consumes and removes
  them, so a hydrated page holds exactly what a client render would have produced, and a client render
  never writes one. The blob moved with them: it used to be `data-ramonda-state` on the host element.

  **Measured, not asserted.** `RenderCost` counts DOM operations, and a list of 200 component rows costs
  what 200 element rows cost — two insertions to append or prepend, two to swap, `N - 1` to reverse,
  nothing for a fresh array of the same rows. An empty component filling in costs what a plain
  conditional hole costs, so the sibling search it has to do costs no DOM operation. The child record is
  kept per region owner rather than per component, so it does not grow with a list.

  `@ramonda/router`'s `Link` writes its `<a>` in the render, where the href and the click handler that
  has to agree with it sit together. `@ramonda/testing-library`'s `renderHook` finds its host through
  the record, and `@ramonda/core/testing` gains `getComponentsIn` for that — which is also the only way
  to find a component that renders nothing, since no node points at one.

### Patch Changes

- 6a943e3: Test only: `serve`'s two `touch` calls, with the eviction in view

  The one part of the ISR module a review had not seen in its current form. `touch` records recency
  and deliberately does not uncondemn — a read stores nothing, so a key on its way out stays on its
  way out — and the window that describes is real: a `store.delete` in flight, the entry still there,
  and a request for exactly that page.

  The read path is correct and now says so. The request is served, and the count is left honest: the
  next insert evicts exactly one page. A key touched into the count and then deleted from the store
  without leaving the count would be a phantom, and the cost of one is a live page evicted early.

  **The stale path costs more than the note about it said.** Serving a stale page starts a rebake, and
  when that lands inside the eviction the delete removes what it had just written — known, accepted,
  one page re-rendered later. What was not written down is that the write uncondemns the key, so it
  stays in the count with nothing behind it, and the NEXT insert is two over the cap: it evicts twice,
  and the second is a live page. The cache ends holding one page under a cap of two. It heals, and the
  healing costs a page that had done nothing wrong.

  Written down as the measured cost rather than fixed: the fix needs compare-and-set in `IsrStore`,
  which turns three unconditional methods into an interface most stores cannot satisfy.

- fc14e75: Test only: a `Portal` open while the route changes

  Queue item 7. A portal renders into a target outside the subtree the router swaps — `document.body`
  for a modal — so nothing about the DOM connects the two. What takes a modal away when its page
  leaves is the component tree: the portal belongs to whoever declared it, and that owner is unmounted
  with the route.

  So the question is whose modal it is, and both halves are asserted. A page's leaves with the page
  and returns on the way back, including through a browser Back; the shell's stays open across every
  navigation. Both pages aim at the same target, so a teardown that cleared the TARGET rather than
  what the portal owns would take the shell's modal with it.

  Also pinned: the leaving page is destroyed before the arriving one is created, which is what makes a
  shared target safe — there is never a moment with two page modals in the document.

  No behaviour changed.

- ba680c1: The retired one-element rule stops being taught, including in a message readers see

  `Every JSX tag is exactly one element` was the framework's headline rule and is not
  true any more — a component renders one element, several, or none. The rule was
  retired; the sentences arguing FROM it were not, and they were spread across four
  packages.

  The one that reached users: the fragment error said `<>…</>` is refused because it
  `would make one tag produce several elements`. That is now something a component
  does routinely, so the message argued from a rule the framework no longer has. It
  gives the reason that still holds — a fragment has no state, no lifecycle and no
  identity the diff can hold, and a component covers every case it would.

  The rest were comments and one reference page, each rewritten to the reason that
  survives rather than deleted: `RMD011` and its DEV guard, `__h`'s contract (one
  vnode per tag, which is a claim about the vnode and not about the DOM), why
  `createContext`, `QueryClientProvider` and `Router` are hooks (they put nothing on
  the page — not that a wrapper was forbidden), and why attribute names are not
  aliased.

  Two comments also described `<ramonda-host>`, which no longer exists anywhere in
  the source. `AsyncLoad` renders the loaded module and nothing around it.

  `list()` argued from the rule under a third spelling — "it does not bend the
  one-tag-one-element rule" — which a search for the headline sentence did not reach.
  The reason that survives is why a `<For>` TAG would still be wrong: a tag whose whole
  job is to stand in for N siblings and be nothing itself is a fragment with extra
  steps, and that is the thing Ramonda does not have.

- 473588c: Nothing a reader is shown names a decorator this framework no longer has

  The first release without `@Host` was about to ship text that still sends people looking for it.

  **RMD041's advice described a feature that was removed**, and the docs page for it described a
  different one that never existed. The runtime message blamed `@onElement` on a component whose host
  element was missing; the reference page blamed a selector that matched nothing, and there has never
  been a selector. Both now say what is actually true: a listener decorator resolves its target when its
  effect runs on mount, `@onWindow` and `@onDocument` are the only two and they answer with `window` and
  `document`, so reaching this means an effect ran where there is no DOM at all.

  **`@ramonda/form` shipped a `@Host` example in its published types** — the first example a reader of
  `Field` meets, using a decorator that is gone. It writes its own `<label>` now, which is what the
  framework asks for.

  The same sweep over every surface a reader can see: five more places in `@ramonda/core`'s published
  `.d.ts`, a `flushSync` error naming `@onElement` among the things that might be writing state, and
  ten spots in `@ramonda/check` and `@ramonda/router`. One was not prose: core's DOM-nesting check
  still stepped around a `RAMONDA-HOST` parent, which no longer exists, so the branch is gone.

  `@ramonda/check` no longer knows the name either. Its `CLIENT_ONLY_DECORATORS` entry for
  `@onElement` is gone, and so is the reason for keeping it: the fixtures declare their OWN stub of
  `@ramonda/core`, so the decorator there was a specimen rather than a migration being tested. The stub
  stops declaring it, the fixture that used it uses `@onWindow` — a decorator that exists, and the same
  thing to the rule under test — and `fixtures/host-listeners/`, seven uses of it that no test loads at
  all, is deleted.

  **And the same question asked of every diagnostic, not just this one.** Comparing all 53 shipped
  messages against their reference entries turned up no other contradiction — RMD041 was the outlier —
  but three entries had gone stale in the same way a rename does. RMD047's heading still said "memoized
  handler"; `@memoized` takes any method, and its own shipped title already says "member". RMD021's
  heading said the same thing, and so did a runtime message from the purity guard and the label
  `@ramonda/check` prints for the decorator. RMD006 predates the `Timeout` and `Interval` hooks and only
  offered the mount-armed decorators.

  Nothing checks that a diagnostic's `fix` and its reference entry agree, which is how RMD041 came to
  have two different wrong explanations of itself. A gate for that is not in here — it is worth
  deciding on separately.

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

## 0.10.0

### Minor Changes

- 93428c5: `routePlan`'s `static` holds paths, never patterns — and a `:param` route marked for prerender now
  stops the build unless it is given them.

  `/guide/state` is one page; `/guide/:slug` is one route and however many guides there are. The pattern
  went into `plan.static` as itself, and a build loop bakes what it is handed — so it wrote
  **`dist/static/guide/:slug/index.html`**, a directory literally named `:slug`, a page no request can
  reach, and nothing said a word. The sibling in `match.ts` had this right from the start: `routePaths`
  puts a parameterised route in `needsData` and keeps it out of `paths`.

  ```ts
  const plan = routePlan(
    server,
    GUIDES.map((slug) => `/guide/${slug}`)
  );
  // plan.static    → ["/", "/guide/state", "/guide/effects", "/signup"]
  // plan.needsData → ["/guide/:slug"]
  ```

  With none supplied it **throws**, naming the route and spelling the call with the route's own param
  name. It stops rather than skipping the route or falling it back to the server, for the same reason
  `renderStatic`'s `blockedBy` stops it: a config that says `prerender` and a build that quietly does not
  is how a site ships missing half its pages while every page it emitted looks perfectly correct.

  ISR is not held to it. A `revalidate` route with a `:param` is served and refreshed per request, so its
  pattern is a rule rather than a page and there is nothing for a build to bake; it stays named in
  `needsData` for a build that wants to warm those pages.

  **Every path given has to be baked**, which the first version of this left open: `filled` only refused
  a route that matched NOTHING, so one good path silenced it and the rest were dropped without a word —
  measured, `["/guide/ok", "/guide/v1.2"]` came back as `["/guide/ok"]`. A `:param` matches one segment of
  `[\w-]+`, so a trailing slash, a dot, a percent-encoded character or a typo'd prefix all fall outside
  it, and dropping them silently is the very failure this throw exists to prevent. Found by review.

  The two faults also have two messages now. "Pass them" is for a call with no paths; a call whose paths
  do not match says so and names them, instead of sending a reader to add an argument that is already
  there.

  **And one thing this does NOT fix, now stated rather than claimed:** `revalidate` on a route with a
  `:param` is accepted and does nothing. `plan.isr` carries the PATTERN, `createIsrCache` keys its window
  map by that string and looks it up exactly, so `serve("/u/7")` finds nothing under `/u/:id` and the page
  renders per request with the real request context — no shared cache, the opposite of what `revalidate`
  asks for. An earlier version of this branch's own comment claimed such a route "is served and refreshed
  per request" and that a build could "warm those pages"; neither is true. The docs now tell a reader not
  to use it yet, and making it work or refusing it is a decision about a published API rather than a fix.

  `paths` is optional, so a table with no parameterised static route calls this exactly as before.

  **Dogfooded rather than argued.** `playground-ssr` gained `/guide/:slug` as a bakeable parameterised
  route beside the per-request `/users/:id` — same shape, opposite mode, which is the point: whether one
  is baked is the app's declaration. The real build writes both guides to real files, the smoke test
  asserts one is served from a file with its content in it, and removing the supplied paths stops the
  build with the message above.

- be4a2b9: An ISR route can take a `:param`, and the cache it fills is bounded.

  `revalidate` on `/products/:id` was accepted and did nothing. `plan.isr` carried the PATTERN, and
  `createIsrCache` keyed its window map by that string and looked it up exactly — so `serve("/products/7")`
  found no window, returned `undefined`, and the caller fell through to its dynamic branch. The page then
  rendered per request with the REAL request context: no shared cache, which is the opposite of what
  `revalidate` asks for, and nothing said so. Measured before the fix.

  `serve` matches the pattern now, and each page is cached under its own path. A LITERAL route is asked
  first, so `/products/new` beside `/products/:id` is the page somebody wrote rather than an id called
  "new".

  **And one route is now as many pages as there are items, so it needs a limit.** `maxPages` is
  **required** when any ISR route takes a `:param`, and refused when none does — a number that bounds
  nothing is a number somebody will trust. Without it, one crawler walking `/products/1`…`/products/100000`
  fills the store with pages nobody asked for.

  **The eviction is least RECENTLY asked for, not fewest hits**, and the intuitive rule is the wrong one:
  counts accumulate, so a product that was popular last week keeps its ten thousand while one that went
  viral an hour ago has three — and a brand new entry always has the fewest, so it would always be the
  first thrown out. Fixing that needs decaying counters, which needs a clock, which needs a test that
  depends on one. Recency adapts by itself and is a `delete`-then-`set` on a hit plus one `keys().next()`
  on an eviction, because a `Map` iterates in insertion order.

  The TTL is why the policy matters less than the cap: every entry dies after `revalidate` seconds anyway,
  so this never chooses between a fresh page and an ancient one — the bound is protection from BREADTH in
  a single window.

  **`IsrStore` gains `delete`**, because eviction cannot be expressed without it. A custom store must add
  one method; `memoryStore` and `fileStore` have it, and `fileStore` treats a missing file as success — an
  eviction that cannot happen must not turn a served page into a 500, and the entry expires on its own.

  Two prose claims that had gone false are corrected with it: `memoryStore` said it "cannot grow on its
  own" (true only while a route meant one page), and two server templates said `IsrStore` is two methods.

  **The cap is only as good as the count behind it, and that count is a map this process keeps beside a
  store it does not own.** Everything below is one of the two being made to agree with the other, and
  every case was measured.

  - Recency is recorded only for a page the store holds NOW. Recorded on the way in instead, a cold
    render that rejected left a key with nothing behind it and the cap counted the phantom: with
    `maxPages: 2`, one failed render made the next success drop BOTH live pages.
  - The trim runs after every answer, not only after a bake. Only-after-a-bake leaves a store this
    process did not fill unbounded — a `fileStore` directory after a restart: five seeded entries,
    `maxPages: 2`, five hits, nothing dropped.
  - A bake records its page beside the WRITE. The stale path trims before starting a rebake, so an entry
    evicted mid-rebake is written back into the store, and the count has to learn about it there or
    nothing can ever reach it again.
  - An eviction never fails an answer, and never leaves an orphan either. The store is dropped BEFORE the
    key is forgotten, `onError` hears about a `delete` that rejects, and the page is still served — a
    cache one entry too large is a page the visitor gets, a 500 is not. A failed delete also moves its key
    to the back and ends the pass: left oldest, it is what every later trim picks and fails on, and a
    single un-deletable key let a store grow to thirty entries under a cap of two.

  **A `store.delete` is a round trip, and the cache holds the keys inside one.** That set answers all
  three questions the wait raises. A key in it is not COUNTED, because a page whose deletion is committed
  is not a page the cache holds — counting it makes a concurrent trim evict one live page too many, and
  under `maxPages: 1` left the cache holding zero. A key in it is not PICKED, so a pass evicts the page it
  meant to. And a write REMOVES its key from it, which is how the reply can tell what happened while it
  travelled: a key still in the set saw only reads, so the entry is gone and the key goes with it; a key
  already out of it was rebuilt, and keeping it is what stops that new entry being orphaned.

  One thing a store of three unconditional methods cannot promise: a `delete` already travelling cannot
  be called off, so a rebake that lands inside its own eviction is removed by it. It needs a page to go
  stale in the same moment it is being evicted, and it costs that page plus one later render — never a
  wrong page, and the key that is left pointing at nothing is dropped by the next trim. Pinned by a test,
  because the regression to fear is a phantom that does NOT heal.

  Planted nine ways, and eight of the plants fail a test. The ninth — evicting a key another pass is
  already deleting — costs a duplicate `delete` and a moment over the cap, and changes which pages
  survive not at all; it says so where it is written.

  `onError` receives eviction failures as well as rebakes now, so its contract says so, its default line
  says "background work" rather than "rebake", and an eviction is reported against the page it could not
  drop with the operation named and the reason in the `cause`. `IsrStore`'s own docstring, `fileStore`'s,
  the `redisStore` example on the modes page and the preamble it type-checks against all said two methods;
  the example would have thrown `store.delete is not a function` at the first eviction, and `guarded`
  would have swallowed it.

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

## 0.9.1

### Patch Changes

- c6d2a30: A third pass over `any`: **60 → 38**, still zero `as any` — and the answer to a question item 33 had left
  open.

  **`never[]`, not `unknown[]`, is the bound a lifecycle decorator wants.** `@updated` and
  `@deferHydration` declared `value: (...args: any[]) => void`, with a comment saying a repo-wide
  type-check could not prove `unknown[]` safe. Measured on the shape nothing here contains:

  ```
  any[]      accepts `@updated after(n: number)`, and is `any`
  unknown[]  REFUSES it — TS1241, because a parameter is contravariant
  never[]    accepts it, and is not `any`
  ```

  So the signature did not need to lose its parameters; it needed the right bottom type. The same applies to
  every constructor CONSTRAINT — `@Host`, `@ShouldUpdateOnPropsChange`, and the `InstanceOf`/`PropsOf`/
  `HookPropsOf` helpers. `src/__tests__/DecoratorTypeClaims.tsx` pins it: put `unknown[]` back and two
  `TS1241`s appear, which is what a false green looked like.

  **And the opposite direction, which is the other half of the rule.** `@ramonda/router`'s
  `NoPropsHookClass` needed `unknown`, not `never`: it types a VALUE that must accept core's real
  `Runtime`, and a parameter typed `never` refuses it. `never` is right in a constraint, `unknown` is right
  in a value's parameter, and `any` was standing in for both.

  **Three types that were claiming the wrong thing, found because an `any` had been hiding them:**

  - `Effect.effect` was `() => undefined | (() => void)` while the runner guards with
    `typeof res === "function"` and ignores anything else. It is `() => unknown` now, with the one
    assumption named in an `isCleanup` predicate instead of bridged by an `any` in `attachEffect`.
  - `ComponentRuntime.rawProps` was `RenderableProps<any>`, which is the props SHAPE — but every reader
    treats it as a bag, and `debug/inspector.ts` already declared it as one. Typed
    `Record<string | symbol, unknown>`, it also deletes the two casts in `Component.ts` that said so.
  - `areStringRecordsEqual` took `Record<string, string | undefined>` and its one caller passes props,
    whose values are handlers and objects. Renamed `arePropsBagsEqual`, over `unknown` — the body only
    counts keys and compares with `!==`.

  `EnhancedHTMLNode._listeners` is `Record<string, EventListener>`, which is exactly what goes in and comes
  out of `add`/`removeEventListener`.

  The counting script now lives at `scripts/dev/count-any.mjs` rather than in a scratch directory, because
  the last two passes' numbers were not comparable once their script was gone.

## 0.9.0

### Minor Changes

- f5b8211: `params(pattern)` — the reading side typed from the pattern, and the pattern checked rather than trusted.

  `route("/u/:id", { id })` has typed the WRITING side from the pattern since the kit existed;
  `params<T>()` left the reading side as an annotation nobody verified. Now the type comes out of the
  pattern:

  ```tsx
  const { id } = this.route.params("/players/:id"); // id: string, nothing annotated
  ```

  Same `ParamNames` machinery, pointed the other way. It moved to `match.ts` — the leaf both sides can
  reach, since `createRouter` imports from `Router.tsx` and a type living there could not travel back.

  **The pattern is constrained to the patterns YOUR table declares.** `Pat extends ParamPath<C>`, so a
  route the table does not name is a type error and so is a static path, which has no params to read.
  That is a step past inferring from a string the caller made up, and it is the reason the kit is bound
  to one table at all.

  **And it is checked at runtime, which is the part that matters.** A named pattern is a claim about which
  route the component stands on, and an unchecked claim hands back `undefined` typed as `string`. Every
  `:name` in the pattern must be present in what the outlet matched, and it throws otherwise — naming both
  the pattern asked for and the route the component is actually on. It throws in every build, like
  `route("/u/:id", {})` which has always refused to build `/u/undefined`: same package, same class of
  mistake, same shape of message.

  **Deliberately not an equality check on the route key.** A component rendered by both `/players/:id` and
  `/users/:id` names one and is correct on both, because what it asked for is satisfied on both — the claim
  is about the params, not the spelling. When two routes genuinely disagree, `params<T>()` is still there
  and still the right door.

  `ParamsContextValue` now carries the matched `key` alongside the params, which is what lets the message
  say which route you are on. `matchCompiled` already computed it.

  **Measured before it was designed.** Every parameterised route in this repository — three of them, all
  with literal keys — and all six `params()` read sites had the same shape: one param, destructured
  immediately, `params<{ id: string }>().id`. All six lose the annotation. The one route table built in a
  loop (the docs site, 77 paths) has no params and reads none, so the case a computed key cannot type does
  not arise there.

  `TypedNavigator<P extends string>` is now `TypedNavigator<C extends RouteConfig>` — it needs the config
  to constrain the pattern, and it derives the href union from it as before.

## 0.8.0

### Minor Changes

- c542e07: The published graph is `dist/ramonda-graph.json`.

  It used to be `dist/graph.json`. Nothing resolves it by name — an app reads the `ramonda.graph`
  field of the package's `package.json` — so **a package already built to any other path keeps
  working**, and there is nothing to migrate.

  The name changed for where the file ends up. It is PUBLISHED: it sits in a stranger's
  `node_modules/@ramonda/core/dist/` beside whatever their bundler wrote, and `graph.json` there says
  neither whose it is nor what it is for. Same argument as the binaries being `ramonda-check` and
  `ramonda-check-bundle` rather than `check` and `check-bundle`. An app writing its own graph needs no
  prefix and does not get one: it picks the path, and nobody else ever reads the file.

  Collision was never a correctness risk and this does not fix one — a foreign `graph.json` in `dist`
  would have been refused out loud rather than believed, because the loader checks `schema`, `scope`,
  the package name and the declaration-file hash before anything is spliced. What it removes is the
  chance of two tools quietly overwriting each other in the one directory every tool treats as its
  own.

  Verified end to end rather than assumed: the four packages emit to the new path, `npm pack` carries
  `dist/ramonda-graph.json`, and `apps/playground-core` — the one project here that resolves a Ramonda
  package through `node_modules` rather than a tsconfig path — still splices `Form`, `Field`,
  `FormProvider` and `FormState` out of `@ramonda/form`'s fragment.

## 0.7.0

### Minor Changes

- 7191ab6: `Link` and `Navigator` are reached through `createRouter`, and nowhere else.

  Both existed in two versions — the kit casts them so `href`, `push` and `replace` take only paths
  your table names — and the untyped one was an equally short import that silently gave up the
  checking the typed one exists to provide. Not one app in this repository was using `createRouter`
  when this was measured, which says the wrong door was not so much chosen as walked through.

  ```ts
  const { Router, RouteOutlet, Link, Navigator, route } = createRouter(routes);
  ```

  **Breaking.** `Link`, `LinkProps` and `Navigator` are no longer exported from the package. `Router`
  and `RouteOutlet` still are: the kit hands those back unchanged, so there is only one of each and
  nothing to pick wrongly.

  A second NAME for each was tried first and abandoned — it worked for `Link` only because HTML had a
  word for the raw thing, and there is none for a navigator. Five members would have meant five
  separate arguments about vocabulary; one door needs none.

  **`href` now takes a query, a fragment, and a filled-in `:param` path.** `route()` is no longer
  required for the ordinary case:

  ```tsx
  <Link href="/users/42" />
  <Link href={`/users/${id}`} />        // an id from a backend
  <Link href="/about?tab=2#top" />
  ```

  The looseness is only behind the `?`: a query needs at least one `key=value`, the path is still
  checked to the letter, and runtime concatenation (`"/a?" + q`) widens to `string` and is refused.
  Measured before it went in — 50 routes and 2100 href sites cost 0.39s of check time against 0.34s
  for a plain `string`, because TypeScript keeps these as patterns rather than expanding them.

  Two known costs, both written down where they bite: a substituted segment is `${string}`, which a
  slash also satisfies, so `/users/a/b` is accepted; and a raw `/users/:id` compiles, since `":id"` is
  a string like any other.

  `@ramonda/check` follows a kit destructured from a factory whose declaration is in the same program,
  not only one that arrives through an installed package's fragment. A monorepo compiles its own
  packages from source, which is why the fragment-only version passed every fixture and still failed
  this repository's own documentation site.

### Patch Changes

- c0df2d1: A kit member whose name answers to two classes resolves to nothing, and a built href takes a
  fragment.

  **`@ramonda/check`** — when a package hands a component back through a factory without exporting it,
  the fragment is read by name. Two exported classes sharing a name were already refused, "rather than
  resolved to whichever came last"; two INTERNAL ones kept the first and said nothing. Internal names
  collide far more often than exported ones — this repository's own documentation app declares
  `class Page` seventy-five times — and a kit member bound to an arbitrary class puts every edge below
  it under the wrong component. That is a wrong answer where an unresolved tag would have been an
  honest missing one. Both are now refused and the tag reports as the hole it is.

  No note is emitted for an internal collision, unlike the exported case: almost none of them is ever
  reached by a destructured key, and a note per collision would bury the runs where it matters.

  **`@ramonda/router`** — `AnyHref` is `Located` over both halves of the union, including the `Href`
  that `route()` builds. Written out by hand, the second half took a query but not a fragment, so
  `` href={`${route("/u/:id", { id })}#top`} `` was refused while `href="/about#top"` was accepted.
  An anchor into a section of a parameterised page is the ordinary reason to write one; the asymmetry
  was an omission, not a decision.

  Two JSDoc claims that this branch had already made false are corrected — `href` no longer requires
  `route()` for a `:param` path, and a raw `:param` pattern is accepted rather than rejected (a known
  cost, documented three lines above where the comment denied it).

  Docs: component examples import `Link` / `Navigator` from `./routes` instead of calling
  `createRouter(routes)` in each file. Every app in this repository mints the kit once and imports it,
  the setup page says to do exactly that, and eight examples across five pages taught the opposite —
  six of them destructuring three names to use one. The sample checker now resolves `./routes` to the
  real package's types, so `this.use(Navigator)` has to genuinely carry `push` and `params`; the
  hand-written `any` shims those examples leaned on are gone.

## 0.6.0

### Minor Changes

- ad994c9: A context can say that two of it conflict, and a second one is reported before the app runs.

  Nesting is ordinary: a second Provider shadows the first and the nearer one wins. That is how a
  theme override inside a panel works, and a form inside a form — so a checker cannot simply report
  every context provided twice.

  `createContext(…, { single: true })` is how an author says this one is different. The router's is the
  case, and it now declares it: two Routers both listen to `popstate` and both write history, and the
  first to unmount takes the listener the survivor depends on. `Router.init` already throws when it
  happens — this is the same fault said before anything renders, on every path the source can produce,
  including the branch nobody clicked.

  Like `label` and `optional`, the flag is a declaration rather than behaviour: the runtime reads
  neither, and it changes what is reported rather than what is read. It travels in a package's graph
  fragment, so a context declared single stays single in every app that mounts it.

## 0.5.0

### Minor Changes

- b5a2ec5: Every package ships its graph, and a graph describes what a project ships.

  `@ramonda/core`, `@ramonda/router`, `@ramonda/query` and `@ramonda/form` emit their fragment in
  their own build and point at it from `package.json`:

  ```json
  { "ramonda": { "graph": "./dist/graph.json" } }
  ```

  An app that installs them rather than compiling them from source now gets their composition instead
  of a hole. Measured on `apps/playground-core`, which has no `paths` entry for `@ramonda/form`: its
  two unresolved `this.use(Form<typeof schema>)` edges are gone, and four of the package's own nodes —
  `Form`, `Field`, `FormState` and the context the form publishes — are in the app's graph.

  **A graph now describes what a project ships, so test files are left out** — `__tests__/`, `test/`,
  `tests/`, `*.test.*`, `*.spec.*`, judged relative to the directory holding the tsconfig. This is a
  change to what the checks read as well: a class written to be checked is no longer reported. It had
  to happen for a fragment to mean anything. Measured: `@ramonda/query` counted 109 components against
  a real 12, `@ramonda/form` came out as an APP because its tests mount one, and core's fragment
  carried a component from a fixture directory.

  Two more things fell out of emitting fragments for real packages:

  **A root is a `bootstrap` that names a component.** `@ramonda/testing-library` calls `bootstrap` on
  a vnode it is handed — that is its whole job — and a call whose argument nothing can name starts no
  tree. Counting it made every package that maps testing-library in its tsconfig come out as an app.

  **A library's fragment describes itself.** These packages compile their dependencies from source, so
  `@ramonda/router`'s fragment carried `@ramonda/core`'s classes too — the same nodes, under the same
  ids, that core's own fragment declares. An app splices one fragment per package and gets each once;
  an edge pointing into another package still resolves, because the id is the same on both sides.

  Across this repository's four apps the graph is now complete but for two edges, and both are
  deliberate demonstrations of a failed load.

## 0.4.1

### Patch Changes

- cb023eb: Follow core's lifecycle decorator rename

  Both packages use the lifecycle decorators in their own source — `@created({ env: "client" })` in the
  router's navigation counter, `@mounted` and `@destroyed` across the testing library's harness — so both
  had to be republished with the new names.

  **A published copy of either will not work with the renamed core.** They declare core as a peer with a
  range wide enough to admit it (`>=0.1.0 <1.0.0`), and that range cannot express "only the versions where
  these names exist", so npm will happily install the pair and the import fails at load with
  `create is not exported`. Upgrade the two alongside core rather than one at a time.

## 0.4.0

### Minor Changes

- 68f9163: JSX goes through an automatic runtime, and the factory is renamed `__h`

  Setting Ramonda up used to mean naming a factory (`jsxFactory: "__ramondaH"`), injecting it into
  every module, and declaring it in a `global.d.ts` — and then holding two names in your head, because
  the package exported `h` while compiled JSX called `__ramondaH`.

  Now the compiler imports what it needs, per file:

  ```jsonc
  { "jsx": "react-jsx", "jsxImportSource": "@ramonda/core" }
  ```

  ```js
  esbuild: { jsx: "automatic", jsxImportSource: "@ramonda/core" }
  ```

  No factory name, no `jsxInject`, no `jsx-shim.ts`, no global declaration. `npm create ramonda`
  writes it this way, and both templates lost a file each.

  **Breaking.** `h` is no longer exported; the factory is `__h`, for the vnodes a tag cannot express —
  a runtime tag name, spread children. Compiled JSX never calls it. To migrate, change the two config
  keys above, delete the inject and the global declaration, and rename any hand-written `h(` to `__h(`.

  Two new subpaths ship with core: `@ramonda/core/jsx-runtime` and `@ramonda/core/jsx-dev-runtime`.
  Both are needed — every bundler's development mode imports the second one.

  Fragments still do not exist. `<>…</>` throws with the reason rather than half-working, because one
  tag producing several elements is what the one-tag-one-element rule is about.

## 0.3.0

### Minor Changes

- 62d536e: ISR pages now live in a store you choose, instead of a `Map` in your server file.

  `@ramonda/router/server` gains `createIsrCache`, `memoryStore` and `fileStore`. The cache owns the
  timing — fresh, stale-while-revalidate, cold — and the store owns where pages are kept:

  ```ts
  import { createIsrCache, fileStore, routePlan } from "@ramonda/router/server";

  const isr = createIsrCache({
    plan: routePlan(server),
    store: fileStore({ dir: "dist/isr" }),
    render: bakePath,
  });

  // `undefined` means "not an ISR route" — fall through to static or dynamic.
  const page = await isr.serve(path);
  if (page) sendHtml(res, page.html, page.mode);
  ```

  **Why it needed to change.** A per-process `Map` is correct for one instance and wrong for two:
  each caches independently, so a visitor bounces between a copy baked ten seconds ago and one baked
  ten minutes ago with no way to tell which they got, and a restart empties it so every ISR route
  renders cold again — repeatedly, during a rolling deploy. `fileStore` fixes both for instances that
  share a volume; anything else is two methods (`get` / `set`) over Redis, a database, or whatever
  your instances do share.

  Two things the old inline version did not do:

  - **Single-flight.** Ten requests arriving while a stale page rebakes now start one render, not
    ten — the stampede a slow page under load used to produce.
  - **A failed background rebake keeps serving the stale page** rather than surfacing as an error. A
    failed _cold_ render still throws, because there is nothing else to send.

  The scaffolded SSR app uses `fileStore` and clears the cache in its prerender step, since pages
  baked by the previous bundle must not be served against a new client bundle.

### Patch Changes

- 4850a4e: A missing context provider (`RMD003`) is now reported when the consumer **mounts**, not when a
  value is first read — and nothing has to be declared to get it.

  The information was always in the hook: `this.use(ThemeConsumer)` names the context, and the
  consumer resolves its provider once, at construction. So the answer exists at mount. Waiting for a
  read gave the same answer later, and for a value read only down a branch nobody clicks, never at
  all — which is the fault worth catching: the page renders, the default fills in, nothing looks
  wrong.

  The report names the component the provider has to go above:

  ```
  [RMD003] Context consumed without a provider above it
  <Panel /> mounts ThemeConsumer with no Provider on any ancestor, so every key it reads
  gets the default below.
  ```

  `createContext` takes one new option, for the case where the default IS the answer:

  ```tsx
  const [ParamsProvider, ParamsConsumer] = createContext(
    { params: {} },
    { label: "RouteParams", optional: true }
  );
  ```

  The flag belongs to the context, not to each consumer — whoever wrote `createContext` is the one
  who knows whether the default is a real answer or a stand-in for something missing, and they say it
  once. The router's `params` context is marked `optional`, because a nav bar beside the outlet
  legitimately has no matched route above it. `@ramonda/check` honours the same flag, so the static
  and runtime checks agree.

  Development-only, as before: a production build reports nothing and reads exactly the same values.

- d1e56fc: Two regular expressions replaced with linear scans. Both were the same shape — `+` anchored at
  `$`, which cannot match when the string does not end in the run it is looking for, so the engine
  retries from every position and backtracks the whole run each time.

  **`normalizePathname` (router)** is the one that mattered: it reads
  `window.location.pathname`, so the string comes from whatever URL someone was handed. Measured on
  `"/".repeat(n) + "a"` — 30k slashes took 942ms, 60k took 3.7s. A link with enough slashes hung the
  tab that opened it. The scan handles 200k in about a millisecond.

  **`create-ramonda`** trimmed dashes off a derived package name the same way (`/^-+|-+$/g`); only a
  folder name reaches it, but it is published source, and two loops are the right way to trim
  anyway. Output is unchanged on all 17 shapes checked.

  **`ramonda-check-context`** derived the tsconfig's directory with a regex; it now uses
  `path.dirname`, which is what the operation is called. Reported by CodeQL. The analyzer's result is
  unchanged — same components, same contexts, same issues, verified against an absolute path, a
  relative one, and one already ending in a separator.

  Separately, two `console` calls built their message by interpolation and passed a value after it.
  A console treats its first argument as a **format string**, so a `%s` inside the interpolated part
  consumed the argument that followed — and in both cases that argument was the payload:

  ```
  of /about%s failed:  →  "of /aboutupstream down failed:"   (the error never printed)
  ```

  `createIsrCache`'s default `onError` lost the reason a rebake failed; the devtools log row lost the
  data you clicked it to see. Both now use a `%s` placeholder. Reported by CodeQL for the first one.

## 0.2.0

### Minor Changes

- a048edc: Add `@ramonda/router/server` — server-only per-route render config (`defineServer` + `routePlan`).

  `defineServer(routes, config, options?)` attaches a rendering mode to each route in the shared
  table, keyed by path. The config is **exhaustive**: every navigable path must have an entry, so
  adding a route to `createRoutes` fails type-checking until it is handled here, and an entry for a
  non-route is a type error too — the table and its server config cannot drift.

  ```ts
  // app/server/routes.ts  (SERVER ONLY)
  import { routes } from "../src/routes";
  import { defineServer } from "@ramonda/router/server";

  export const server = defineServer(routes, {
    "/": {}, // server (default)
    "/docs": { prerender: true }, // SSG
    "/pricing": { revalidate: 60 }, // ISR
    "/u/:id": { prerender: true }, // static per page (needs concrete paths to bake)
  });
  ```

  `routePlan(server)` partitions the table into `{ static, isr, server, needsData }` for the build.
  `options.defaultMode` (`"server"` default, or `"static"`) sets what an unmarked route does.

  Server-only by construction: it is a separate subpath (`@ramonda/router/server`) whose `browser`
  export condition resolves to a stub that throws, and `defineServer` throws at runtime in a browser
  too — so loaders, secrets, and DB access can never reach the client bundle. Keep it under a
  `server/` folder in your app.

  (The build-time guard that renders each opted-in route with the request context poisoned — proving
  a baked route reads no per-request data — builds on this and lands next.)

- edfe219: Type-safe routing: `createRouter(routes)` binds `<Link href>`, `route()`, and `Navigator`
  to the paths a route table actually declares — change a route and a stale link becomes a
  compile error.

  ```ts
  export const routes = createRoutes({ "/": <Home/>, "/u/:id": <Profile/> });
  export const { Router, RouteOutlet, Navigator, Link, route } = createRouter(routes);

  <Link href="/" />                              // ✓
  <Link href="/nope" />                           // ✗ not a route
  <Link href={route("/u/:id", { id })} />         // ✓ params typed; missing/misspelled → error
  ```

  - `createRoutes` now captures its path literals in the type (via `<const>`), carried on a
    phantom `RouteConfig<Paths>` that defaults to `string` — **fully backward-compatible**, every
    existing `createRoutes`/`RouteConfig`/`RouteOutlet` usage is unchanged.
  - `href` accepts a **static path or an `Href` from `route()`**; a raw `:param` pattern
    (`"/u/:id"`) is rejected — it would type-check but render a literal `:id`, so it must go
    through `route()`, which fills and URL-encodes the params. `Navigator.push`/`replace` are
    typed the same way.
  - The existing untyped `Link`/`Navigator`/`Router`/`RouteOutlet` exports still work; the factory
    is the typed path. New exports: `createRouter`, `PathOf`, `Href`, `TypedLinkProps`,
    `TypedNavigator`, `TypedRouterKit`.

## 0.1.0

### Minor Changes

- 977cc9c: `@ramonda/core` is a **peer** dependency of query and router, not a regular one.

  The build already treated it that way — both tsup configs mark it `external`, and the reason
  is written next to it: one copy of the framework, or the hook a component uses is not the
  hook the app rendered. Core holds module-level state (the update queue, the reactive
  context), so two copies is not a duplicate, it is two frameworks that cannot see each
  other. The manifest now says what the build has been doing, so the package manager enforces
  it instead of leaving it to luck.

  It worked by luck until now: `dependencies: { "@ramonda/core": "^0.1.0" }` dedupes to one
  copy as long as the app's range agrees. A range that does not agree — an app pinned to
  0.1.0 with query resolving 0.2.0, or the reverse — installs both, and the failure is a
  component extending a different `Component` than the one rendering it. The docs app's vitest
  config carries a measurement of exactly that.

  The range is `>=0.1.0 <1.0.0`, spanning the whole pre-1.0 line rather than `^0.1.0`. This is
  the trap `@ramonda/testing-library` fell into: a caret on a 0.x version expires on the next
  minor, and a peer dependency going out of range is correctly a MAJOR for the dependent — a
  0.0.x test helper was about to become 1.0.0 for that reason alone. `.changeset/config.json`
  already carries `onlyUpdatePeerDependentsWhenOutOfRange` from that fix, so the two work
  together: `changeset status` reports no major.

  npm 7+ and pnpm install peers automatically, so nothing changes for a consumer beyond
  getting the guarantee.

### Patch Changes

- 2562896: A context consumer is no longer an empty node in devtools, and the pair is named Provider/Consumer
  throughout.

  **What a consumer reads is now visible.** A consumer holds no state and no props — every value it
  exposes is an accessor over the provider's signals — so it appeared in the panel as a node with
  nothing in it: the emptiest thing in the tree being the hook whose entire job is reading. It now
  reports, under `Reads from context`, the keys it is subscribed to with their current values, and
  names the keys it has never read.

  The catch, and the reason the consumer answers for itself rather than the panel walking its
  properties: **reading is subscribing.** A consumer's getter attaches a listener on first read, so a
  panel that read every key would silently widen what the owning component re-renders on. Only
  already-subscribed keys are read, where the subscribe branch is a no-op. There is a test that
  changes a key the consumer never reads and asserts it did not rebuild — inspecting must not change
  behaviour, and here the ordinary read does.

  Seeing which keys a consumer actually reads is worth it on its own: it is the fine-grained
  subscription made visible, the difference between "this one wakes on `color`" and "on anything in
  the theme".

  **Naming.** The docs already destructured `[ThemeProvider, ThemeConsumer]` while the framework's own
  source, tests and playground said `ThemeContext` — and devtools, which labels the hook
  `${label}Consumer`, disagreed with the code in front of you. `Consumer` everywhere now. It is also
  the more accurate name: the pair is a provider and a consumer, and unlike React's context object
  there is nothing here to take a `.Provider` off. Only local destructuring names changed; no API did.

## 0.0.4

### Patch Changes

- Updated dependencies [b208b86]
- Updated dependencies [465918f]
- Updated dependencies [124d210]
- Updated dependencies [0cab315]
- Updated dependencies [8cedc9b]
- Updated dependencies [c166868]
- Updated dependencies [894b094]
- Updated dependencies [2806fb1]
- Updated dependencies [9e87633]
- Updated dependencies [894b094]
- Updated dependencies [465918f]
  - @ramonda/core@0.1.0

## 0.0.3

### Patch Changes

- 7b530bb: Route guards now work on the server's first load.

  A guard that navigates during a server render — e.g. a `@mounted` that calls
  `nav.replace("/login")` when the visitor is not authenticated — used to be a no-op
  on the server: it wrote to a history that does not exist and the wrong page was sent,
  then the client re-read `window.location` on hydration and snapped back.

  The `<Router>` now captures the render's redirect sink (core's
  `captureServerRedirect`) at construction. On the server, a navigation records the
  target and stops — no history write, no re-render of a tree the response will
  discard — and `renderToString` turns that into a thrown `ServerRedirect` for the
  server to answer with a 302. On the client, navigation is unchanged. First guard to
  fire decides the destination.

- 7b530bb: Race-free URL state, clearer names, and scroll as an explicit choice.

  **New: partial-state updaters.** `updateSearchParams(next, opts?)` and
  `updateHashTags(next, opts?)` change only the query or only the hash. The functional
  form receives the freshest state, so two filters changed in the same tick serialize
  instead of clobbering each other. They stay in place (no scroll) unless `{ scroll: true }`
  is passed, and default to a new history entry (`{ replace: true }` to avoid filling
  history while typing). Available on both `Navigator` and the `Router` instance.

  **BREAKING: `RouteHook` is renamed to `Navigator`.** `Router` (mounted once at the
  root) and the everyday hook were too easy to confuse; `Navigator` reads distinctly and
  can't be pulled in by accident. Replace `this.use(RouteHook)` with `this.use(Navigator)`.

  **BREAKING: the `shallow` option is removed** (from `<Link>` and `NavigateOptions`).
  Routes match on the path only, so a query- or hash-only change never re-matches — it is
  inherently a same-page update, with nothing to "skip". The one real choice, scrolling,
  is now explicit: `push`/`replace`/`<Link>` scroll to the top by default (pass
  `scroll: false` to stay put), while the in-place updaters don't scroll unless asked.

  `Router` now also exposes the read/navigate surface (`pathname`, `searchParams`,
  `hashTags`, `push`, `replace`, `updateSearchParams`, `updateHashTags`, `back`,
  `forward`) — everything a `Navigator` has except `params()`, which needs a
  `<RouteOutlet>` below it.

- Updated dependencies [7b530bb]
- Updated dependencies [72fb118]
- Updated dependencies [7b530bb]
- Updated dependencies [30979b6]
- Updated dependencies [7b530bb]
  - @ramonda/core@0.0.2

## 0.0.2

### Patch Changes

- 2763298: Normalize a trailing slash in the router's pathname, so a route still matches when the host serves it with one — e.g. a static host serving `dir/index.html`, or Cloudflare Pages 308-redirecting `/x` to `/x/`. Without this, a direct load or reload of any non-root route fell through to `*` and rendered a 404.
