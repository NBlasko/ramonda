---
title: Checking your app
description: ramonda-check reads your source and proves what a running page would not tell you; ramonda-check-bundle reads what your build emitted.
section: Reference
order: 113
---

# Checking your app

A context that has no provider above it does not crash. The consumer falls back to the default, the
page renders, and someone reads a number that was never real. The framework reports it
([`RMD003`](/reference/diagnostics/rmd003)) — but only once that component actually mounts.

That is the gap. A panel behind a condition nobody clicked, a page in a chunk nobody opened: the
fault ships, and nothing has said a word. The commonest way to get there is a **reorder** — the
provider moves up or down a level, the consumer stays where it was, and everything still looks
fine.

`@ramonda/check` closes it from the other side: it reads your source and **proves** the provider is
above the consumer, before anything runs.

```install
-D @ramonda/check
```

```jsonc
// package.json — the source before the bundler, the output after it
"scripts": {
  "build": "ramonda-check && vite build && ramonda-check-bundle dist"
}
```

A scaffolded project (`npm create ramonda`) already has all of this. The package installs two
commands: `ramonda-check`, which reads your **source** and is what most of this page is about, and
[`ramonda-check-bundle`](#the-bundle-that-did-not-parse), which reads what your build **emitted**.

## What it looks like

```
$ ramonda-check

[ramonda-check] 2 consumer(s) with no provider above them:

  src/pages/Account.tsx:14:9
    <Account> consumes "Session" — nothing provides it on this path:
    App → Layout → Account

Mount the matching Provider on a component above it — a context reaches only the providing
component and its descendants.
```

It names the file, the line, and **the path** — which is the part that tells you where the provider
has to go.

When everything is connected it says so and exits zero:

```
[ramonda-check] 68 components, 4 contexts, 1 root(s) — every consumer has a provider above it.
```

## What it can see

It starts from each `bootstrap(<App />)` / `hydrateRoot(<App />)` and walks down, carrying the set
of contexts provided so far. It follows:

- **JSX** in your components — including children: `<Shell><Reader /></Shell>` puts `Reader` under
  `Shell`, because `Shell` is what decides where its children mount. A provider on `Shell` covers
  them.
- **[`list()`](/lists)** — `list(each, (item) => <Row key={item.id} item={item} />)` renders `Row` where the list sits.
- **[Route tables](/routing)** — the views in `createRoutes` hang under the `<RouteOutlet>` that
  renders them, which is also what publishes the matched params.
- **Contexts a hook carries** — `this.use(Router)` provides the route context because `Router`
  itself provides it. A hook built out of hooks resolves too.

## What it stays quiet about — on purpose

**It reports only what it can prove.** If it cannot resolve something — a component picked out of a
variable or a registry, a hook chosen at runtime — it goes quiet for that path rather than guess.

That is what makes it safe to put in a build. A checker that cries wolf gets removed; this one's
reports are real broken paths, never maybes. The cost is honest: a fully dynamic composition is not
checked, and neither is context that reaches a component only through a third-party hook's internals.

It also honours [`optional`](/composition/context#when-the-default-is-a-real-answer): a context whose
author declared its default a real answer is never reported here either. The two checks agree on
purpose — a build that fails on what the app is documented to do is worse than no check at all.

## The two checks, and where each one bites

They are not alternatives — each catches what the other cannot.

| | when it speaks | catches |
|---|---|---|
| `ramonda-check` | before the app runs | every path it can prove, exercised or not |
| [`RMD003`](/reference/diagnostics/rmd003) | when the component **mounts** | dynamic composition the checker cannot resolve |

The static one is the only one that can speak about a branch nobody has opened yet. The runtime one
is the only one that sees a tree assembled at runtime.

## The command line

`ramonda-check [tsconfig.json] [options]` checks the project the tsconfig describes, or
`./tsconfig.json`. A project from `create-ramonda` runs it first in `build`.

| Option | |
|---|---|
| `--graph <file>` | Also writes the composition graph the checks are computed from, as JSON. [Seeing the graph](#seeing-the-graph) |
| `--graph-html <file>` | The same graph as one self-contained page. |
| `--diff <graph.json>` | Compares this run against a graph written earlier. [What a change moved](#what-loads-when-and-what-a-change-moved) |
| `--split` | Says what the browser loads first, and what each lazily loaded piece brings. [What loads when](#what-loads-when) |
| `--fix` | Writes the fixes that have exactly one answer. Everything that needs a person is still reported. |
| `--dry-run` | With `--fix`: says what it would write, and writes nothing. |
| `--certify` | Prints what a package can and cannot claim about the graph it ships, and which of its components read the browser in their first render. [A package of components](/publishing) |
| `--json` | Prints the findings as one JSON object on stdout, for a program to read. [Reading the result from a program](#reading-the-result-from-a-program) |
| `--modules` | Also weighs each module: its files, lines, and share of the type check. [Modules](/modules#how-much-a-module-weighs) |
| `--help`, `-h` | Prints the options and exits. |
| `--version`, `-v` | Prints the version and exits. |

An option's file follows it after a space — `--graph g.json`, not `--graph=g.json`. One tsconfig per
run — or the folder holding it — each option once, and `--dry-run` only with `--fix`; anything else on
the line is refused rather than ignored. The graph is never written over the tsconfig, over the graph
`--diff` reads, or over the page `--graph-html` writes, however the file is named.

It exits with **0** when there is nothing to report — `--split` and `--diff` describe and never fail
a run — **1** when a rule found something, and **2** when the command line or the project cannot be
read — TypeScript 7 among them, which has no API to read it with.

### The docs for this version, offline

`ramonda-check explain <code|rule>` prints the page for a diagnostic code — `RMD020`, in any case — or
for one of the rules here, `unknown-hook-option`. `ramonda-check docs <page>` prints any page by its
path — `forms/fields`, or its address on this site — and with no page, the list of every one.

They read the docs as text that `@ramonda/check` carries, packed when this version was released, so
they answer for the version installed, with no network: this site describes only the latest release.
A slip is answered with the closest code, rule or page. Where a project is named `docs` or `explain` —
a folder holding a `tsconfig.json`, as it was read before these commands — the word is still that
project; an ordinary `docs/` folder does not count. An install without the docs — a build from
the repository — says so, names the page on this site, and exits with 2.

`ramonda-check-bundle <dir-or-file> [...]` parses every `.js`, `.mjs` and `.cjs` file under the paths
given, and exits with **1** if one does not parse — see [the bundle that did not
parse](#the-bundle-that-did-not-parse). It exits with **2** when there is nothing to check: no path,
one that cannot be read, or no JavaScript in it. It takes `--help`, `--version` and `--json` too.

### Reading the result from a program

`--json` prints the run as one object on stdout and nothing else there, with the same exit code. It is
for a program — a coding agent above all — that would otherwise read the prose:

```json
{
  "tool": "ramonda-check",
  "version": "0.16.0",
  "ok": false,
  "findings": [
    {
      "code": "unknown-hook-option",
      "severity": "error",
      "file": "/app/src/Players.tsx",
      "line": 5,
      "column": 46,
      "message": "<Players> gives Head `robots`, and Head has no such option. It takes `description`, `dir`, `lang`, `link`, `meta`, `title`.",
      "data": {
        "component": "Players",
        "hook": "Head",
        "option": "robots",
        "takes": ["description", "dir", "lang", "link", "meta", "title"],
        "file": "/app/src/Players.tsx",
        "line": 5,
        "column": 46
      }
    }
  ],
  "notes": []
}
```

- `code` is the rule's id, or for a fault the graph answers, the name of that check:
  `missing-provider`, `unresolved-component`, `unreachable-declaration`, `unreachable-route-table`,
  `params-off-route`, `keys-off-route`, `link-to-a-conditional-route`, `second-provider`, `render-cycle`,
  `class-as-child`, `ignore-that-silences-nothing`, and the module boundaries — `private-file-of-another-module`,
  `module-imports-the-app`, `modules-in-a-cycle`, `file-in-no-module`.
- `message` is what the text run prints for the finding; `data` is everything the finding records.
- `ok` is `false` exactly when the run exits 1. `ignored` lists every `ramonda-check-ignore` with its
  reason, and `counts` what the run read.
- `modules`, with `--modules` only: one row per module and one for the app, heaviest first — `name`,
  `files`, `lines`, `check` (the share, in %), `types` and `instantiations` (what the share is counted
  from), `imports` and `importedBy`. An empty list when the project has no `src/modules/`.

`ramonda-check-bundle --json` prints the same shape, one `unparseable-bundle` finding per file that does
not parse, and so does [`ramonda-css --json`](/style-blocks/tooling#reading-the-result-from-a-program).
`--json` reports a plain run: with `--fix`, `--split`, `--diff` or `--certify` it is refused, since
those have no JSON form. A command line that cannot be read still answers in words, with exit code 2.

## Everything it reports

The provider check is what the tool exists for, but it is not the only thing the walk can see —
once the graph is built, several other questions are free to ask.

### What the graph itself answers

These come from the composition graph rather than from any one file, and every one of them fails
the run.

| | reported when |
|---|---|
| A consumer with no provider above it | the whole reason above |
| A place naming a component that cannot be followed | resolution failed and no reason was written beside it |
| A declaration no root reaches | nothing mounts it, from any entry point |
| A route table whose views can never appear | the table is built but its outlet is unreachable |
| A second provider for a context that allows one | two providers sit on one path, and the context was created with [`single: true`](/composition/context#when-two-of-them-conflict) — which says a second one is a conflict rather than a narrower scope |
| A ring of mounts that nothing can skip | A mounts B mounts A, with no lazy boundary to break it |
| A `params()` read claiming a key the routing does not supply | `params<{ teamId: string }>()`, a plain destructuring, or `params().teamId` under a route with no `:teamId` — see [reading the URL](/routing/params#params-is-judged-by-the-keys-it-names) |
| A component named among children | `{Panel}` where `<Panel />` was meant — also [`RMD052`](/reference/diagnostics/rmd052) |

### The rules

Each of these is one file in the checker, and each answers for itself: its id is the key in
`findings`, and it is the name the command prints. The table below is **generated from the rules**,
so a rule cannot be added without appearing here.

[rules:start]: # "generated by scripts/build-rule-tables.mjs — edit the rule, not this"

**Every one of them fails the run.** 107 rules.

| rule | reported when |
|---|---|
| [`fresh-array-to-list`](/rules/fresh-array-to-list) | `list()` is handed an array built on every render — a literal, `.filter()`, `.map()`, `?? []` — also [`RMD020`](/reference/diagnostics/rmd020) |
| [`props-written-by-the-receiver`](/rules/props-written-by-the-receiver) | a component or hook assigns to its own `props` — the write throws in every build, and the value belonged to whoever rendered the element — also [`RMD004`](/reference/diagnostics/rmd004), [`RMD015`](/reference/diagnostics/rmd015) |
| [`compute-takes-no-arguments`](/rules/compute-takes-no-arguments) | a `@compute` declares a parameter, and its cache is keyed by nothing so the argument is ignored |
| [`state-field-the-build-cannot-write`](/rules/state-field-the-build-cannot-write) | `@state` decorates a `#private` field, a field with a computed name, or a `static` field |
| [`state-hidden-by-a-subclass`](/rules/state-hidden-by-a-subclass) | a subclass declares a member — a field, a parameter property, a getter, a method, a second `@state` — named as a `@state` field it inherits |
| [`instance-copied`](/rules/instance-copied) | a component or hook copies itself or a hook it holds — `{...this}`, `<Row {...this.form} />`, `const { props, ...rest } = this`, `Object.assign(…, this)`, `structuredClone(this)` — or reads, deletes or defines their own properties: `JSON.stringify(this)`, `Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `getOwnPropertyDescriptors`, `getOwnPropertySymbols`, `getOwnPropertyDescriptor`, `hasOwn` and `Reflect.ownKeys`, `getOwnPropertyDescriptor`, `deleteProperty` over `this`, `this.hasOwnProperty`, `this.propertyIsEnumerable`, `Object.defineProperty`, `defineProperties`, `Reflect.defineProperty`, `for…in this`, `delete this.field`; for `JSON.stringify` and `structuredClone`, also `this` inside an array or object literal given to them; one that names a single property, only when the name is a `@state` field or not a literal |
| [`props-read-as-a-whole`](/rules/props-read-as-a-whole) | a component or hook spreads its props or asks for all of them, which gives nothing: `<div {...this.props}>`, `const { tone, ...rest } = this.props`, `Object.assign(…, this.props)`, `Object.keys`, `values`, `entries`, `JSON.stringify(this.props)`, `for…in this.props`, `"title" in this.props` |
| [`markup-helper-in-render`](/rules/markup-helper-in-render) | a function that returns markup is built inside `render()` and only called there, where a method would be |
| [`async-render`](/rules/async-render) | `render()` is `async`, so it returns a promise where the diff expects markup — also [`RMD060`](/reference/diagnostics/rmd060) |
| [`state-written-while-rendering`](/rules/state-written-while-rendering) | a state write is reached from `render()` or a `@compute` — directly, through a helper it calls, three files away, or in a function handed as a prop to a component that calls it in its own — also [`RMD001`](/reference/diagnostics/rmd001), [`RMD018`](/reference/diagnostics/rmd018) |
| [`state-mutated-in-place`](/rules/state-mutated-in-place) | a `@state` array or object is changed in place — `this.items.push(…)`, `this.user.name = …` — so the signal never fires — also [`RMD005`](/reference/diagnostics/rmd005), [`RMD048`](/reference/diagnostics/rmd048) |
| [`decorator-that-adds-nothing`](/rules/decorator-that-adds-nothing) | two decorators on one member give it the same thing — `@persist` beside `@state`, or one written twice — also [`RMD050`](/reference/diagnostics/rmd050) |
| [`unkeyable-memoized-argument`](/rules/unkeyable-memoized-argument) | a `@memoized` is called with — or declared to take — something a cache key cannot hold: a key holds a string, a number or a boolean — also [`RMD047`](/reference/diagnostics/rmd047) |
| [`clock-read-while-rendering`](/rules/clock-read-while-rendering) | `Date.now()`, `new Date()` or `Math.random()` is reached from a render, by any path, a function handed as a prop to a component that calls it in its own among them; or read in a hook's props callback — a random read always, a clock where the callback uses its owner or its props in any way, as any use may read a signal, or the project renders on a server — also [`RMD021`](/reference/diagnostics/rmd021) |
| [`browser-read-in-the-first-render`](/rules/browser-read-in-the-first-render) | `localStorage`, `window.innerWidth`, `matchMedia`, `navigator.language` or another thing only a browser knows is read by code the first render surely runs, on no branch, a function handed as a prop to a component that surely calls it among it, in a project that renders on a server, where the read throws there — in a field, a render, or a `@created` or `@mounted` with no `env` — or the first render shows what it answers — also [`RMD007`](/reference/diagnostics/rmd007) |
| [`ref-built-where-it-cannot-be-kept`](/rules/ref-built-where-it-cannot-be-kept) | `createRef()` is called from a render, a `@compute`, a `@memoized` member a render calls, a function handed as a prop to a component that calls it in its render, or a hook's props callback — so it answers a new identity every pass, the child re-renders for a `ref` that only looks changed, and nothing can read `current` — also [`RMD061`](/reference/diagnostics/rmd061) |
| [`cached-read-of-a-plain-field`](/rules/cached-read-of-a-plain-field) | a `@compute` or a hook's props callback reads an ordinary field written after the first render, or a `let` written inside a function, so the cached value goes stale — also [`RMD027`](/reference/diagnostics/rmd027) |
| [`method-written-over`](/rules/method-written-over) | a component or hook assigns to one of its own methods, which a cached reader never sees |
| [`hook-used-outside-a-field`](/rules/hook-used-outside-a-field) | a component or hook calls `this.use()` anywhere but as a field's whole initializer — in a method, a lifecycle, the constructor, a callback, behind a condition or in a loop — also [`RMD063`](/reference/diagnostics/rmd063) |
| [`arrow-fields`](/rules/arrow-fields) | a class field holds a function literal, so every instance builds a fresh one and props comparison can never match |
| [`browser-url`](/rules/browser-url) | a component reads `window.location` in a project whose router already holds the answer |
| [`dom-writes`](/rules/dom-writes) | a component writes the document — `document.body.classList.add(…)` and its family — where `render()` could have said it |
| [`field-set-by-an-event`](/rules/field-set-by-an-event) | a component's commit work — `@mounted`, `@updated`, `render()` and the rest — sends a field an edit: dispatches `input` or `change`, clicks a checkbox, or writes its `value`, where state says what it shows — also [`RMD062`](/reference/diagnostics/rmd062) |
| [`duplicate-decorators`](/rules/duplicate-decorators) | a single-use decorator is written twice: `@catchError` or `@StableProps` — also [`RMD032`](/reference/diagnostics/rmd032), [`RMD046`](/reference/diagnostics/rmd046), [`RMD050`](/reference/diagnostics/rmd050) |
| [`unwatched-fields`](/rules/unwatched-fields) | a component reads a form field it does not watch, so it hears every change in the form or none |
| [`watch-of-a-prop-that-is-not-there`](/rules/watch-of-a-prop-that-is-not-there) | a `@watchProp` selector names something the component's props type does not declare, so the method never runs |
| [`persist-of-a-lossy-value`](/rules/persist-of-a-lossy-value) | a `@persist` field holds a `Map`, a `Set`, a `Date`, a function or a class instance, none of which JSON carries — also [`RMD033`](/reference/diagnostics/rmd033) |
| [`unserializable-state`](/rules/unserializable-state) | a `@state` field holds a `Map`, a `Set`, a `Date`, a function or a class instance, and the project renders on a server — also [`RMD019`](/reference/diagnostics/rmd019), [`RMD033`](/reference/diagnostics/rmd033) |
| [`interval-with-no-cleanup`](/rules/interval-with-no-cleanup) | a component starts a raw `setInterval` whose id nothing ever clears, so it keeps firing after unmount — also [`RMD006`](/reference/diagnostics/rmd006) |
| [`listener-added-by-hand`](/rules/listener-added-by-hand) | a component adds a `window` or `document` listener by hand, where `@onWindow` or `@onDocument` would do it — or, inside `if (__DEV__)` where a decorator cannot be used, adds one that nothing ever removes |
| [`late-request-read`](/rules/late-request-read) | `requestContext()` is read below an `await`, after the request it names is gone — also [`RMD053`](/reference/diagnostics/rmd053) |
| [`head-tags-collide`](/rules/head-tags-collide) | two tags in one `Head` resolve to the same identity, so only the second is written |
| [`unguarded-async-lifecycle`](/rules/unguarded-async-lifecycle) | an `async` lifecycle awaits something with no `try` or `.catch` to handle a failure — also [`RMD059`](/reference/diagnostics/rmd059) |
| [`context-consumed-above-its-provider`](/rules/context-consumed-above-its-provider) | a component consumes a context on a line above the Provider that publishes it, so the consumer reads an ancestor's value — also [`RMD057`](/reference/diagnostics/rmd057) |
| [`client-only-request-read`](/rules/client-only-request-read) | a `requestContext()` read is on a path that only runs in the browser, where the value it names is never available — also [`RMD025`](/reference/diagnostics/rmd025) |
| [`one-provider-per-component`](/rules/one-provider-per-component) | one component mounts two Providers of the same context, which core refuses at runtime — also [`RMD056`](/reference/diagnostics/rmd056) |
| [`server-env-in-shared-code`](/rules/server-env-in-shared-code) | `process.env` is read from a member the browser also runs, where `process` does not exist |
| [`fresh-object-in-hook-props`](/rules/fresh-object-in-hook-props) | a hook — a context Provider above all — is handed an object or array built inside its props callback, where the callback also uses its owner or its props — any use, as any may read something reactive — so the value is rebuilt and every consumer of that key wakes with contents that did not change — also [`RMD022`](/reference/diagnostics/rmd022) |
| [`function-built-in-hook-props`](/rules/function-built-in-hook-props) | a hook is handed a function built inside its props callback, where the callback also uses its owner or its props — any use, as any may read something reactive — so the prop is a new function every time it runs — also [`RMD022`](/reference/diagnostics/rmd022) |
| [`dynamic-shape-in-hook-props`](/rules/dynamic-shape-in-hook-props) | a hook's props callback uses the owner other than as `self.member`, `self[key]` or the source of a destructure with named keys, or uses `arguments`, `super`, a computed key in a destructure of the owner, a class written there, a getter or setter in an object written there (but a getter at the top of the props), or `this` or `super` in the getter at the top of the props — shapes that hide which members it reads or what runs, each with a plain way to write it |
| [`field-read-before-it-is-declared`](/rules/field-read-before-it-is-declared) | a hook's props callback reads a field declared below the `use`, which is not set yet when the callback first runs — a bare TypeError at mount for a hook, `undefined` for good for a plain field |
| [`fresh-value-from-a-watch-selector`](/rules/fresh-value-from-a-watch-selector) | a `@watchProp` selector builds the value it returns — an object or an array — so `Object.is` can never match it and the watcher fires on every props change with nothing changed |
| [`unknown-hook-option`](/rules/unknown-hook-option) | a hook's props callback names an option the hook does not take — a typo, or a name from another library — which the hook never reads and the type check lets through |
| [`unsplittable-import`](/rules/unsplittable-import) | a dynamic import's path is neither a literal nor a template a bundler can read, so no chunk is emitted for it |
| [`reset-the-model-does-not-hear`](/rules/reset-the-model-does-not-hear) | a reset button's form holds a field with a `value` or content that cannot be read, the button is in no `<form>` of the same render, or `.reset()` is the browser's |
| [`unexposed-env-read`](/rules/unexposed-env-read) | `import.meta.env` is read for a name `@ramonda/build` does not expose, so the value reads `undefined` |
| [`row-reads-a-plain-field`](/rules/row-reads-a-plain-field) | a `list()` row callback puts a field nothing can track into the markup, so a reused row keeps the old value |
| [`row-compares-a-shared-value`](/rules/row-compares-a-shared-value) | a `list()` row compares its key with one value of the component, and reads that value no other way, so every row runs again when that value changes — `Active` runs the two whose answer changed |
| [`component-without-a-name`](/rules/component-without-a-name) | a component or a hook is written as a class expression (`const Card = class extends Component`) or as an `export default class` with no name, which no rule about a class can read |
| [`dev-guard-as-an-expression`](/rules/dev-guard-as-an-expression) | a `__DEV__` guard is written as `&&` or `?:` where an `if` would do the same thing |
| [`lens-path-through-a-gap`](/rules/lens-path-through-a-gap) | a `focusOn` write walks through a hop the types say may be `null` or `undefined`, which only the LAST hop creates — also [`RML001`](/reference/diagnostics/rml001) |
| [`duplicate-key-among-siblings`](/rules/duplicate-key-among-siblings) | two children written side by side claim the same literal `key` — also [`RMD002`](/reference/diagnostics/rmd002) |
| [`row-without-a-key`](/rules/row-without-a-key) | a row built by `map` or by `list()` has no `key` — also [`RMD023`](/reference/diagnostics/rmd023), [`RMD067`](/reference/diagnostics/rmd067) |
| [`index-as-key`](/rules/index-as-key) | a row's `key` is built from the `.map` index and nothing else, which is the identity the diff already had — also [`RMD023`](/reference/diagnostics/rmd023) |
| [`class-instead-of-classname`](/rules/class-instead-of-classname) | an element carries `class` where Ramonda reads `className` — also [`RMD039`](/reference/diagnostics/rmd039) |
| [`tag-needs-its-parent`](/rules/tag-needs-its-parent) | a tag is written outside the parent it requires — `<tr>` with no table above it, `<option>` with no select; `<tr>` straight in a `<table>`, where a server surely sends it — also [`RMD028`](/reference/diagnostics/rmd028) |
| [`parent-with-a-foreign-child`](/rules/parent-with-a-foreign-child) | a container whose children are fixed by the content model holds a tag that is not one of them — also [`RMD028`](/reference/diagnostics/rmd028) |
| [`interactive-inside-interactive`](/rules/interactive-inside-interactive) | an interactive element is nested inside another of the same kind: a link in a link, a button in a button, a form in a form |
| [`unnamed-image`](/rules/unnamed-image) | an `img`, `area`, image `input` or empty `object` has no `alt`, `aria-label`, `aria-labelledby` or `title` |
| [`unknown-aria-attribute`](/rules/unknown-aria-attribute) | an `aria-*` attribute is not a name the ARIA specification has |
| [`unknown-role`](/rules/unknown-role) | a `role` names nothing, or names an abstract role that markup may not use |
| [`role-missing-required-aria`](/rules/role-missing-required-aria) | an explicit `role` is written without the `aria-*` its specification requires |
| [`role-takes-no-name`](/rules/role-takes-no-name) | an `aria-label` or `aria-labelledby` is written on a role the specification forbids naming |
| [`region-with-no-name`](/rules/region-with-no-name) | `role="region"` is written with no `aria-label`, `aria-labelledby` or `title`, so it is not a landmark at all |
| [`false-on-a-boolean-attribute`](/rules/false-on-a-boolean-attribute) | a boolean attribute is written `"false"`, which turns it ON because the parser reads only that it is there — also [`RMD029`](/reference/diagnostics/rmd029) |
| [`misspelled-element-property`](/rules/misspelled-element-property) | a name is written in the wrong case for element state that lives only in a property, so it is written as an attribute nothing reads |
| [`half-built-keyboard-path`](/rules/half-built-keyboard-path) | an element with an interactive `role` and a pointer handler is missing the `tabIndex` or the key handler that would finish it |
| [`element-html-removed`](/rules/element-html-removed) | a tag HTML has removed is written, so nothing defines what it means |
| [`option-that-cannot-choose`](/rules/option-that-cannot-choose) | `selected` is written on an `<option>` inside a `<Select>` that has a `value` or a `defaultValue` (or a spread that may carry one), which sets every option from it instead |
| [`form-value-in-the-wrong-control`](/rules/form-value-in-the-wrong-control) | a number a `@ramonda/form` field shows sits in a control that is not `<input type="number">` or `type="range"`, a day in one that is not `type="date"`, a day and a time in one that is not `type="datetime-local"`, or text in a number control or a checkbox (an input nobody edits, such as `type="hidden"`, keeps any), or any of them in an `<input>` whose `type` cannot be read — or a field's `.inputValue` has a type the check cannot read, or is one no control's `value` shows (a boolean, which a box shows as `checked`) |
| [`field-the-user-cannot-change`](/rules/field-the-user-cannot-change) | a controlled field — a `Select`, a `TextArea` or an `<input>` with a `value` or a `checked` — has no handler of its own that writes the model, a text field has only `onchange`, a text field's value is written as itself, a spread on it cannot be read, its handler is an optional prop, or `value` sits beside `defaultValue` |
| [`aria-value`](/rules/aria-value) | an `aria-*` attribute carries a literal value its specification does not permit |
| [`aria-with-no-subject`](/rules/aria-with-no-subject) | a `role` or an `aria-*` sits on an element with no accessibility tree node to describe |
| [`empty-heading-or-link`](/rules/empty-heading-or-link) | a heading or a link has nothing inside it to announce |
| [`unnamed-frame`](/rules/unnamed-frame) | an `iframe` has no `title` |
| [`positive-tabindex`](/rules/positive-tabindex) | a `tabIndex` is above zero, which reorders the whole document rather than one element |
| [`aria-hidden-on-focusable`](/rules/aria-hidden-on-focusable) | `aria-hidden="true"` is written on an element a keyboard can still focus |
| [`aria-hidden-around-something-focusable`](/rules/aria-hidden-around-something-focusable) | `aria-hidden="true"` wraps something a keyboard can still tab to |
| [`presentation-role-on-focusable`](/rules/presentation-role-on-focusable) | `role="presentation"` is written on an element a keyboard can still focus, where the role is ignored |
| [`aria-state-with-no-role`](/rules/aria-state-with-no-role) | an `aria-*` belonging to a role is written on an element that has no role |
| [`aria-state-the-role-does-not-have`](/rules/aria-state-the-role-does-not-have) | an `aria-*` sits beside a `role` that does not support it, so nothing exposes it |
| [`aria-that-contradicts-the-tag`](/rules/aria-that-contradicts-the-tag) | an `aria-*` is written `false` beside the HTML attribute that says the opposite |
| [`role-that-fights-the-tag`](/rules/role-that-fights-the-tag) | a `role` says the element behaves in a way the tag does not — a link as a button, or a button as a link |
| [`live-region-that-contradicts-its-role`](/rules/live-region-that-contradicts-its-role) | an `aria-live` replaces the politeness the element's role already carries |
| [`autocomplete-that-fills-nothing`](/rules/autocomplete-that-fills-nothing) | an `autocomplete` value names no autofill field, so the browser ignores it entirely |
| [`label-that-names-nothing`](/rules/label-that-names-nothing) | a `<label>` has no `htmlFor` and no control inside it, so it labels nothing |
| [`table-with-no-headers`](/rules/table-with-no-headers) | a `<table>` written out with data rows has no `<th>` anywhere in it |
| [`link-without-a-destination`](/rules/link-without-a-destination) | an `<a>` has no `href`, or one that goes nowhere — empty, `#`, or `javascript:` |
| [`fresh-object-in-props`](/rules/fresh-object-in-props) | a component is handed an object or array built during the render, so it is a new value every time and comparison can never match — lift it to a field or a `@compute`, or declare it on the child with `@StableProps` |
| [`function-built-in-the-markup`](/rules/function-built-in-the-markup) | a function literal is written into a JSX attribute — in the attribute, on one side of a ternary or a `??`, or in a local one line up — so its identity is fresh every render, and the listener is removed and re-added or the child can never compare its prop equal — also [`RMD020`](/reference/diagnostics/rmd020) |
| [`object-among-the-children`](/rules/object-among-the-children) | a plain object is written among an element's children, where the runtime drops it and the page renders without it — also [`RMD037`](/reference/diagnostics/rmd037) |
| [`function-used-as-a-tag`](/rules/function-used-as-a-tag) | a plain function is written in tag position, where it names nothing the framework can construct — and the compiler only refuses the shapes that do not return exactly one element — also [`RMD011`](/reference/diagnostics/rmd011) |
| [`click-with-no-keyboard-path`](/rules/click-with-no-keyboard-path) | a click handler sits on a non-interactive element with no key handler, no `tabIndex`, no `role` and nothing interactive inside it |
| [`access-key`](/rules/access-key) | an `accessKey` is written, which overrides a shortcut the reader's own software may be using |
| [`attribute-that-does-nothing`](/rules/attribute-that-does-nothing) | one of six camelCase names — `httpEquiv`, `acceptCharset`, `defaultValue`, `defaultChecked`, `innerHTML`, `textContent` — reaches the DOM as itself, where no browser reads it; `defaultValue` is where an `<input>`, a `Select` or a `TextArea` starts and `defaultChecked` where an `<input>` does, and reported elsewhere |
| [`media-with-no-captions`](/rules/media-with-no-captions) | a `video` or `audio` element carries no `<track>`, so nothing on the page says what is in it |
| [`duplicate-id`](/rules/duplicate-id) | two elements in one render carry the same literal `id`, and both are always present |
| [`heading-skips-a-level`](/rules/heading-skips-a-level) | a heading is more than one level below the heading before it, both written in the same render |
| [`more-than-one-main`](/rules/more-than-one-main) | one render has more than one `main` landmark, where HTML allows one |
| [`landmarks-that-cannot-be-told-apart`](/rules/landmarks-that-cannot-be-told-apart) | one render has two or more landmarks of the same kind and none of them is named |
| [`installed-component-reads-the-browser`](/rules/installed-component-reads-the-browser) | a component or hook of an installed package stands in the first render, on no branch, in a project that renders on a server, and the package's graph says its own first render surely reads something only a browser knows, such as `window.innerWidth` or `localStorage` — also [`RMD007`](/reference/diagnostics/rmd007) |
| [`lazy-imports-that-collide`](/rules/lazy-imports-that-collide) | two `lazy` functions are written identically but name different modules — the module cache is keyed by the function's source, so one entry has to serve both — also [`RMD049`](/reference/diagnostics/rmd049) |
| [`fragment-link-to-nowhere`](/rules/fragment-link-to-nowhere) | an `href="#name"` points at an id no element in the project carries |
| [`reference-to-an-id-that-is-not-there`](/rules/reference-to-an-id-that-is-not-there) | an `aria-labelledby`, `htmlFor` or other id reference names an id no element in the project carries |
| [`control-with-no-label`](/rules/control-with-no-label) | a form control has no label, no `aria-label`, no `aria-labelledby` and no `title`, so nothing says what it is for |
| [`named-only-by-a-placeholder`](/rules/named-only-by-a-placeholder) | a form control's only name is its `placeholder`, which disappears as soon as anybody types |
| [`form-field-without-what-the-form-needs`](/rules/form-field-without-what-the-form-needs) | a field inside a `@ramonda/form` form is written without `name`, `value`, `oninput`, `onblur` or `aria-invalid`, a component used there is not handed one of them, or the form cannot be recognised |

[rules:end]: #

The declarative answer to the document writes is on its own page:
[reaching the document](/composition/document). A *command* — `scrollIntoView()`, `focus()`,
`getBoundingClientRect()` — has no declarative form and is never reported.

### Every rule fails the run, and how to say "not here"

There is no warning level. A rule reports a fault or it does not, and a reported fault fails the
command — because a warning that never fails anything is read once and then not read at all, while
a refusal is dealt with.

Which only works because there is somewhere to put "I know, and it is being fixed":

```tsx
// ramonda-check-ignore the menu becomes a <button> in the nav rewrite (#88)
<div className="menu" onclick={this.open}>Menu</div>
```

**It goes on the line the report names, or on the line above it** — which is the element or the
call the report points at, not the statement that contains it.

**It works for every rule**, without any rule having to know about it: a finding is checked for one
on its way out, so there is no list of rules that honour it and none that quietly do not.

**A reason is mandatory.** `// ramonda-check-ignore` with nothing after it silences nothing and is
itself reported: an empty directive would be the quietest way to switch a rule off, and the quiet
is the whole problem.

**It goes when the fault does.** An ignore on a line where nothing is reported is itself reported,
as `ignore-that-silences-nothing` — left behind, it would silence whatever is written on that line
next. And it is never the way to a design that is right: where a rule refuses one, the rule is the
fault — a bug in this tool, to report and to fix.

**It records rather than silences.** Every annotated site is listed on every run, with the words
its author wrote:

```
[ramonda-check] 1 site(s) this cannot resolve, with a reason written beside them:

  src/Search.tsx:41:7
    click-with-no-keyboard-path — this div is a backdrop; the real exit is the button beside it
```

So a reason that has stopped being true cannot sit there unread, and the count cannot grow
unnoticed. It is a decision somebody made and can be asked about, which a warning nobody looked at
is not. **Line-scoped, never file-scoped** — one line blinding a whole file is exactly what
somebody in a hurry reaches for.

### The bar a rule has to clear before it ships

Every rule above was measured against every app and package in the Ramonda repository when it was
written, and **every one reports zero.** That is deliberately hard to clear: a rule that already
has something to say about correct code is not ready to be written.

### Reading the request after the render yielded

The one worth spelling out here, because its runtime half cannot always be heard.

`requestContext()` is live only while the render is running. On the server that is the
**synchronous** section — the scope is installed, the tree is mounted, and it is cleared before the
render's first `await`. That clearing is a safety property, not an oversight: it is one value
shared by every request the server is handling at once, and the synchronous section being atomic is
what stops one visitor's render from reading another's user. A read below a yield finds nothing.

```tsx
@mounted async load() {
  this.posts = await fetchPosts();
  const user = requestContext().get(currentUser); // ✗ reported
}
```

Taking the object early does not help — every member of it is a getter over the current request, so
`const ctx = requestContext()` above an `await` and `ctx.get(key)` below it is the same late read,
and is reported too. What carries a value across a yield is `@state`. The full shape is in
[reading the request](/ssr/request#read-it-synchronously).

Two things the rule deliberately leaves alone. A read **above** the first `await` is correct and
common — an async `@created` that reads the user and then goes fetching — and so is a read inside
an await's own operand, since `await requestContext().get(key)` evaluates before it suspends. And a
nested callback starts a clean timeline: whether it runs before or after the enclosing yield is not
something the source can say.

### Two elements that were never meant to meet

Some faults are not about one element but about two of them in the same markup: an `id` claimed
twice, a heading level that jumps. Those rules read a whole **render** — every element in one
top-level piece of JSX, in the order it is written.

```tsx expect-report
<article>
  <h1>Title</h1>
  <h3>A subsection of nothing</h3>   {/* ✗ the outline claims an h2 that is not there */}
</article>
```

The thing that makes such a rule safe is knowing whether both elements are really on the page.
`{editing ? <input id="x"/> : <span id="x"/>}` is two ids in the source and one in the document, so
**anything under a condition, a guard or a callback is never compared** — including a heading, which
breaks the chain rather than being skipped over. That is a report given up rather than a report
that sends you to delete the line making the page correct.

It reads one render at a time, not the composed tree. What `<Panel />` renders depends on its props,
its state and what its slots were filled with, and this page's opening promise is that nothing here
is guessed.

### Two head tags that are one tag

`Head` matches the tags it has already written so an update replaces them rather than appending — a
`<meta>` by `name`, `property` or `http-equiv`, a `<link>` by `rel` and `href`. Two entries with the
same identity are therefore **one tag**, and the later one silently wins.

```tsx
head = this.use(Head, () => ({
  description: "What the page is about.",       // ✗ never reaches the page
  meta: [{ name: "description", content: "…" }] // this replaces it
}));
```

`description` is a shorthand for the meta tag of that name, and it is collected **first** — so
writing both loses the shorthand, which is usually the line that was meant. The report points at
the entry that is lost and names the line that replaces it.

Nothing else can tell you. The type permits it, `tsc` says nothing, and there is no runtime
diagnostic: by the time the tags are collected the losing one has left no trace, and the page
served looks exactly like a page whose author never wrote it.

Two byte-identical entries are not reported — they collapse to the tag they both describe and
nothing is lost.

## Using it directly

The analyzer is a normal export, if you want it in a script of your own:

```ts
import { analyzeProject } from "@ramonda/check";

const { issues, counts, findings } = analyzeProject("tsconfig.json");
```

`issues` is the context check — the one this page opened with. `findings` is every other rule's,
keyed by the rule's name and typed as that rule's own issue:

```ts
const { findings } = analyzeProject("tsconfig.json");

for (const field of findings["arrow-fields"]) {
  console.log(`${field.file}:${field.line} — ${field.component}.${field.field}`);
}
```

`typescript` is a peer dependency: the analyzer uses **your** compiler, so it reads your syntax and
your config rather than guessing at them. TypeScript 5 or 6, not 7: TypeScript 7 has no JavaScript API to read
your source with, so `ramonda-check` stops and says so.

### It does not typecheck

It asks the compiler mostly where a symbol was declared, and what type something is only in a few
rules. So it reads your config with the language's lib in place of the one you name, stand-ins for the
DOM's names, and no `@types/*` package you have installed. That is most of what a run would otherwise
cost, which matters for something that goes first in a build.

`--modules` is the exception, and the reason it is asked for: a module's weight is its share of YOUR
type check, so it builds a second program the way `tsc` does — your lib, the DOM, your `@types` — and
checks every file in it.

A project that does not compile is still `tsc`'s news to break. Run both.

### `analyzeProgram(program, notes?, options?)`

`analyzeProject` reads a tsconfig and builds a `ts.Program` from it. Hand over one you already have
instead, because **the program is the cost of a run** — the rules themselves are close to free — so
a tool holding several would otherwise pay for each of them twice.

```ts
import ts from "typescript";
import { analyzeProgram } from "@ramonda/check";

const program = ts.createProgram(["src/index.ts"], { noEmit: true });
const { findings, notes } = analyzeProgram(program);
```

It also keeps the checker looking at exactly what your type-check looked at, which a re-derived
tsconfig cannot promise. `notes` is what the run wants to say about the program it was given — a
graph fragment it refused, a package whose declarations it could not read.

`{ weigh: true }` adds `modules`, each module's weight, measured on the program you handed over and
before any rule asks it for a type — a type the checker has made once is not made again, so weighed
after the rules a module would look lighter than it is. `analyzeProject(tsconfig, { weigh: true })`
does the same on a second program built as `tsc` builds it.

### Code that is not saved yet

`files` lays text over the disk for one run: a new path joins the project, an existing one is read
from here instead. Nothing is written.

```ts
import { analyzeProject, reportOf } from "@ramonda/check";

const draft = `import { Component } from "@ramonda/core";
export class Draft extends Component {
  render() {
    return <p>draft</p>;
  }
}
`;
const report = reportOf(analyzeProject("tsconfig.json", { files: { "/app/src/Draft.tsx": draft } }));
const mine = report.findings.filter((finding) => finding.file?.endsWith("Draft.tsx"));
```

`reportOf` is the object `--json` prints, built by the same function, so a program reading it and a
build reading the command are told the same thing.

### `docsPage(page?)` and `explainPage(code)`

The pages `ramonda-check docs` and `ramonda-check explain` print, as values:

```ts
import { docsPage, explainPage } from "@ramonda/check";

const page = explainPage("RMD020");
console.log(page.found ? page.text : page.message);
```

When the page is not there, `meant` lists the names close to what was asked. `online` is set when
this install carries no docs at all, to the same page on the site.

### `ruleCatalogue()`

Every rule, as the data its reports are built from.

```ts
import { ruleCatalogue } from "@ramonda/check";

for (const rule of ruleCatalogue()) {
  console.log(`${rule.id} (${rule.severity}) — reported when ${rule.reportedWhen}`);
}
```

`id` is also the key in `findings`. `advice` is the paragraph the command prints under a report, and
`alsoReportedAs` names the runtime codes that report the same fault. [Every rule's page](/rules) is
generated from exactly this, which is what keeps the page and the terminal saying one thing.

The order is the order reports are printed in rather than alphabetical: a table that sorted them
would disagree with the command.

## What loads when, and what a change moved

## Seeing the graph

The checker builds a composition graph to answer its questions — which components exist and which
one can mount which. `--graph` writes it as JSON, for a diff to read; `--graph-html` writes it as a
picture, for you to read.

```
$ ramonda-check tsconfig.json --graph-html app.html

[ramonda-check] graph drawn to app.html — 168 nodes, 259 edges, 14 that nothing points at
```

One self-contained file — open it, no server and no network. Rows are distance from the roots, so
what mounts something is read by going up. A **root** is a call rather than a declaration, so it is
labelled by the call: `hydrateRoot`, `renderPage`. A dashed edge is a render that may never
happen, which is a distinction the graph makes and nothing else shows you. And whatever no root
reaches gets a band of its own rather than being drawn beside the roots, because "nothing mounts
this" and "this is an entry point" are the opposite of each other.

Two checkboxes: hide the helpers, or show only what nothing reaches.

## What loads when

The same reading of the same graph answers a question no check does: what the browser downloads
before it does anything.

A bundler splits at a dynamic import and nowhere else, so this splits at a `lazy` prop and nowhere
else.

```
$ ramonda-check tsconfig.json --split

[ramonda-check] what loads when — @ramonda/docs

  before anything      16 declaration(s) in 8 file(s)
  loaded on demand     76 split point(s)
  shared between them  55 declaration(s)
```

What a chunk reaches is split three ways, and each is a different claim: **already** in the first
payload and free, **shared** with another split point and downloaded once for both, and **its own**,
which only that one pays for.

It counts declarations, never bytes. Nothing here has weighed a bundle; for kilobytes, ask the
bundler.

`--diff` compares the run against a graph written earlier, and the number it exists for is the one
below:

```
$ ramonda-check tsconfig.json --diff .ramonda/main.json

  nodes  +0  -0        edges  +1  -0
  before anything: 16 → 72 declaration(s) (+56)

  56 in the first payload now, and not before:
    ErrorBoundary — @ramonda/core/src/base/ErrorBoundary.ts:16:1
    …
```

That is one added import line. A diff of the source shows the line; nothing in it shows the
fifty-six components that now arrive with the first page.

Both flags describe. Neither fails a build.

### The types — `AnalyzeResult` and `ComponentGraph`

| | |
|---|---|
| `AnalyzeResult` | everything a run answers: `issues`, `findings`, `counts`, `graph` and `notes` |
| `Findings` | the by-rule map, derived from the rule registry — so `findings["arrow-fields"]` is typed as that rule's own issue rather than as a union |
| `RuleSummary` | one rule as `ruleCatalogue()` describes it |
| `ComponentGraph` | the graph itself, carrying a `schema` and a `scope` |
| `GraphNode` | one declaration. Its `id` is `<file>#<Name>` |
| `GraphEdge` | one relation: a `kind` (renders, provides, consumes, uses, calls, unresolved) and a `via` (tag, children, route, lazy, …) |
| `Split`, `SplitPoint` | what `splitOf` answers |
| `GraphDiff` | what `diffGraphs` answers |

**A node's id carries its file, and deliberately not its line.** A name alone identifies nothing —
this documentation app declares `class Page` seventy-five times — and leaving the line out means
moving a class down a file changes no identity, so a diff between two commits says what actually
moved rather than what merely shifted.

**`scope` is why a library's graph answers fewer questions.** An app has roots and can be judged
whole; a library has none, so "unreachable" and "no provider above this" cannot be decided without
knowing what mounts it, and its graph is a fragment. A package ships it for the apps that install it:
see [A package of components](/publishing).

## Reading the graph from a script

`--split` and `--diff` are the command's two readings of the graph, and both are exported. A script
can ask the same questions — a size budget that fails a build, a note on a pull request.

### `splitOf(graph)`

`splitOf` answers what loads when. `initial` is what a root reaches without crossing a `lazy`
edge, `points` is one entry per split point, and `shared` is what more than one of them pulls in.
Every id is `file#name`, so the file a declaration lives in is the part before the `#`.

```ts
import { analyzeProject, splitOf } from "@ramonda/check";

const { graph } = analyzeProject("tsconfig.json");
const split = splitOf(graph);

const files = new Set(split.initial.map((id) => id.split("#")[0]));
console.log(`${split.initial.length} declaration(s) in ${files.size} file(s)`);
```

### `diffGraphs(before, after)` and `refuseToDiff(before, after)`

`diffGraphs` answers what moved: the nodes and edges each side has and the other does not, and
`intoInitial` — what is in the first payload now and was not before, which is the number the whole
comparison exists for.

**Ask `refuseToDiff` first.** Two graphs of different things subtract to nonsense, and a diff nobody
can trust is worse than no diff: it returns a sentence when the two disagree about schema, scope or
package, and `undefined` when they can be compared.

```ts
import { readFileSync } from "node:fs";
import { analyzeProject, diffGraphs, refuseToDiff, type ComponentGraph } from "@ramonda/check";

const before = JSON.parse(readFileSync(".ramonda/main.json", "utf8")) as ComponentGraph;
const { graph: after } = analyzeProject("tsconfig.json");

const why = refuseToDiff(before, after);
if (why !== undefined) throw new Error(`these graphs cannot be compared: ${why}`);

console.log(`${diffGraphs(before, after).intoInitial.length} declaration(s) entered the first payload`);
```

## Markup nothing can announce

**[Accessibility](/accessibility)** is the page for this subject rather than this section — all
thirty-five rules grouped, what the framework does without being asked, and what none of it can
answer. What follows is how a few of them work, for a reader already here.

Four of the rules above read your JSX one element at a time and are all about the same thing: an
element assistive technology cannot name. `unnamed-image` and `unnamed-frame` are the two with
nothing to announce them by; `empty-heading-or-link` is a row in the screen reader's list of
headings, or of links, with no label; `positive-tabindex` does not move one element, it reorders
the whole document.

Four more read the ARIA vocabulary itself, and they fail in a way worth naming: **the browser keeps
whatever you write.** An attribute is a string, so a misspelled name, an invented role and a value
outside the specification all survive to the inspector looking perfectly healthy — and none of them
does anything. `unknown-aria-attribute` catches the name, `unknown-role` catches the role, and
`aria-value` catches the value: `aria-hidden="yes"` is not `true`, so the element stays in the
accessibility tree.

A difference of **case alone** is reported only inside SVG, and the reason is worth knowing.
Attributes on an HTML element are written with `setAttribute`, which lowercases — so
`aria-labelledBy` arrives as `aria-labelledby` and works. Attributes on an SVG element go through
`setAttributeNS`, which writes the name exactly as given, so there the same spelling is an
attribute nothing reads.

`false` is never reported. `aria-hidden="false"` says the element is exposed, which is not what
leaving the attribute off says.

`role-takes-no-name` is the one most likely to surprise you. An `aria-label` is the accessible
**name** of a thing in the accessibility tree, and the specification says which roles may have one —
a `<div>` is `generic`, the role for an element carrying no meaning, so there is nothing for a name
to name and the attribute does nothing at all. `role="presentation"` is stronger still: it removes
the element from the tree. A written `role` always wins, so `<div role="region" aria-label="Filters">`
is correct, and so is `<section aria-label="Filters">` — a `section` becomes a `region` precisely
*because* it has a name.

A fifth reads the other direction — `role-missing-required-aria`, for the roles that mean nothing
on their own. A `div` has no checked-ness, no level and no value, so `role="checkbox"` without
`aria-checked` announces a checkbox in a state nothing can report. The likeliest fix is not to add
the attribute: a native element usually already **is** the thing the role is claiming, and brings
the state, the keyboard behaviour and the focus handling with it. Only an explicit `role` is judged
— `<h2>` and `<input type="checkbox">` supply what they need themselves.

```
[ramonda-check] 1 image(s) with nothing to announce them by:

  src/Brand.tsx:12:7
    <img> has no `alt`, and no `aria-label`, `aria-labelledby` or `title` either.
```

**`alt=""` is an answer and is never reported.** It is the documented way to say "this image is
decoration, skip it", and a rule that demanded text there would push you into describing spacers.

**An element that spreads props is left alone entirely.** `<img {...rest} />` may carry the very
attribute the rule is about, and nothing static can say whether it does — so none of these four is
even asked about it. The same goes for content a rule cannot read: `<h2>{title}</h2>` may well have
text, and being unable to prove otherwise is not evidence.

## A split point that was meant, and is not there

The same fact from the other side. A bundler splits at a dynamic import and **only when it can read
the path at build time** — so `import(specifier)` is not a split point at all:

```
[ramonda-check] 1 dynamic import(s) the bundler cannot split:

  src/Search.tsx:103:30
    import(specifier) — the path is not a literal.
```

There is no chunk. The module is pulled into the caller's chunk, or left out of the build entirely
and looked for at run time — which works on a dev server, where the source is served as it sits, and
404s in production, where nothing emitted it. The build says nothing either way.

If it is deliberate — an optional package, loaded only when it is installed — say so with the
bundler's own marker, which you need for the build to be quiet anyway, and the report stops:

```ts
const load = () => import(/* @vite-ignore */ specifier);
```

That is the one spelling. A `ramonda-check-ignore` here would be a second way to say the same thing,
and an ignore is for a fault being fixed.

Measured across this repository when the rule was written: 88 dynamic imports with a literal path
and 3 without, every one of the three already marked. A rule that reported those would have opened
by crying wolf at three deliberate decisions.

## The bundle that did not parse

`@state`, `@compute` and the rest are TC39 decorators, which no engine can parse. Your bundler has
to transform them away. Under esbuild, and so under Vite 7, that comes down to one setting —
`target`. Below `esnext`, esbuild rewrites them into helpers. At `esnext` it leaves them exactly as
written. Vite 8 transforms with Oxc, which leaves them as written whatever it is told; there the
[`ramonda()` plugin](/reference/build) lowers them itself.

Nothing tells you when that goes wrong. The build succeeds, prints no warning, and emits a file that
dies with `SyntaxError: Invalid or unexpected token` the moment a browser reads it. It happened
here: the transform was being applied as a side effect of an unrelated option, and removing that
option broke the output in silence.

`ramonda-check-bundle` reads the build's output and answers the one question that matters about it:

```
$ ramonda-check-bundle dist

[check-bundle] 1 of 42 emitted file(s) do not parse:

  dist/assets/index-Bq7xk.js
    SyntaxError: Invalid or unexpected token
```

Point it at directories or files, as many as you like; it walks directories and reads every `.js`,
`.mjs` and `.cjs`. Finding no JavaScript at all is a failure rather than a pass — a build that
silently emitted nothing is the same shape of bug.

### Why it parses instead of searching for `@`

Searching for decorator syntax is both weaker and wrong. Weaker, because a surviving decorator is
only one way to emit something an engine cannot read. Wrong, because a bundle may legitimately
**contain** decorator text inside a string: a diagnostic's advice can put `@state` into a
suggestion message, so it appears in any bundle that ships them, as data. A parser does not care
what is inside a string — and that is exactly the distinction being asked for.

The parser is `node --check`, on purpose. The failure being guarded against is "no engine can read
this", and that is the engine.

### If it fires

Look at your bundler's `target`. Every value below `esnext` compiles the decorators away; `esnext`
itself, which is also esbuild's default, is the one that does not.

A scaffolded project does not set it by hand at all — [`@ramonda/build`](/reference/build) carries
it, along with `jsx` and `jsxImportSource`, into both the Vite config and the esbuild build. If you
configure the transform yourself, that package is the shorter way to get it right, and it refuses a
`target` that would bring you back to this error instead of letting the build proceed.

## Next

- [Context](/composition/context) — providers, consumers, and declaring what a component needs.
- [Diagnostics](/reference/diagnostics) — what the framework reports while it runs.
