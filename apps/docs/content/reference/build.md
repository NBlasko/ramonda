---
title: Configuring your build
description: "@ramonda/build carries the three bundler settings an app needs — as a Vite plugin, as esbuild options, or as the settings themselves."
section: Reference
order: 114
---

# Configuring your build

Three settings decide whether a Ramonda app runs at all. One of them has a default that breaks it,
and gets no warning from anywhere. So they are not yours to keep in step by hand: `@ramonda/build`
owns them, and your app names none.

```install
-D @ramonda/build
```

```ts
// vite.config.ts
import { defineConfig } from "vite";
import { ramonda } from "@ramonda/build/vite";

export default defineConfig({ plugins: [ramonda()] });
```

A project scaffolded with `npm create ramonda` already has this, and so does the tsconfig below it.

The package is ESM only, so your project needs `"type": "module"` in its package.json — without it
Vite loads the config as CommonJS and stops with *"This package is ESM only but it was tried to load
by `require`"*.

## What it sets

| setting | value | why |
|---|---|---|
| `jsx` | `"automatic"` | JSX compiles through the runtime import, so there is no factory to name. |
| `jsxImportSource` | `"@ramonda/core"` | Where that import comes from. |
| `target` | `"es2022"` | Anything except `esnext` — see below. |

The first two have to say the same thing as `jsx` and `jsxImportSource` in your `tsconfig.json`,
which is the other reason they are worth taking from one place: two halves of one decision, in two
files, with nothing checking that they agree.

The third is the one nobody would guess. `@state`, `@compute` and the rest are TC39 decorators, and
**no engine can parse them** — so a bundler has to compile them away, and whether it does comes down
to `target`. esbuild lowers them for every target except `esnext`, and `esnext` is also esbuild's
**default**. A build that says nothing has therefore already chosen the one value that breaks, and
nothing tells you: it succeeds, warns about nothing, and emits a file that dies with `SyntaxError:
Invalid or unexpected token` the first time a browser reads it.

That shipped here once. [Installation](/guide/installation#what-those-settings-are-and-why-they-are-not-yours-to-keep)
tells that story at length; this page is about the package that closes it.

## The JSX it compiles

The plugin also compiles your JSX before the bundler sees it. A tree of host elements — a row, a card,
a form — becomes a **template**, built once, and the few values a render computes: the `{…}` in an
attribute or between tags. A render then compares those values with the ones it wrote last, and leaves
everything that cannot change alone.

```tsx
row(row: Row) {
  return (
    <tr className={this.selection.is(row.id) ? "danger" : ""}>
      <td className="col-md-1">{row.id}</td>
      <td className="col-md-4">{row.label}</td>
    </tr>
  );
}
```

Here the template is the `<tr>` and its cells with their classes, and each render computes three values:
the row's class, its id and its label. Your `render()` and the JSX in it read exactly as before.

Beside each template the compiler writes the code that puts those values on the page — here the class into
the `<tr>`, and the id and the label into their cells — each found where the template has it and written as
what it is. That code is in the build output, next to its template, and it is the same in development and
in production; the values themselves are still worked out in your `render()`, where you wrote them. A field,
a media element, and an element with a `ref` or a `style` are written by the same rules as an element
written any other way.

These are compiled the ordinary way, and an element inside them is a template of its own: a component, a
fragment, an element with a spread (`{...props}`), a namespaced tag or attribute (`xlink:href`), a `class`
attribute (write `className`), a `children` attribute, a `key` below a tree's root, an element that writes
one attribute twice (`for` beside `htmlFor`), a `__proto__` attribute, a `<this>` tag, text holding a
next-line character (U+0085) or a zero-width space (U+200B), which esbuild and Oxc clean differently, and text or an attribute with an `&` in it, which may begin an
entity (`&amp;`) that only the JSX transform decodes. Each JSX tree is its own template, so the two branches of
`cond ? <input className="a" /> : <input className="b" />` are two elements: switching builds the other one,
and focus, the caret and an open `<details>` stay with the one that went. One element whose attribute
changes — `<input className={cond ? "a" : "b"} />` — is the same element throughout. `ramonda({ compile: false })` builds the app without the
compiler — the way to tell whether something that misbehaves is the compiler's.

With esbuild the compiler reads each `.tsx` and `.jsx` file in its `onLoad` step, and each `.ts` and
`.js` file too, for its `@state` fields (see below); it loads a file only when it has something to write
in it. esbuild hands a file to the first plugin that loads it. A plugin of yours that loads those files
too — to instrument them for coverage, say — goes before `ramonda()` in `plugins`, and the files it loads
are then compiled the ordinary way, `@state` through its decorator. `@ramonda/css`'s plugin is the one that does not need to: it loads a file
holding a style block, which the compiler cannot read, and runs the compiler on what it produced; and a
file the compiler loads is proved against a package's `needs` by the css plugin's own step — in either
order.

With Vite the compiler is a plugin of its own, `ramonda:compile`, which `ramonda()` returns beside its
settings, so `plugins: [ramonda()]` holds both. It compiles each module as Vite read it — a file outside
`server.fs.allow` is refused before the compiler sees it — after any `order: "pre"` transform, such as
`@ramonda/css`'s, and before the JSX transform.

## The `@state` fields it writes

You write `@state count = 0`. The compiler writes the field as its signal, made where the initializer runs
and held in a slot of the instance, and a getter and a setter on the class that read and write it. The
signal and every development check are `@state`'s own; what changes is that nothing is defined on the
instance as it is constructed, which was most of what a field cost: a component with five `@state` fields
takes about 1.5 µs to construct instead of about 6.5, and reading a field is several times faster. The field
is read by its name; `Object.keys`, a spread and `JSON.stringify` list the instance's own properties, and the
getter is on the class — see [`@state`](/reference/decorators/state#read-by-its-name).

It writes a field that `@state` alone decorates, in a class declaration, in a `.tsx`, `.jsx`, `.ts` or `.js`
module. A field in a class expression, beside another decorator, or written as `accessor` keeps the decorator,
which does the same thing, slower. `@state` on a `#private` field, a computed name or a `static` field is an
error of [`ramonda-check`](/reference/check) — `state-field-the-build-cannot-write` — because none of them works
as state; a TypeScript `private` field is the one to write.

The compiler finds `@state` by the name it is imported under from `@ramonda/core`. A module that binds that
name again — a parameter, a variable, a function called `state` — keeps the decorator on its fields, since only
scope tells which `state` a decorator names. `ramonda({ stateModules })`
names other modules whose `state` export is `@state`; an app has no reason to set it.

## Vite

```ts
import { defineConfig } from "vite";
import { ramonda } from "@ramonda/build/vite";

export default defineConfig({ plugins: [ramonda()] });
```

The plugin declares `enforce: "pre"`, which puts it **first** — and since Vite merges each plugin's
config over the one before, first is the easiest position to overrule, not the hardest. That is the
side it wants to be on. This package exists so that a transform setting cannot be reversed in
silence; quietly outranking whatever your app added on purpose would be the same fault pointed the
other way.

So it states the settings, and then reads the argument's result: `configResolved` runs after every
plugin has had its turn, and checks what they actually agreed on. If something later in the list won
with a target that leaves the decorators in, that is where you hear about it — reported with the
value that won, rather than the value this plugin asked for.

### On Vite 8

Vite 8 transforms with Oxc instead of esbuild, and **Oxc cannot lower a TC39 decorator** for any
target. An `esbuild` block still works there only in the sense that Vite translates it into Oxc's
settings, with a warning — the target reaches nothing, and the build is green with the decorators
still in it.

So on Vite 8 the plugin gives Oxc the two JSX settings, and lowers the decorators itself: after Oxc
has turned each of your modules into JavaScript, it runs esbuild over the ones that hold an `@`, with
the same `es2022` target. Nothing changes in your config — the same `plugins: [ramonda()]` is right
on both — and a dependency, which is published compiled, is left alone.

The refusals follow: `oxc: false`, and an `oxc.jsx` that is not the automatic runtime pointed at
`@ramonda/core`, are refused the way their esbuild spellings are.

## esbuild

For a build you call yourself, spread the options in and add the plugin. The options are the transform's
settings; the plugin compiles the JSX, as `ramonda()` does on Vite, so a production build runs the same code
as the dev server:

```ts
import { build } from "esbuild";
import { ramonda, ramondaOptions } from "@ramonda/build/esbuild";

await build({
  ...ramondaOptions,
  plugins: [ramonda()],
  entryPoints: ["src/entry-client.tsx"],
  bundle: true,
  format: "esm",
  outfile: "dist/client.js",
});
```

The options spread on their own build the JSX as `jsx()` calls, as `ramonda({ compile: false })` does.

For a build assembled somewhere you cannot reach — a tool that calls esbuild for you and takes
plugins — the plugin alone fills in whatever the build did not set, and compiles the JSX:

```ts
import { build } from "esbuild";
import { ramonda } from "@ramonda/build/esbuild";

await build({ plugins: [ramonda()], entryPoints: ["src/entry-server.tsx"], bundle: true });
```

There is one asymmetry with Vite worth knowing. Vite's config may leave `target` unsaid and mean it;
esbuild's default *is* `esnext`, so a build that never mentions a target has already chosen the
broken one. That is why an unset target here is filled in rather than left alone.

## Environment variables

Two kinds, and the difference is which side may see them.

| where you read it | how | who can see it |
|---|---|---|
| server only | `process.env.DATABASE_URL` | the server. Name it whatever your host names it. |
| the browser too | `import.meta.env.RAMONDA_PUBLIC_…` | **everyone.** It is compiled into the bundle as a literal. |

**The prefix is the decision.** Anything named `RAMONDA_PUBLIC_…` is inlined into the browser bundle;
everything else stays on the server. That is the whole mechanism, and it exists so that adding a variable
to a `.env` is never one keystroke away from publishing a secret.

**Only the public half is prefixed**, and that is deliberate: `DATABASE_URL` comes from your host — Docker,
Fly, a CI secret — and your app does not get to rename it.

```
# .env
DATABASE_URL=postgres://…                      # server only
RAMONDA_SESSION_SECRET=…                       # server only — no PUBLIC, so it never travels
RAMONDA_PUBLIC_API_BASE=https://api.example.com   # in the bundle, readable by anyone
```

```tsx
class Page extends Component {
  @created({ env: "server" }) load() {
    connect(process.env.DATABASE_URL);              // server
  }
  render() {
    return <Feed from={import.meta.env.RAMONDA_PUBLIC_API_BASE} />;   // both sides
  }
}
```

You configure none of this: `@ramonda/build`'s Vite plugin sets `envPrefix`, and its esbuild half emits
the `define` entries. But two things are worth knowing, because both were measured rather than assumed.

**It replaces Vite's `VITE_` prefix rather than adding to it.** An app that was reading `VITE_SOMETHING`
finds that variable `undefined` after adopting Ramonda's build settings. Rename it, or read it on the
server and pass it down. Setting `envPrefix` yourself is **refused** rather than merged, because a plugin
that quietly widened what reaches the browser would be the one mistake here nobody can walk back.

**With esbuild, let the plugin write them:**

```ts
import { build } from "esbuild";
import { ramonda, ramondaOptions } from "@ramonda/build/esbuild";

process.env.NODE_ENV = "production";
await build({ ...ramondaOptions, plugins: [ramonda()], entryPoints: ["src/main.tsx"] });
```

It writes them for each build it runs in, so `import.meta.env.SSR` is `true` in a build for
`platform: "node"` and `false` in one for the browser — one shared options object serves a server build
and a client build alike.

`import.meta.env.DEV`, `PROD` and `MODE` follow `NODE_ENV`, and it counts as production only when it is
unset or says so. So a production build script says it first: a shell that exports
`NODE_ENV=development` would otherwise make `DEV` true in the bundle and ship every development branch —
the devtools import among them.

Without the plugin, call `ramondaDefine` rather than writing `define` yourself. `ramondaOptions` is
spread, and a spread cannot refuse anything — a plain `define` written after it replaces the env entries,
and every `import.meta.env.RAMONDA_PUBLIC_…` read becomes a live reference that throws in the browser,
because esbuild creates no `import.meta.env` of its own. `ramondaDefine()` cannot know which side it builds
for, so it says `SSR` is `false`; a server build passes `ramondaDefine({ "import.meta.env.SSR": "true" })`.
The plugin needs none of this: it runs after the options are assembled, merges into whatever is there, and
knows the platform.

**Types.** Declare the names your app reads, once, and a typo becomes a build error. Two interfaces, and
both are needed — `ImportMetaEnv` on its own is attached to nothing, and the error you get is
`Property 'env' does not exist on type 'ImportMeta'`:

```ts
interface ImportMetaEnv {
  readonly RAMONDA_PUBLIC_API_BASE: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
```

**Put it in a file your `tsconfig.json` already compiles**, or nothing reads it. A scaffolded project has
one either way: `global.d.ts` in the SSR template, which is in its `include`, and `src/vite-env.d.ts` in the
SPA one. In both, `ImportMetaEnv` already exists — from `/// <reference types="vite/client" />` in the SPA
template, and written out in the SSR one, which has no Vite types to reference — so what you write there
*extends* it rather than introducing it. Writing the `ImportMeta` half again is harmless either way, since
an interface of the same name merges.

### `PUBLIC_ENV_PREFIX` and `publicEnv(env)`

The prefix is exported, so a script of your own can apply the same rule rather than repeating the
string: `PUBLIC_ENV_PREFIX` is `"RAMONDA_PUBLIC_"`, and `publicEnv(env)` returns the entries of an
environment that start with it and have a value.

```ts
import { publicEnv } from "@ramonda/build";

const safe = publicEnv(process.env);
```

**It takes the environment rather than reading `process.env` itself**, which is what makes it usable
at all: a build script may have loaded a `.env` of its own, and a test can hand it a fixture. The
caller decides what "the environment" is.

Use it when something outside the bundler has to know which variables may travel — a deployment
step writing a runtime config, a check that a secret has not been given a public name.

## It refuses rather than corrects

If your config names any of the three as something Ramonda cannot work with, the build stops and
tells you which line:

```
[ramonda] `esbuild.target` in your Vite config has `"esnext"`, and that leaves Ramonda's
decorators in the output.
…
Set it to `es2022`, or remove it and let this plugin do it.

This is refused rather than corrected because you asked for something specific, and the line
you asked it on is the one that has to change.
```

Three shapes get refused, and each says something different because the useful sentence — what to do
about it — is different in each:

| what you wrote | what it says |
|---|---|
| a `target` that leaves the decorators in | set it to `es2022`, or remove it |
| `jsx` or `jsxImportSource` that disagrees | remove it, and make your tsconfig agree |
| `esbuild: false` | remove that line — there is no target to set while the transform is off |
| `oxc: false`, on Vite 8 | remove that line, for the same reason |

It could win every one of those arguments silently, since Vite merges a plugin's config over the
user's. That is exactly why it does not. A setting that gets quietly reversed is a setting you
cannot reason about, and the next person to write `esnext` there deserves to find out from the build
rather than from a browser.

A setting that already agrees is left alone, for the same reason: it was a real choice, and handing
it back would only replace your line with an identical one.

Both adapters answer all of this from the same place, so Vite and esbuild cannot disagree about your
config. They did drift apart once — the Vite half replaced a disagreeing value and the esbuild half
kept it, so the same config got opposite treatment depending on which bundler read it, and neither
said a word.

## Another bundler

There is no adapter for webpack, rspack or rollup, because none of them is a bundler Ramonda is
built and tested against, and an adapter nobody exercises is a promise nobody is keeping.

The settings themselves are exported, so wiring one up yourself is short:

```ts
import { RAMONDA_TRANSFORM, lowersDecorators } from "@ramonda/build";

const ok = lowersDecorators(RAMONDA_TRANSFORM.target);
```

`RAMONDA_TRANSFORM` is the three values above. `lowersDecorators(target)` answers whether a given
target compiles the decorators away — including for a list like `["es2022", "chrome100"]`, which
esbuild reads as the intersection of its entries: a list lowers if even one entry is something other
than `esnext`.

The rule is the same for **`tsc`** as for esbuild, which matters here because a webpack or rollup
toolchain usually lowers TypeScript with `tsc`: `esnext` leaves the decorators in, and every target
below it compiles them away. Both compilers are run against that table in this package's tests, so
it is a measurement rather than a recollection — but it is only those two. If you lower with
something else, run `ramonda-check-bundle` over the output and let the artifact answer.

## And then check the output

Configuration is not proof. Whatever you configure, and however you configure it, the question that
actually matters is whether the file your build emitted can be parsed — and there is a command that
reads the artifact instead of the config:

```jsonc
// package.json
"scripts": {
  "build": "ramonda-check && vite build && ramonda-check-bundle dist"
}
```

[`ramonda-check-bundle`](/reference/check#the-bundle-that-did-not-parse) parses every file your build
emitted and fails the build instead of the browser. It needs to know nothing about how the artifact
was made, which is what makes it worth running whichever bundler you use.

## Next

- [Installation](/guide/installation) — the settings in context, and the tsconfig that has to agree.
- [Checking your app](/reference/check) — the source check and the bundle check.
- [Deploying](/deploying) — where these settings matter most, and why a build ends by proving its
  own output parses.
