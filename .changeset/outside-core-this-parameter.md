---
"@ramonda/check": patch
---

A TypeScript `this` parameter is no longer taken as a function's first argument. `function (this: void, self: C)` handed to `this.use()` is read with `self` as the owner, so `cached-read-of-a-plain-field` and `field-read-before-it-is-declared` see it. A ref's callback and a query's `forEach` callback written that way are read by `field-set-by-an-event`, and a `@watchProp` selector by `watch-of-a-prop-that-is-not-there`. `compute-takes-no-arguments` no longer reports `@compute total(this: C)`, which takes no argument, and `unkeyable-memoized-argument` no longer reports a `this` parameter's type. `index-as-key` finds the index after a `this` parameter.
