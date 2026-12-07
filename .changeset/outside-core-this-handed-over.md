---
"@ramonda/check": patch
---

A `function` handed the component as its `this` is now read as the component's: an array method's `thisArg` (`rows.map(function () {…}, this)`), `Array.from`'s, `.call(this)`, `.apply(this)` and `.bind(this)`. `cached-read-of-a-plain-field` sees a `@compute` reading a plain field through one, and `hook-used-outside-a-field` reports `this.use()` inside one, which the runtime refuses with RMD063.
