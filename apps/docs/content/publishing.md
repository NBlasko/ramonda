---
title: A package of components
description: How a package of Ramonda components tells an app what it needs, with a graph written in its build. An app checks what it installs without reading its source.
section: Across the app
order: 121.5
---

# A package of components

An app that installs your package gets its JavaScript and its `.d.ts` files. Neither says which
[context](/composition/context) a component reads, or that a chart measures the window as soon as it
renders. [`ramonda-check`](/reference/check) in the app has to know both, so the package ships them in one
more file: its **composition graph**, a JSON file that `ramonda-check` writes from your source.

The package is checked once, when you build it. An app that installs it reads the graph and joins it to its
own, and reads none of your source again.

## Write the graph in the build

Say where the file is, and write it as part of `build`, **after** the declarations:

```json
{
  "name": "@acme/charts",
  "types": "./dist/index.d.ts",
  "files": ["dist"],
  "scripts": {
    "build": "tsup && ramonda-check tsconfig.json --graph dist/ramonda-graph.json"
  },
  "ramonda": { "graph": "./dist/ramonda-graph.json" }
}
```

`tsup` stands for whatever builds your package. `ramonda-check` comes with `@ramonda/check`, a dev
dependency, and it stops the build on a fault as it does anywhere else.

- **In `build`, not as a step of its own.** A step you run by hand is one you forget once. The graph says
  what your code does, so a line that starts to read `window` changes it even where no type changed.
- **After the declarations.** The graph carries a fingerprint of the `.d.ts` it was written beside. An app
  that finds another one there refuses the graph and says so, which catches a build that left the graph
  behind, but only where the types changed as well.
- **Export a class where you declare it**: `export class Chart`. One exported further down, in a list, is taken
  for one of the package's own.
- **List what you build on in `dependencies` or `peerDependencies`.** The app looks into the graph of each of
  those. Anything else is taken to be bundled into your files, and what it reads is written as your own.
- **Give each class a name of its own.** The app finds a component in the graph by its name, and of two that
  share one it says nothing.

## What an app is told

With the graph, the app's own run reports these at the line the app wrote:

- A component of yours that needs a context nothing above it provides, with the way to it inside your package.
- A prop you declared with [`@StableProps`](/reference/decorators/StableProps) is left alone, and an object
  built anew for any other is reported.
- A component that reads the browser in its first render, on a page a server renders. More on that below.
- What is wrong in a function they hand you. Your `Table` calls `this.props.row(id)` in its render, so the graph
  says that it calls `row`, and a `Date.now()` or a write of `@state` in the app's own `row` is reported there. A
  read of `window` is too, where your first render surely calls it and a server renders the page.
- Markup that may not stand where it lands: `<a><NavLink /></a>` when your `NavLink` gives an `<a>`, or a
  `<div>` between the tags of your `Bullets` when it puts a `<ul>` around them. The graph says which tags a
  component gives and which it puts around its children.

Without a graph the app still runs, and its check does not pass: every component of yours it shows is
reported as one that cannot be followed, until the package ships a graph.

## A component made for the browser

A chart may measure the window as it is built. In your package that is no fault, and your own run does not
report it, as you do not know where it will be used:

```tsx
import { Component } from "@ramonda/core";

export class Chart extends Component {
  width = window.innerWidth;

  render() {
    return <svg width={this.width} />;
  }
}
```

The graph says that `Chart` reads `window.innerWidth`. An app only a browser runs hears nothing of it. An
app that [renders on a server](/ssr) is told where it shows the chart, by
[`installed-component-reads-the-browser`](/rules/installed-component-reads-the-browser), and puts it on the
page once there is a browser:

```tsx
import { Component, mounted, state } from "@ramonda/core";
import { Chart } from "@acme/charts";

export class Sales extends Component {
  @state isClient = false;

  @mounted({ env: "client" })
  arrive() {
    this.isClient = true;
  }

  render() {
    return this.isClient ? <Chart /> : <p>Loading the chart…</p>;
  }
}
```

You can do the same inside the package, and then every app may show the chart as it is.

## A link when it has an address

A component of yours may give one tag or another. The graph says which, and what it rests on:

```tsx
import { Component } from "@ramonda/core";

export class Action extends Component<{ href?: string; label: string }> {
  render() {
    if (this.props.href) return <a href={this.props.href}>{this.props.label}</a>;
    return <button type="button">{this.props.label}</button>;
  }
}
```

An app that writes `<a><Action href="/x" label="Open" /></a>` is told of a link in a link. With no `href` it is
a button, and nothing is said. A tag that waits for data of the component's own, `this.user ? <a … /> : …`, may
show at any moment, and an app is told of it always.

## What it does not say

The graph holds what a first render **surely** reads. A read on a branch, in a handler, or behind something
the check cannot follow is not in it, so a component it says nothing of is not proven to work on a server.

## See what your package says

`--certify` prints it, for you to read before you publish:

```
$ ramonda-check tsconfig.json --certify

[ramonda-certify] @acme/charts 1.0.0

  Covers 9 component(s) and hook(s), 8 of them exported.

  ✓ complete  every component it names, it can follow
  ✓ plain     nothing needed an exemption written beside it
  ✓ current   the graph fingerprints the declaration file it ships

  On a server: 1 of the 8 exported surely read the browser in the first render.
  That is no fault. An app that renders on a server is told to show them once it is in a browser.
      Chart — `window.innerWidth`, at @acme/charts/src/index.tsx:5:11
```

A claim that does not hold comes with the places to change. What reads the browser is a fact and not a
claim, so it fails nothing.

## Next

- [Checking your app](/reference/check) — every option of the command, and what it reports.
- [Modules](/modules) — splitting an app by feature, which is where a package usually starts.
- [A style block in a package](/style-blocks/package) — when the components carry styles of their own.
