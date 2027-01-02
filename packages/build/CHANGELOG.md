# @ramonda/build

## 0.6.0

### Minor Changes

- cfcd578: The build writes each `@state` field as its signal, held in a slot of the instance, and a getter and setter on the class — what `@state` does, with nothing defined on the instance as it is constructed, which was most of what a field cost: a component with five `@state` fields went from 6.5–6.7 µs to construct to 1.4–1.6 µs, and reading a field is several times faster (production build, node 24, measured side by side). You write `@state count = 0` as before. The compile now reads `.ts` modules too, for hooks and stores. With esbuild, `ramonda()` now loads a `.ts` or `.js` file that has a `@state` field to write, as it loads a `.tsx` file with JSX: esbuild hands a file to the first plugin that loads it, so a plugin of yours that loads `.ts` files too — coverage instrumentation, say — goes before `ramonda()` in `plugins`. A field it does not take — in a class expression, beside another decorator, `accessor`, or in a module that binds the name `state` again — keeps the decorator, which does the same. `ramonda({ stateModules })` names other modules whose `state` export is `@state`; core's own suite uses it.

### Patch Changes

- a1579a2: A build whose `@ramonda/core` is older than the `@state` this package writes stops with what to do: upgrade the two together. It used to fail with `No matching export … for import "__state"` in every file that has a `@state` field, or with `__stateNames is not a function` in a test run.
- 00a3a09: With esbuild, a package's file that `ramonda()` compiles — JSX in a `.tsx`, a `@state` field in a `.ts` — is proved against the app's config as `ramondaCss()` proves any other, in either order. esbuild gives a file to one `onLoad`, so with `ramonda()` listed first such a file never reached the css plugin, and one reading a token the app does not declare built without a word. The css plugin now offers its proof step to the build's plugin, as the build's plugin offers its compile step to the css plugin.
- a180df1: Dependencies moved to their latest minor: `magic-string` 1.5 and `oxc-parser` 0.165 (build, css), the MCP SDK 2.6 (mcp), `linkedom` 0.18.15 (server) and `@clack/prompts` 1.9 (create-ramonda); a new project's dev tools are the current ones, Vite 8.4 among them.
  
  `@ramonda/css` reads mdn-data 2.39: `text-autospace-size`, `text-decoration-skip-spaces` and `view-transition-group` are known properties now, a few initial values are corrected, and `margin-trim` and `scroll-marker-group`, whose grammars grew past a keyword list, are typed as any value — their words are still checked, the engines' own included, so `margin-trim: inline` passes as before.
  
  It also reads what Chromium 161, Firefox 162 and WebKit 27.2 — the engines Playwright 1.66 ships — report. `all` clears the properties they gained, `line-clamp` among them. `animation: auto` is still reported as read differently across engines although the newest three agree: a reader on an older Firefox or Safari still gets another animation, and a value once contested stays contested.
- d140e71: `instance-copied` reports, as an error, a component or hook that copies itself — `{...this}`, `<Row {...this} />`, `const { props, ...rest } = this`, `Object.assign(copy, this)`, `structuredClone(this)`. The copy carries the framework's own fields along with the app's, and with `@ramonda/build` the `@state` field's signal, so a write to the copy renders the original. It reports, the same way, a component or hook that reads or deletes its own properties — `JSON.stringify(this)`, `for…in this`, `delete this.field`, `this.hasOwnProperty`, `this.propertyIsEnumerable`, and over `this` `Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `getOwnPropertyDescriptors`, `getOwnPropertySymbols`, `getOwnPropertyDescriptor`, `hasOwn`, `Reflect.ownKeys`, `getOwnPropertyDescriptor`, `deleteProperty`, `Object.defineProperty`, `defineProperties`, `Reflect.defineProperty`, with or without a type around `this`, and for `JSON.stringify` and `structuredClone` with `this` inside an array or object literal given to them: with the build a `@state` field is not one of the instance's own properties and with the decorator it is, so each answers differently between the two. One that names a single property — `delete this.timer`, `Object.hasOwn(this, "timer")`, `Object.defineProperty(this, "timer", …)` — is reported when the name is a `@state` field of the class or a class it extends, or is not written as a literal; on a plain field it answers the same both ways. Naming the fields, `{ items: this.items }`, reads the same with the build and without. A hook the component holds in a field, `this.form`, and a `const` written in the class that holds an instance, `const self = this`, count as the instance. One held in a `let`, a parameter, props or another module, or handed to another function, is not reported: that needs the value's type.
  
  `@ramonda/build`'s esbuild plugin hands its compile step to `@ramonda/css` with its own `stateModules`, so a file with a style block reads the same `@state` modules as one without.
- 927626a: Under esbuild, a file holding a `@@( … )` style block is JSX-compiled. esbuild hands each file to one
  `onLoad`: the compiler cannot read a block and passed the file on, and `@ramonda/css`'s plugin then
  loaded it as plain JSX, in either plugin order. The build plugin now offers its compile step on its
  plugin object, and the css plugin runs it on the code it produced. Neither package depends on the other.
- 928f536: Patterns that took the square of their input's length now take linear time: JSX text trimming in the build; in the CSS checker the `!important` strip, a selector read, the number in a `@@property` or `@@keyframes` value, the module specifier a config proof reads, and the formatter's search for a block it put back. A long line of `/` no longer slows `ramonda-check` on a file. Nothing they report or produce changes.

## 0.5.0

### Minor Changes

- 1a9f8d9: Beside each template it compiles, `@ramonda/build` writes the code that puts that template's values on the page:
  each element with a hole found by its place in the template, and each hole written by what it is — a class, an
  attribute, a listener, a text, children — as the compiler knew it from the name and the tag. A block built that
  way is updated by the same code, and nothing is read from the template's description on either pass. A field, a
  media element, and an element with a `ref`, a `style` or a name kept in a property are written through the
  attribute diff, as before. A block a hydration adopted is updated from the description.
  
  `@ramonda/core`'s `jsx-runtime` and `jsx-dev-runtime` export what that code calls: `__attr`, `__on`, `__text`,
  `__retext`, `__children`, `__rechildren`, `__ruled` and `__reruled`.
  
  A listener written this way is added before the one it replaces is taken off, so a value the DOM refuses leaves
  the old listener in place until an update hands one the DOM accepts.
  
  Measured with js-framework-benchmark (Ryzen 5 2500U, Chrome; the median of three runs of fifteen), script, with
  the code the compiler writes: create 1,000 rows written as a method 26.4 → 18.4 ms, as components 58.7 → 50.4 ms;
  create 10,000 rows 205.2 → 156.3 ms; append 1,000 rows 32.5 → 26.3 ms; memory after creating 1,000 rows
  3.53 → 3.14 MB. The benchmark's bundle grows by 1.7 KB minified, 0.4 KB compressed.
- b35ac67: JSX is compiled at build time
  
  `ramonda()` — both the Vite and the esbuild plugin — now compiles each JSX tree of host elements into a
  template, built once, and the values of its holes, which is all a render computes again. An element's
  plain attributes go into the template; every attribute with a rule (a field's `value`, a listener, a
  `ref`, a `style`, a boolean attribute), an element's `{…}` child and children that mix text, values and
  components are holes, written by the same rules as before. Components, fragments, spreads, namespaced
  tags and attributes, a `class` or `children` attribute, a `key` below a tree's root, an element that writes
  one attribute twice, a `__proto__` attribute, a `<this>` tag, text holding U+0085 or U+200B, and text or an
  attribute with an `&` are left to the JSX transform as they were, and a host
  element inside them is compiled on its own. Every expression keeps its place in the source, so a stack
  trace or a breakpoint inside a handler written in JSX points at the line it was written on. In a development build each template also says where its elements
  were written, so RMD020 names the file, line and column of a compiled element as it does any other. `ramonda({ compile: false })` builds the app the way it was built before.
  
  On Vite, `ramonda()` returns two plugins — its settings, and the compiler, `ramonda:compile`, which
  compiles the source Vite read, inside `server.fs.allow`, after `@ramonda/css`'s transform and before the
  JSX transform. `plugins: [ramonda()]`
  holds both. In development compiled modules import from `@ramonda/core/jsx-dev-runtime`, as the JSX transform's
  own output does, so the dev server has pre-bundled what they need before the first page. Each JSX tree is its own template, so two branches of a condition are two elements, and
  switching builds the other — one element with a changing attribute stays the same element. An element written where the module is evaluated — an icon kept in a constant — is made there,
  with calls a bundler may leave out, so one that nothing imports is not in the bundle.

## 0.4.0

### Minor Changes

- 7fc5826: **`ramonda()` works on Vite 8.** Vite 8 transforms with Oxc, and Oxc cannot lower a TC39 decorator
  for any target — measured on 8.3.4, a build with the plugin was green and emitted `@Host("div")
class …`, which no engine parses. On Vite 8 the plugin now gives Oxc the JSX settings and lowers the
  decorators itself, running esbuild over each of the app's modules after Oxc. On Vite 7 nothing
  changes. `oxc: false`, and an `oxc.jsx` that is not Ramonda's, are refused the way their esbuild
  spellings are. `esbuild` is a dependency now, because Vite 8 no longer brings it.

## 0.3.2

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

## 0.3.1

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

## 0.3.0

### Minor Changes

- a7a592a: Environment variables: `RAMONDA_PUBLIC_` reaches the browser, everything else stays on the server.

  An app configures none of it. The Vite plugin sets `envPrefix`, the esbuild half emits the `define`
  entries, and the convention lives in one place — which is what `@ramonda/build` is for.

  **Only the public half carries a prefix.** The prefix IS the decision to publish, so it has to be visible
  in the name; a secret must never be one keystroke in a `.env` away from shipping. The server half is left
  alone because `DATABASE_URL` comes from the host — Docker, Fly, a CI secret — and the app does not get to
  rename it. Read the server side with `process.env.WHATEVER`, and the public side with
  `import.meta.env.RAMONDA_PUBLIC_WHATEVER`.

  **Three measurements decided the shape, and two of them contradicted the plan.**

  - Vite's `envPrefix: "RAMONDA_PUBLIC_"` inlines the public value as a literal and leaves a non-public
    `RAMONDA_*` as `void 0`, with the value nowhere in the output. **But `envPrefix` REPLACES Vite's default
    rather than adding to it**, so `VITE_*` stops being exposed — in `build` and in `dev`. That is kept, not
    worked around: one convention is the point, and the app finds out from the build.
  - **esbuild leaves an undefined `import.meta.env.X` as a live reference and creates no `import.meta.env`,
    so the read throws in a browser.** So the esbuild half defines the object as the floor _and_ each public
    name for literal inlining. The floor object is the trap in the whole feature — `JSON.stringify(process.env)`
    there would ship every secret the build machine had, so only `publicEnv()` may go in, and a test asserts
    the secret's value is absent under either shape.
  - **No leak through the SSR dev server.** Vite injects `import.meta.env` with only the prefixed names plus
    its own `BASE_URL/DEV/MODE/PROD/SSR`.

  **What the review of this branch caught, and the first one was a real bug.** `envDefines`'s floor object
  held only the public names, so `import.meta.env.DEV/PROD/MODE/SSR/BASE_URL` compiled to `undefined` in every
  esbuild build — and `@ramonda/query` and `@ramonda/form` both document `if (import.meta.env.DEV) { void
import("…/devtools") }` as the one line an app writes. Measured: that guard became `if (undefined)` and the
  panel never loaded, in exactly the arrangement the SSR template uses (Vite in dev, esbuild in production).
  The floor now carries all five, each from something the build already said rather than a guess: `MODE` from
  `NODE_ENV`, `DEV`/`PROD` derived from it so they cannot disagree, `SSR` asked of the caller because only the
  caller knows (the plugin reads `platform === "node"`), and `BASE_URL` as `/`. All five are overridable.

  The review also found that `server-env-in-shared-code` reported a helper reached only from a server-only
  lifecycle — the shape its own advice recommends once the read is factored out, at error severity, with no
  `ramonda-check-ignore` available to class rules. A helper is now excused when EVERY reference to it in the
  class sits in an already-excused member, iterated to a fixed point so a helper may call a helper; a helper
  also called from `render()` is still reported, because an excuse has to hold for every caller. And
  `process.env` is now asked of `context.resolve`, so a file that SHIMS `process` for browser code is left
  alone — the shim is the fix, and `browser-url` draws the same distinction.

  **Verified end to end in a real app build, not only per piece.** `apps/playground-ssr` builds with esbuild
  through both `ramondaOptions` and the plugin; with `RAMONDA_PUBLIC_SMOKE` and `RAMONDA_SMOKE_SECRET` both
  set, the client bundle carries the public value (2 occurrences), carries **no trace of the secret**, and
  has **zero live `import.meta.env.NAME` reads** left — so nothing is waiting to throw in a browser. That app
  writes its own `define` after the spread, and the env entries survive because it also installs the plugin,
  which merges after the options are assembled. It is the case `ramondaDefine` exists for, seen from the
  other side.

  **`ramondaDefine` is a function, not a key on `ramondaOptions`, and that is a deliberate shape.** A spread
  cannot refuse anything: a build writing its own `define` after the spread — which every build does, because
  `__DEV__` lives there — would silently drop the env entries. A key that is lost by writing the obvious thing
  is worse than no key. The plugin form needs none of this; it merges after the options are assembled.

  **`envPrefix` set by the app is REFUSED, not merged**, in `config` and again in `configResolved` — because
  Vite merges a plugin's config over the app's, so quietly returning that key would expose a different set of
  variables than the app asked for, which is the one mistake here that cannot be walked back.

  **And a rule that catches the migration, because the migration is where this bites.**
  `unexposed-env-read` reports `import.meta.env.NAME` for any name nothing exposes — a `VITE_*` left over
  from before, a name with no prefix, or `RAMONDA_` without `PUBLIC`, which is the one that most reads as if
  it should already work. It suggests the name to use, stripping the old prefix rather than nesting it.

  And `server-env-in-shared-code` closes the other direction: `process.env` read from a member the browser
  also runs. `process` does not exist there, so it is a `ReferenceError` on the page rather than an
  `undefined` — and a dev server may shim enough of `process` to hide it until the production bundle. The
  asymmetry with `client-only-request-read`, which asks the opposite question of the same decorators, is that
  **"not marked" means "the browser gets here"**: `render()` runs on both sides, so does a field initialiser,
  and `@created`/`@mounted`/`@destroyed` default to `shared`. Only `{ env: "server" }` excuses a member — and
  a bare `@created()` is the easy mistake, because it looks server-ish. A read at module scope is not judged,
  since a server entry legitimately has one and whether a module reaches the client bundle is a question about
  imports. `CLIENT_ONLY_DECORATORS`, `LIFECYCLE_DECORATORS` and the two questions moved to
  `rules/lifecycle-env.ts` now that two rules share them.

  `unexposed-env-read` is a **warning**, not an error, and the reason is a premise it cannot verify: the name
  is never exposed IF the project uses `@ramonda/build`'s Vite plugin. A Ramonda app on plain Vite still
  exposes `VITE_*`, and `needs: "@ramonda/build"` cannot gate it — `needs` is decided from what the program
  imports, and the only file importing that package is `vite.config.ts`, which both scaffolded tsconfigs leave
  out of `include`. So the premise is stated in the message rather than enforced, and the run is not failed
  over it. Within its premise it is one of the few rules here that is genuinely COMPLETE: it asks nothing about where a value came from or whether one was set, only whether the NAME —
  written on the spot — is in the exposed set. That answer does not depend on an environment or a `.env`
  file, so there is no path it has to go quiet for. The exceptions are the bundler's own five names, a
  computed key, and a site carrying `ramonda-check-ignore`. Zero hits across `apps/docs`, both playgrounds,
  form and query — and zero for `server-env-in-shared-code` across the same six.

  New: `PUBLIC_ENV_PREFIX` and `publicEnv(env)` from the main entry, `ramondaDefine(own?)` from
  `@ramonda/build/esbuild`. The `create-ramonda` SSR template's build script now calls `ramondaDefine`.
  Documented on `/reference/build`, including how to type the names your app reads so a typo fails the build.

## 0.2.1

### Patch Changes

- fbfdfab: The README's docs link pointed at `/reference/check`, which is a different package. `@ramonda/build`
  now has a reference page of its own — what it sets, both adapters, what it refuses and why, and the
  escape hatch for a bundler with no adapter here — and the link points at it.

  The package also has a public-surface test now, like the other packages: `settings.ts` exports seven
  names and only two are meant to leave the package, and until now nothing said so.

## 0.2.0

### Minor Changes

- 4f097b8: `ramonda-check-bundle` stops calling a correct build broken, and both packages declare Node 24.

  A `.js` file is a script or a module depending on the nearest `package.json`, and a bundler emits ES
  modules into `dist` whatever that file declares — so `"type": "commonjs"` beside ESM output is an
  ordinary arrangement. Read as a script, such a bundle "does not parse", and this tool reported it as
  the one fault it exists to find:

  ```
  [check-bundle] 1 of 1 emitted file(s) do not parse:
      SyntaxError: Cannot use import statement outside a module
  If these contain decorators, the build is not running a transform that strips them.
  ```

  Nothing was wrong with the build. The guard failed it anyway, and named the wrong cause while doing
  so. Every project in this repository sets `"type": "module"`, which is the only reason this was
  never seen here.

  A file that fails to parse as a script, **and fails with one of the four messages that mean
  module-only syntax**, is now parsed again as a module. The second parse never runs otherwise, so a
  decorator still fails both ways and no failure is downgraded — there is a test for exactly that,
  because a retry that accepted anything would buy the false pass back at full price.

  **Breaking:** both packages now declare `"engines": { "node": ">=24" }`, matching the repository
  root and `create-ramonda`. `pnpm` refuses an install that violates `engines` rather than warning, so
  this is a floor and not advice.

  The floor is a choice about the future, not a measurement: `node --check` reads ESM in an untyped
  `.js` on 20.19 and on 22.7+, but **not on 22.0 through 22.6**, where module detection had not landed
  yet — a range that is not monotone, so `>=20.19` would have been a wrong description of it. Rather
  than encode that shape, the supported version is the one that will be current by the time anyone
  adopts this. The parse fix stands on its own regardless: `npm` only warns on `engines`, so the floor
  alone would have left the false accusation reachable.

## 0.1.0

### Minor Changes

- e2e1943: New package: `@ramonda/build`, which owns the transform settings so an app names none of them.

  Three settings decide whether a Ramonda app runs — `jsx`, `jsxImportSource` and `target` — and they
  have to agree with each other, with the app's tsconfig, and in every place the app runs a transform.
  `target` is the one nobody would guess: `@state` and the rest are TC39 decorators, no engine can
  parse them, and esbuild compiles them away for every target except `esnext`, which is its default.
  A build configured wrongly succeeds, warns about nothing, and dies on the first page load.

  ```ts
  // vite.config.ts
  import { ramonda } from "@ramonda/build/vite";
  export default defineConfig({ plugins: [ramonda()] });
  ```

  ```ts
  // an esbuild build of your own
  import { ramondaOptions } from "@ramonda/build/esbuild";
  await build({
    ...ramondaOptions,
    entryPoints: ["src/entry-client.tsx"],
    bundle: true,
  });
  ```

  A `target` that would leave the decorators in is **refused**, not overridden — Vite merges a
  plugin's config over the user's, so this could win silently, and a setting that gets quietly
  reversed is one you cannot reason about. A target that already works is left alone.

  Scaffolded projects take it in both modes: the SPA config and the SSR dev server use the Vite
  plugin, and the SSR production build is now `scripts/build.mjs` spreading `ramondaOptions` in place
  of the `build:client` / `build:server` command lines, which had the three flags written out twice.
