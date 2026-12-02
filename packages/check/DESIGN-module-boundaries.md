# Module boundaries — DESIGN

Status: **approved** (2026-11-16) — the open questions are decided and the layout measured on a modular copy of a
real app. Build order below.

## Why

Apps get larger, and an app split by KIND — `pages/`, `components/`, `hooks/` — is a single tangle by
the time it is large: everything may import everything, and nothing says what a part of the app needs
from the rest. Split by FEATURE instead, each feature a module whose edges are checked, and two things
follow. A reader — or an agent — can work inside one module and know what reaches it. And a module can
later be lifted into a package of its own mechanically, because its dependencies were already explicit.

Boundaries now, extraction later. One app, one build: no `package.json`, `tsconfig` or build per
module until a module is actually extracted.

## The shape

```
src/
  modules/
    tournaments/
      TournamentList.tsx      ← public: a file in the module's root
      routes.tsx              ← public
      parts/Row.tsx           ← private: anything in a subfolder
    players/
    theme/                    ← a concept several modules use is a module of its own
  App.tsx, main.tsx, …        ← the app: everything else in src/
```

- A **module** is a folder under `src/modules/`. Its **public** files are the files in its root;
  everything in a subfolder is private to it. No barrel `index.ts`: another module imports the exact
  public file it needs, and on extraction each root file becomes a subpath export.
- **A module may import another module's public files**, as long as no import goes round in a circle.
  The modules and their imports are one graph with a direction.
- **The app** is everything else in `src/`. It imports modules; modules do not import it.
- **There is no `shared` folder.** It was in the first draft, and it is where everything would have
  gone: every context two modules read, every helper two modules call, until it was the tangle this
  exists to prevent. A concept several modules use is a module of its own — `theme`, `user`, `format` —
  and the others import it. With imports between modules allowed, `shared` would only have been a
  module with a special name and nothing special about it.
- Anything outside `src/` — a package, the generated `css-system` the token docs import — is neither,
  and anything may import it.
- Tests are not judged: a test may render the whole app, and `ramonda-check` already reads no test
  file.

## What is reported

All errors, like every rule ([strict by default]). Only when `src/modules/` exists, so an app that does
not use modules is unaffected.

| report | what | the fix |
|---|---|---|
| `private-file-of-another-module` | a file imports something in another module's subfolder | import a public file of that module, or make the file public |
| `module-imports-the-app` | a module imports a file of the app | move what it needs into a module — this one, or one of its own |
| `modules-in-a-cycle` | modules import each other, directly or through others | the cycle, named in full; one of the edges has to go — see the context case below |
| `file-in-no-module` | a file directly in `src/modules/`, in no module's folder | put it in a module |

An import is every way one file reaches another: `import`, `import type`, `export … from`, a dynamic
`import()`, and a path alias from `tsconfig` — resolved the way TypeScript resolves it, not by reading
the text of the path.

## The three couplings an import rule seemed not to see

The direction note listed three couplings that no import rule would catch. Measured, each is an import
after all, or needs none:

- **Context.** A module consuming a context reaches it through the `createContext` result it imports.
  So a context declared in another module is an import of that module, and one declared in the app is
  `module-imports-the-app`. The provider-above-consumer proof is unchanged: it is a question about the
  mounted tree, not about modules.

  **`createContext` belongs to the module that READS the value**, and the module that provides it
  imports it from there. The case that looks like it needs a cycle: `turnir` renders `tabela`, and a
  row of `tabela` reads a theme `turnir` provides. If `turnir` declared the context, `tabela` would
  import `turnir` to read it — and `turnir` already imports `tabela`. Declared in `tabela` instead:

  ```tsx
  // src/modules/tabela/tema.ts — the module that reads the theme declares it
  export const [TemaProvider, TemaConsumer] = createContext({ boja: "svetla" });

  // src/modules/tabela/Red.tsx — reads it, from its own module
  export class Red extends Component {
    tema = this.use(TemaConsumer);
  }

  // src/modules/turnir/Strana.tsx — provides it, importing it from tabela
  export class Strana extends Component {
    provider = this.use(TemaProvider, () => ({ boja: "tamna" }));
    render() {
      return <Tabela />;
    }
  }
  ```

  `turnir → tabela`, one direction. The imports say who depends on whom; the tree says who gives a
  value to whom, and the two are independent. When several modules read one value, it is a concept of
  its own — a `tema` module — and every one of them imports it from there. The advice of
  `modules-in-a-cycle` says this, because the reflex answer to the report is to move the context into
  the app, which is the other report.
- **Routes.** `Link`, `Navigator` and `route` come from `@ramonda/router`, typed by the registered
  `Routes` (see the router's `DESIGN-module-routes.md`). A module needs nothing of the app to link. A
  module that imports the app's `routes.tsx` for a router kit is `module-imports-the-app`, which is
  right: that is the shape of an app written before the registry.
- **CSS tokens.** Blocks import `$color` from the generated `css-system`, outside `src/`, so a module
  importing tokens imports neither the app nor another module.

## Measured

Import edges between the top-level folders of `src/`, tests excluded, in the two trial apps (written
by an agent from the docs alone) and the docs site. Read only.

| project | files | edges into the app root from a folder | two-way pairs | deep imports |
|---|---|---|---|---|
| `turniri-2` | 35 | `pages → (root)` ×36 | `(root) ↔ pages` | 1 |
| `turniri` | 33 | `pages → (root)` ×7 | `(root) ↔ pages` | 0 |
| `apps/docs` | 40 | none | none | 0 |

What `pages` takes from the app root, in `turniri-2`: the store and its context (`store`, `storeContext`
— 15 imports), the router kit (`Link`, `Navigator` from `routes` — 8), and `seo`. Every one of them is a
case this design names: app-wide state is a module of its own (`store`), and links come from `@ramonda/router` now.
Both trial apps split by kind (`pages/`, `ui/`, `domain/`), so neither has modules to judge yet; the
numbers say what the rules would ask of an app like them, not that the rules fit them as they are.

### On a modular copy of `turniri-2`

Rearranged by hand, in the scratchpad: concept modules (`domain`, `ui`, `store` with its context,
`i18n`, `seo`), feature modules (`tournament` with its panels in `parts/`, `create`, `list`, `share`,
`print`, `backup`, `home`), and the app (`App`, `routes`, the two entries). The four reports run as a
prototype over the import graph — `import type` included, relative paths only, which is all the app
writes.

| | as the app is | with `Link`/`Navigator` from `@ramonda/router` |
|---|---|---|
| `module-imports-the-app` | 8 — every one the router kit from `routes.tsx` | 0 |
| `private-file-of-another-module` | 2 | 2 |
| `modules-in-a-cycle` | 0 | 0 |
| `file-in-no-module` | 0 | 0 |

Every report is a real decision, and none is noise:

- **The 8** are the router kit the app was written with before the registry. Importing `Link` from
  `@ramonda/router` removes all of them and changes nothing else.
- **The 2** are `print` and `share` both rendering `tournament`'s `TournamentBody`, which the
  rearrangement had put among `tournament`'s private parts. Three modules render it, so it is public —
  the report is the question the author has to answer, and either answer is one move.
- **No cycle.** The module graph has one direction on its own: pages → `store`, `i18n`, `ui`,
  `domain`; `store` and `i18n` → `domain`; `share` and `print` → `tournament`. The store's context
  lives in `store`, every page reads it from there, and the app provides it — the rule for a context
  several modules read, as it was already written.

## Open questions

1. **DECIDED: `src/modules/`, fixed.**
   A name a project chooses is a name an agent has to discover, and one fixed layout is what lets
   `create-ramonda` scaffold it and the docs show it.
2. **DECIDED: no `shared`.** A concept several modules use is a module of its own.
3. **DECIDED: the app may import any public file of a module**, a module's `routes.tsx` among them.
4. **DECIDED: a type import counts** — see Challenged, 1.
5. **MEASURED:** the layout on a modular copy of a real app — see above.

## Challenged

Asked of this design before it is built — what would break it, and what it would make worse.

1. **A type is an import too.** `tournaments` reads the `Player` type and `players` reads `Tournament`,
   and the two modules are a cycle although no value crosses either way. Recommended: count it.
   Extraction needs the same direction for types, two packages that each need the other's types cannot
   be built one after the other, and the fix is real: the shared model is a module of its own,
   `model` or `domain`, which is what both trial apps already have as a folder.
2. **Navigation is not an import.** `tournaments` links to `/players/7` and `players` links back to
   `/tournaments/3`: two modules that point at each other all day, and no cycle, because a link is an
   `href` checked against the registered routes, not an import. Without that, almost every pair of
   pages would be a cycle.
3. **An app that moves to modules starts with cycles.** Every rule fails the run, and an ignore is for a
   fault being fixed — an existing cycle while the move is under way is exactly that. The report names
   the whole cycle, so each ignore names which edge is going: it goes on that import, wherever it is in
   the cycle, the import leaves the graph, and a cycle the rest still holds is reported. An ignore on an
   import in no cycle silences nothing and is listed as such.
4. **Many small modules.** Without `shared`, a helper two modules call becomes a module of one file.
   That is cheap — a module is a folder — and it keeps the graph honest: a `format` module that half the
   app imports is visible as that, where a `shared` folder would have hidden it among everything else.
   The per-module weight the direction note plans is what says when one has grown too central.
5. **Only where `src/modules/` exists.** The rules switch on with the folder, so an app opts in by
   creating it. Whether `create-ramonda` scaffolds the folder by default is a separate decision, later.

## Build order (once approved)

1. The module map: which file is in which module, public or private, or the app — one reader every
   report asks.
2. The four reports, each with a fixture planted with every shape it must catch and must not.
3. Docs: a page on modules, and the layout in `create-ramonda` as an option.

[strict by default]: the repository's rule that every report fails the run.

## Measured, and not built

Two more rules on a module's public files were planned with the boundaries. Both were measured on
2026-12-02, and neither is built: neither has a case to catch. Read this before proposing either again.

### A public file that does work when it is imported

The idea: a public file whose top level does something — a call whose result is dropped, a `document`
read — breaks loading a module's routes lazily, and tree-shaking.

Measured on every top-level statement of `turniri`, `turniri-2` and `apps/docs` (413 files, tests out,
style blocks translated first): what runs at import is a value given to a constant — style blocks
(about 140), form schemas (`string()`, `number()`), `createContext`, `createRoutes`, a `Map`, a class
with decorators. Real side effects — `document.querySelector("#app")`, a top-level `if`,
`defineServer` — are in entry files only, which are the app, not a module. The one suspect,
`turniri`'s `openStore()` as a context default, opens its database on first use. A rule for "any call
at the top level" would have reported over 150 correct lines; one for "a statement that is not a
declaration" would have reported none.

### Written types on a public file's exports

The idea, after TypeScript's `isolatedDeclarations`: a module whose public exports carry written types
can have its `.d.ts` emitted without type-checking it, which makes extraction cheap.

Measured with `isolatedDeclarations` on both trial apps: 100 reports for 133 exports in `turniri-2`,
153 for 155 in `turniri`. Nearly all are the framework's own idioms, not gaps in the apps — in
`turniri-2`, 37 fields `x = this.use(…)`, 17 `render()` without a return type, 14 style blocks, 4
`createContext` pairs, 18 other component methods. A rule would make every component spell out the
types the framework exists to infer. A `private` field needs no written type (measured), so "hook
fields are private" would remove the largest group — but that is a decision about how components are
written, not about modules.

The benefit arrives only when a module becomes a package, and `isolatedDeclarations` can be switched on
for that package then: TypeScript already does the checking.
