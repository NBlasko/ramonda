---
"@ramonda/check": minor
"@ramonda/build": patch
---

`instance-copied` reports, as an error, a component or hook that copies itself — `{...this}`, `<Row {...this} />`, `Object.assign(copy, this)`, `structuredClone(this)`. The copy carries the framework's own fields along with the app's, and with `@ramonda/build` the `@state` field's signal, so a write to the copy renders the original. It reports, the same way, a component or hook that reads or deletes its own properties — `JSON.stringify(this)`, `for…in this`, `delete this.field`, `this.hasOwnProperty`, `this.propertyIsEnumerable`, and over `this` `Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `getOwnPropertyDescriptors`, `getOwnPropertySymbols`, `getOwnPropertyDescriptor`, `hasOwn`, `Reflect.ownKeys`, `getOwnPropertyDescriptor`, `deleteProperty`, with or without a type around `this`, and for `JSON.stringify` and `structuredClone` with `this` inside an array or object literal given to them: with the build a `@state` field is not one of the instance's own properties and with the decorator it is, so each answers differently between the two. Naming the fields, `{ items: this.items }`, reads the same with the build and without. A copy or read of an instance held in a variable, or nested in another object, is not reported: that needs the value's type.

`@ramonda/build`'s esbuild plugin hands its compile step to `@ramonda/css` with its own `stateModules`, so a file with a style block reads the same `@state` modules as one without.
