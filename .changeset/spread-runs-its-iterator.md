---
"@ramonda/check": minor
---

The props-callback rules, `fresh-object-in-hook-props` among them, count a spread as running the iterator of what it spreads. `seed: [...o]`, where `o` is an object written in the callback with a generator under `[Symbol.iterator]`, was read as only handed over, so a clock read, a read of a field declared below or a read of a plain field inside it went unreported. Any spelling of the key counts, an alias included, and a cast on the object does not hide it. Only a spread of what is PROVABLY an object written in the callback counts: an object literal, past casts and `Object.freeze`, in an arm of a branch, `??`, `||` or the right of `&&`, or behind a `const` or a member that leads to one. Only that object's own members count, not a handler nested a level inside it. Anything else is still read as handed over, so an array, one that may be missing, or a `let` array runs nothing, as before.

Known boundary: an iterable written outside the callback, or given its iterator after it is built, is not followed into its iterator.
