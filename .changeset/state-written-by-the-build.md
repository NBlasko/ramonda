---
"@ramonda/build": minor
"@ramonda/core": minor
"@ramonda/css": patch
---

The build writes each `@state` field as its signal, held in a slot of the instance, and a getter and setter on the class — what `@state` does, with nothing defined on the instance as it is constructed, which was most of what a field cost: a component with five `@state` fields went from 7.1–7.5 µs to construct to about 0.5 µs, and reading a field is several times faster (production build, node 24). You write `@state count = 0` as before. The compile now reads `.ts` modules too, for hooks and stores. A field it does not take — in a class expression, beside another decorator, `accessor`, or in a module that binds the name `state` again — keeps the decorator, which does the same. `ramonda({ stateModules })` names other modules whose `state` export is `@state`; core's own suite uses it.
