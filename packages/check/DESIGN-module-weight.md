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
| imports | how many modules it imports — the app's row too |
| imported by | how many other modules import it — not the app, which is not a module |

### The share of the type check

The work is what TypeScript's checker creates while it checks the module's files: **types plus
instantiations** (`getTypeCount()`, `getInstantiationCount()`, read before and after). Not time.

Measured on `turniri-2` (read only, its top-level folders standing in for modules; 35 files, tests
not counted — an earlier draft of this table counted them by mistake):

| | files | lines | ms | types | instantiations |
|---|---|---|---|---|---|
| `pages` | 17 | 1910 | 310 / 309 / 309 | 7948 | 58419 |
| `domain` | 9 | 800 | 89 / 92 / 91 | 2063 | 2279 |
| the app | 8 | 967 | 29 / 29 / 30 | 1881 | 2198 |
| `ui` | 1 | 150 | 20 / 20 / 18 | 23 | 1 |

- **Size is not cost.** `pages` is 50% of the lines and 89% of the checker's work. By lines it is 2.4
  times `domain`; by the checker's work, 15 times.
- **The checker's counts follow the time** (`pages` ≈ 69% of the milliseconds) and do not move between
  runs or machines. Milliseconds do, and a number that changes on every run cannot be tested or
  compared from one week to the next — the lesson of the CSS and router timing tests, which now count.
- **The order matters, so it is fixed.** A type is created once, by whichever file needs it first, so
  the first module checked pays for what others share. Checked in the program's own order, the app's
  types came to 2154 instead of 1881. Checked **in dependency order** — a module after every module it
  imports, the app last, and the files of one module by path — each module pays for itself given what
  it builds on, which is what a package built after its dependencies would pay. Reversing the file
  order inside each module then moved one count, the app's instantiations, by 1.5%; sorted by path,
  nothing moves.

**What one program cannot split.** All modules share one checker, so a type from a LIBRARY — a generic of
`@ramonda/core`, say — is created by the first module that uses it, and the modules after it get it
free. A package built on its own would pay for it again. So a module early in the order can look
heavier, and one late lighter, than each would alone; checking each module in a program
of its own would remove it, at the cost of a program per module.

The modules have no cycle (`modules-in-a-cycle` fails the run), so the dependency order exists. If one
is ignored while being fixed, the modules of that cycle are checked by name.

### The counters are internal

`getTypeCount()` and `getInstantiationCount()` are what `tsc --extendedDiagnostics` prints, but
TypeScript marks them internal: its declarations leave them out, and a version may rename them. The
measure reads them through a check, and a checker without them is refused with a sentence, never read
as zero — a table where every module weighs nothing would look like an answer.

### Weighed on the project's own program, not the rules'

Found building it. `ramonda-check` reads a narrowed program for its rules — the language's lib in place
of the project's, stand-ins for the DOM, no `@types` — because the rules need no more and it is cheaper.
A share of THAT is a share of a different type check: on `turniri-2`, `pages` came to 69% there and 89%
in the project's own, and its instantiations to 9845 instead of 58419. So `--modules` builds a second
program the way `tsc` does — the same tsconfig, the same style-block translation, the project's lib, the
real DOM — and weighs that one. On it, measuring before the rules is automatic; `analyzeProgram`, handed
a program by its caller, still weighs that program before any rule reads it.

### What it costs

A full semantic check of every file. `ramonda-check` does not run one today — it reads the program, it
does not report type errors — so this is on demand only, never on the default run.

**It is measured before the rules run.** The rules ask the checker for types as they go, and a type,
once created, is not created again. Measured after them, a module's count would be smaller by whatever
the rules happened to ask for, and would change whenever a rule did. Measured: with the type of every
identifier asked for first, `pages` fell from 66367 (types plus instantiations) to 1404 — 98% of it
gone, and the share meaningless.

## Where it is shown

- `ramonda-check --modules` prints the table before the verdict, heaviest first by check share, so the
  run's last line is still its verdict. The run still fails or passes on its reports alone.
- A TypeScript whose checker does not count is refused with a sentence and exit code 2, as for any
  project the run cannot read.
- `--json` with `--modules` adds a `modules` field: the same rows, with the raw counts beside the
  shares.
- Only where `src/modules/` exists; otherwise `--modules` says there are none and why.

## Questions, decided

1. **DECIDED: types plus instantiations.** Instantiations are most of the work in generic code
   (`pages`: 58419 against 7948 types) and about half of it in plain code (`domain`: 2279 against
   2063); in `ui`, nearly all of it is types. Either alone would hide one kind.
2. **DECIDED: no line in the default run.** The default run stays about faults, and the measure
   costs a type check.
3. **DECIDED: not in the MCP server's `check_project` yet** — add it once the table has been used on
   a real modular app and its columns have settled.

## Build order (once approved)

1. The measure: `moduleWeight(program, map)` — the rows, in dependency order, tested on a fixture whose
   modules cost visibly different amounts, and on the same fixture with its files in another order.
2. `--modules` and the `--json` field, and the docs: a section on the modules page and the flag in the
   `ramonda-check` reference.
