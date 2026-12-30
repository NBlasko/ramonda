---
"@ramonda/check": minor
---

`ramonda-check --fix` writes a field that holds an arrow function reading `this` as a method: `onPick = (id) => this.select(id)` becomes `onPick(id) { return this.select(id); }`. A field with a type of its own, a `#private` one, one that is written over, or one in a class with a base of the app's own is still only reported.
