---
"@ramonda/build": minor
"@ramonda/core": minor
"@ramonda/css": patch
---

The build writes each `@state` field as its signal, held in a slot of the instance, and a getter and setter on the class — what `@state` does, with nothing defined on the instance as it is constructed, which was most of what a field cost: a component with five `@state` fields went from 6.5–6.7 µs to construct to 1.4–1.6 µs, and reading a field is several times faster (production build, node 24, measured side by side). You write `@state count = 0` as before. The compile now reads `.ts` modules too, for hooks and stores. With esbuild, `ramonda()` now loads a `.ts` or `.js` file that has a `@state` field to write, as it loads a `.tsx` file with JSX: esbuild hands a file to the first plugin that loads it, so a plugin of yours that loads `.ts` files too — coverage instrumentation, say — goes before `ramonda()` in `plugins`. A field it does not take — in a class expression, beside another decorator, `accessor`, or in a module that binds the name `state` again — keeps the decorator, which does the same. `ramonda({ stateModules })` names other modules whose `state` export is `@state`; core's own suite uses it.
