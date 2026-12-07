---
"@ramonda/check": patch
---

`field-set-by-an-event` reads six more ways an edit reaches a field while a commit runs: an element a ref's callback keeps in a field, an element handed to a function of the class's, a `const` holding `this.method.bind(this)`, a `@mounted` (or other commit) method a base class declares, a query's elements taken as an array — `Array.from(…)`, `[...…]`, then `filter`, `map` and the like — and a field's initializer. A base's commit method that the class extending it writes over is read as the class's own, and a `static` field is not read.
