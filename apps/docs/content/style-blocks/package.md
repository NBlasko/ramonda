---
title: A style block in a package
description: A package in your repository keeps its style blocks and reads the app's tokens. It says which it needs; the app's build and check prove them.
section: Style blocks
order: 117.5
---

# A style block in a package

A [module](/modules) that becomes a package of its own — `packages/league` beside your app, in the
same repository — keeps its [style blocks](/style-blocks). They still read the app's
[tokens](/style-blocks/tokens): `$color.surface` in the package is the app's colour, not one the package
sets. So the package says **which tokens it needs**, and the app proves it declares every one.

## The package says what it needs

The package has a `ramonda.css.ts` of its own, with `needs` where an app has `tokens`:

```ts
// packages/league/ramonda.css.ts
import { kind } from "@ramonda/css/config";

export default {
  needs: {
    $color: kind("color", ["surface", "accent"]),
    $space: kind("length", ["gutter"]),
  },
};
```

- **A name and a kind, no value.** The kind checks every use in the package, as it does in an app: a
  colour where a length goes is refused. A nested name is a path, `"primary.main"`.
- **A config holds `tokens` or `needs`, never both.** Which one it holds is what makes it an app's or
  a package's, and a config with both is refused when it loads.
- **Codegen writes the package its types and no stylesheet.** Run `npx ramonda-css codegen` in
  `packages/league`: it writes `css-system/index.ts`, so code there can `import { $color }`, and no
  `tokens.css` — the app's sets the values.

## Its blocks read them as tokens

A block in the package is written as it is in the app:

```tsx
const row = @@(
  background: $color.surface;
  border-left: 2px solid $color.accent;
  padding: $space.gutter;
);
```

A token the package does not list is reported where it is read, with the line to add to its `needs`
— `add "brand" to the $color list in needs`. Listing it is a promise the app must keep, which the next
section is about.

## The app proves it has them

The app's own `ramonda.css.ts` declares the tokens, with values, as any app does:

```ts
// ramonda.css.ts
import { kind } from "@ramonda/css/config";

export default {
  tokens: {
    $color: kind("color", { accent: "#10b981", surface: "#ffffff" }),
    $space: kind("length", { gutter: "16px" }),
  },
};
```

Every need of a package the app takes styles from must be declared there, with a kind that meets it.
A missing one stops the app's build, and is an `unmet-need` in its `ramonda-css` check, with the line
to add:

```text
league needs $color.brand (a color), and ramonda.css.ts declares no $color.brand.
  Add it: $color: kind("color", { …, brand: "…" })
```

- **A token of another kind** is refused too, naming both kinds. A narrower kind meets a wider need:
  a `length` or a `percentage` where the package needs a `length-percentage`, an `integer` for a
  `number`, a `url` for an `image`.
- **Only a package the app takes styles from** is asked: a file of it that holds a block, or imports
  its `css-system`. A package the app uses for a helper and nothing else is not.
- **The app is the config nearest to where you run.** For the build that is the folder the bundler
  runs in; for `ramonda-css`, the one beside the `tsconfig.json` or above it. A config there with no `tokens` meets
  no need, and the message says to run from the app's folder if it is not the app's.

## What a package may not do

- **Set a need.** `--color-surface: red;` in a package's block is reported, and `toStyle` refuses a
  need by its type: the app sets it, and a value of the package's own would override the app's
  everywhere the package renders.
- **Move one from code.** A need has no [`range`](/style-blocks/tokens#a-range-when-the-value-is-meant-to-move),
  so a package reads every need and sets none.

## Building and checking

- **Build from the app's folder** — Vite's `root`, esbuild's `absWorkingDir`. The package's blocks
  import the app's `tokens.css`, and the proof reads the app's config, both from there. A build that
  finds no app there warns once and imports no tokens.
- **The app's `ramonda-css` compiles the package's blocks it imports**, each with the package's own
  `needs`. It writes only the app's own `css-system`: when a package it takes styles from has none, it
  says so and names the folder to run `npx ramonda-css codegen` in. The package's own `ramonda-css`
  runs codegen there, so in a repository that checks every package first, it is already written.
- **A package config that cannot be read** is one report, `package-codegen-refused`, and the app's own
  files are still checked.
- **The package is reached by its own path.** With `preserveSymlinks` on, TypeScript reaches it
  through `node_modules`, and a block there is reported as `block-in-a-dependency` rather than
  compiled.

## A package from a registry

This page is about a package in your own repository. A package installed from a registry is under
`node_modules`, and a block in its source is not compiled: the app's check reports it as
`block-in-a-dependency`, and the app's build stops at the `@@(`.

## Next

- [Names the stylesheet sees](/style-blocks/tokens) — declaring tokens in the app, and theming them.
- [The config file](/style-blocks/config) — every key a `ramonda.css.ts` takes, `needs` among them.
- [Modules](/modules) — splitting an app by feature, which is where a package usually starts.
