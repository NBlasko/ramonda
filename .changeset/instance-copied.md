---
"@ramonda/check": minor
"@ramonda/build": patch
---

`instance-copied` reports, as an error, a component or hook that copies itself — `{...this}`, `Object.assign(copy, this)`, `structuredClone(this)`. The copy carries the framework's own fields along with the app's, and with `@ramonda/build` the `@state` field's signal, so a write to the copy renders the original. Naming the fields, `{ items: this.items }`, reads the same with the build and without. A copy of an instance held in a variable is not reported: that needs the value's type.

`@ramonda/build`'s esbuild plugin hands its compile step to `@ramonda/css` with its own `stateModules`, so a file with a style block reads the same `@state` modules as one without.
