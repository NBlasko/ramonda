---
"@ramonda/check": patch
---

`row-compares-a-shared-value` no longer advises `Active.is` inside a `@memoized` helper, where it gains nothing. A memo reads outside the row's build, so `is` asked there is the plain comparison: measured on 100 rows, a move still ran all 100. Reached through a `@memoized` member, the report now says to ask `is` in the row — or in a helper that is not memoized — and hand the answer on, which ran 2.
