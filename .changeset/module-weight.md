---
"@ramonda/check": minor
---

`ramonda-check --modules` weighs each module and the app: files, lines, the share of the type check, how
many modules each imports, and how many modules import it, heaviest first. The share is counted, not
timed — the types and instantiations the checker creates — on a program built the way `tsc` builds it,
each module after the modules it imports, so the same project gives the same table on every run. It
changes nothing about the run's verdict or exit code; a TypeScript whose checker does not count the types
it creates cannot be weighed, and is refused with a sentence and exit code 2. `--json --modules` adds the
rows as a `modules` field, and `analyzeProject(tsconfig, { weigh: true })` and `analyzeProgram(program,
notes, { weigh: true })` return them.
