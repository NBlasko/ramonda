---
"@ramonda/check": minor
---

A new rule, `fresh-array-to-list`: `list()` handed an array built on every render — a literal, `.filter()`,
`.map()`, a `?? []` fallback, a local one line up — reported before anything runs, in `render()` and in a
row method alike. The runtime reports the same as `RMD020`, on the first render that runs twice. Silent in
a `@compute` or a `@memoized` member, where the array is built once.
