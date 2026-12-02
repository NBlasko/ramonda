---
"@ramonda/check": minor
---

`ramonda-check --modules` weighs each module: its files, its lines, its share of the type check, and
how many other modules it imports and is imported by, heaviest first. The share is counted, not timed —
the types and instantiations the checker creates — on a program built the way `tsc` builds it, each
module after the modules it imports, so the same project gives the same table on every run. It changes
nothing about the run's verdict or exit code. `--json --modules` adds the rows as a `modules` field, and
`analyzeProject(tsconfig, { weigh: true })` and `analyzeProgram(program, notes, { weigh: true })` return
them.
