---
title: Modules
description: Split a growing app by feature into modules whose edges are checked — what a module offers, what it keeps, and the one direction imports go.
section: Across the app
order: 121
---

# Modules

An app split by kind — `pages/`, `components/`, `hooks/` — lets every file import every other, and by
the time it is large nothing says what one part needs from the rest. Split it by feature instead, into
**modules**, and [`ramonda-check`](/reference/check) checks the edges between them. A reader — or an
agent — can then work inside one module and know exactly what reaches it, and a module can later
become a package of its own, because what it depends on is already explicit.

The checks switch on when `src/modules/` exists. An app without that folder is not judged.

## The layout

```text
src/
  modules/
    tournaments/
      TournamentList.tsx     public — a file in the module's own folder
      routes.tsx             public
      parts/Row.tsx          private — anything in a subfolder
    players/
    theme/                   a concept several modules use is a module too
  App.tsx, main.tsx, …       the app — everything in src/ outside modules/
```

- A **module** is a folder under `src/modules/`.
- **Its own folder is what it offers; its subfolders are what it keeps.** Another module, or the app,
  imports the exact public file it needs — there is no `index.ts` to go through.
- **The app** is everything else in `src/`. It imports modules; a module never imports it.
- **Outside `src/`** — a package, the generated `css-system` your blocks import tokens from — is free
  for anything to import.
- **Tests** are not judged: a test may render the whole app.

## What a module keeps

```text
modules/players/PlayerCard.tsx   imports  modules/tournaments/TournamentList.tsx   ✓ public
modules/players/PlayerCard.tsx   imports  modules/tournaments/parts/Row.tsx        ✗ private-file-of-another-module
```

A module's own files reach its subfolders freely. When another module needs one of them, move the file
to the module's folder: that makes it public on purpose, and the next reader sees that it is.

## Modules import modules, in one direction

A module may import another module's public files, as long as no import comes back round:

```text
tournaments  →  players  →  theme          ✓
tournaments  →  players  →  tournaments    ✗ modules-in-a-cycle
```

The report names the whole cycle, so you can see which import to take away. **A type counts**: two
modules that need each other's types are a cycle too, because as packages neither could be built
before the other. Two modules sharing a model — `Player` and `Tournament` — keep it in a module of its
own that both import, `model` or `domain`.

A **link** is not an import. `tournaments` links to `/players/7` and `players` links back to
`/tournaments/3` without either importing the other: `Link` comes from `@ramonda/router`, typed by the
routes the app registers. See [routes by feature](/routing/modules).

## The app imports modules, never the reverse

The app puts the pieces together — the route table from each module's routes, the providers at the
top, the entry that mounts it all. A module that imports the app depends on the one thing that depends
on everything, and is reported as `module-imports-the-app`. What the module needs belongs in a module:
its own, or one of its own that both can import.

## A context belongs to the module that reads it

`tournaments` renders `table`, and a row of `table` reads a theme that `tournaments` provides. If
`tournaments` declared the context, `table` would import `tournaments` to read it — and `tournaments`
already imports `table`. So `createContext` goes in the module that **reads** the value, and the one
that provides it imports it from there.

The context, in `src/modules/table/theme.ts`:

```tsx module:./theme
import { createContext } from "@ramonda/core";

export const [ThemeProvider, ThemeConsumer] = createContext({ tone: "light" });
```

A row in the same module, `src/modules/table/Row.tsx`, reads it:

```tsx
import { Component } from "@ramonda/core";
import { ThemeConsumer } from "./theme";

export class Row extends Component {
  theme = this.use(ThemeConsumer);

  render() {
    return (
      <tr className={this.theme.tone}>
        <td>row</td>
      </tr>
    );
  }
}
```

And `src/modules/tournaments/Board.tsx` provides it — importing it from `../table/theme`:

```tsx
import { Component, state } from "@ramonda/core";
import { ThemeProvider } from "./theme"; // in your project: "../table/theme"

export class Board extends Component {
  @state tone = "dark";
  provider = this.use(ThemeProvider, (self: Board) => ({ tone: self.tone }));

  render() {
    return <section className="board">…</section>;
  }
}
```

```text
tournaments  →  table      one direction
```

The imports say who depends on whom; the tree says who gives a value to whom, and the two are
independent. When several modules read one value, it is a concept of its own — a `theme` module — and
every one of them imports it from there. A consumer with no provider above it is still reported where
it mounts: see [context](/composition/context).

## The four reports

| report | what | the fix |
|---|---|---|
| `private-file-of-another-module` | a file imports something in another module's subfolder | import a public file, or move this one to the module's folder |
| `module-imports-the-app` | a module imports a file of the app | move what it needs into a module |
| `modules-in-a-cycle` | modules import each other, directly or through others | take one import away — often a context, declared where it is read |
| `file-in-no-module` | a file directly in `src/modules/` | put it in a module's folder |

Each fails the run, like every report. Imports are read the way TypeScript resolves them: a path
alias from `tsconfig.json` reaches the same file a relative path does, and `import type`,
`export … from`, `import()` and `import … = require()` are imports too.

An app moving to modules starts with some of these, and a `ramonda-check-ignore` with a reason holds
one while it is fixed — on the line of the import, or the line above; for a file in no module, on the
file's first line. For a cycle, put it on the import that is going: that import leaves the graph, and if
the rest is still a cycle, that is reported.

## How much a module weighs

A module can later become a package of its own — its routes go with it
([routes by feature](/routing/modules#when-a-feature-becomes-a-package)), and so do its style blocks,
which read the app's tokens ([a style block in a package](/style-blocks/package)). Whether one should is measured, not guessed:

```text
npx ramonda-check --modules
```

Here on a real app of 35 files, its top-level folders weighed as modules:

```text
[ramonda-check] module weight — "check" is each one's share of the type check's work, counted, not timed:

  module  files  lines  check  imports  imported by
  pages      17   1910  88.7%        2            0
  domain      9    800   5.8%        0            1
  (app)       8    967   5.5%        3            0
  ui          1    150   0.0%        0            1
```

- **check** is the module's share of your type check, and it is the number to read first. A module's
  size says little about it: here `pages` is half the lines and nine tenths of the work. That is where
  to look first when deciding what to make a package.
- It is **counted, not timed**: what the type checker creates while it checks the module. The same
  project gives the same table on every run, on any machine with the same TypeScript, so this week's
  can be compared with last week's.
- Each module is checked **after the modules it imports**, so it pays for its own code and not for
  theirs — what it would cost as a package built after its dependencies.
- **imports** counts the modules a row imports, the app's included; **imported by** counts the
  modules that import it. One that many others import is one whose changes reach far.

It costs a full type check, so it runs only when asked. `--json --modules` adds the same rows as a
`modules` field, with the counts the share is made from.

## Next

- [Routes by feature](/routing/modules) — a module's own route table, put together by the app.
- [A style block in a package](/style-blocks/package) — a module's styles, once it is a package.
- [A package of components](/publishing) — what a package ships so an app can check what it installs.
- [Context](/composition/context) — providing a value to everything below.
- [`ramonda-check`](/reference/check) — every report, and how to say "not here" while a fault is fixed.
