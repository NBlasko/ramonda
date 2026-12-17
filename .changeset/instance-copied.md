---
"@ramonda/check": minor
"@ramonda/build": patch
---

`instance-copied` reports, as an error, a component or hook that copies itself — `{...this}`, `Object.assign(copy, this)`, `structuredClone(this)`. The copy carries the framework's own fields along with the app's, and with `@ramonda/build` the `@state` field's signal, so a write to the copy renders the original. It reports, the same way, a component or hook that reads its own properties as a whole — `JSON.stringify(this)`, `Object.keys`, `Object.values`, `Object.entries`, `Object.getOwnPropertyNames`, `Object.getOwnPropertyDescriptors`, `Reflect.ownKeys` over `this`, `for…in this`: with the build a `@state` field is not among the instance's own properties, so these leave it out, while with the decorator they include it. Naming the fields, `{ items: this.items }`, reads the same with the build and without. A copy or read of an instance held in a variable, or nested in another object, is not reported: that needs the value's type.

`@ramonda/build`'s esbuild plugin hands its compile step to `@ramonda/css` with its own `stateModules`, so a file with a style block reads the same `@state` modules as one without.
