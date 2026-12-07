---
"@ramonda/check": patch
---

`method-written-over` now reads a field holding a `function` as the instance's — `onDone = function () { this.submit = … }` — as the cached-read rules already did, and both read a write through element access, `this["submit"] = …`. A `function` whose `this` is declared as another type is still its own.
