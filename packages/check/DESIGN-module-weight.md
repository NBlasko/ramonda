# Module weight — DESIGN

Status: **approved** (2026-12-02), the three open questions decided as recommended. Follows `DESIGN-module-boundaries.md`.

## Why

The modular-monolith direction says a module is extracted into a package of its own **when measured,
not felt**. Nothing measures it yet. This adds the measurement: for each module, how big it is, how
much of the type check it costs, and how tied it is to the rest.

It decides nothing on its own. No report, no failure, no advice to extract: the number is for the
person, or the agent, deciding.

## What is measured

Per module, plus one row for the app:

| column | what |
|---|---|
| files | the module's own files (tests are not counted, as they are not judged) |
| lines | their lines |
| check | its share of the type check's work, in % — see below |
| imports | how many other modules it imports |
| imported by | how many other modules import it |

### The share of the type check

The work is what TypeScript's checker creates while it checks the module's files: **types plus
instantiations** (`getTypeCount()`, `getInstantiationCount()`, read before and after). Not time.

Measured on `turniri-2` (read only, its top-level folders standing in for modules — 54 files):

| | files | lines | ms | types | instantiations |
|---|---|---|---|---|---|
| `pages` | 23 | 2374 | 376 / 377 / 385 | 12861 | 89493 |
| `domain` | 17 | 1544 | 151 / 149 / 153 | 4115 | 4564 |
| the app | 13 | 1203 | 37 / 35 / 39 | 1776 | 2104 |
| `ui` | 1 | 151 | 11 / 12 / 11 | 20 | 1 |

- **Size is not cost.** `pages` is 45% of the lines and 87% of the checker's work. By lines it is 1.5
  times `domain`; by the checker's work, 12 times.
- **The checker's counts follow the time** (`pages` ≈ 65% of the milliseconds) and do not move between
  runs or machines. Milliseconds do, and a number that changes on every run cannot be tested or
  compared from one week to the next — the lesson of the CSS and router timing tests, which now count.
- **The order matters, so it is fixed.** A type is created once, by whichever file needs it first, so
  the first module checked pays for what others share. Checked in an arbitrary order, the app's count
  moved from 4271 to 2492. Checked **in dependency order** — a module after every module it imports,
  the app last, and the files of one module by path — each module pays for itself given what it builds
  on, which is what a package built after its dependencies would pay. Reversing the file order inside
  each module then moved the counts by 0.5% (`pages`) and 4% (the app); sorted by path, not at all.

The modules have no cycle (`modules-in-a-cycle` fails the run), so the dependency order exists. If one
is ignored while being fixed, the modules of that cycle are checked by name.

### What it costs

A full semantic check of every file. `ramonda-check` does not run one today — it reads the program, it
does not report type errors — so this is on demand only, never on the default run.

**It is measured before the rules run.** The rules ask the checker for types as they go, and a type,
once created, is not created again. Measured after them, a module's count would be smaller by whatever
the rules happened to ask for, and would change whenever a rule did. Measured: with the type of every
identifier asked for first, `pages` fell from 102354 (types plus instantiations) to 2334 — 98% of it
gone, and the share meaningless.

## Where it is shown

- `ramonda-check --modules` prints the table after the run's own output, heaviest first by check share.
  The run still fails or passes on its reports alone.
- `--json` with `--modules` adds a `modules` field: the same rows, with the raw counts beside the
  shares.
- Only where `src/modules/` exists; otherwise `--modules` says there are none and why.

## Questions, decided

1. **DECIDED: types plus instantiations.** Instantiations
   dominate in generic code (`pages`), types in plain code (`domain`); either alone would hide one kind.
2. **DECIDED: no line in the default run.** The default run stays about faults, and the measure
   costs a type check.
3. **DECIDED: not in the MCP server's `check_project` yet** — add it once the table has been used on
   a real modular app and its columns have settled.

## Build order (once approved)

1. The measure: `moduleWeight(program, map)` — the rows, in dependency order, tested on a fixture whose
   modules cost visibly different amounts, and on the same fixture with its files in another order.
2. `--modules` and the `--json` field, and the docs: a section on the modules page and the flag in the
   `ramonda-check` reference.
