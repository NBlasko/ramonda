---
"@ramonda/check": minor
---

One run model for every rule that walks a hook's props callback. `clock-read-while-rendering`, `field-read-before-it-is-declared` and `cached-read-of-a-plain-field` now decide which functions run while the callback runs the same way `fresh-object-in-hook-props` does.

**Newly reported:** a read inside a function held in a local object and called in the callback, as in `const o = { now: () => Date.now() }; … at: o.now()`. It runs at once, so its clock read, its read of a field declared below, or its read of a plain field counts. So does a function in an object handed to any call but `Object.keys` or `Object.freeze`, as in `on: wrap({ run: () => self.late })`: the call may run it.

**No longer reported:** a clock read inside a function the callback hands to the hook in an array, as in `at: [() => Date.now()]`. The hook runs it later; the callback does not. A bag returned through a `let` or through `Object.freeze`, and a member of a local object handed over as it is, as in `on: o.run`, are handed over the same way. A function in a local object runs by its own key only: `o.id()` does not run `o.now`, unless a member of that object uses `this`, which reaches every other. A setter runs when its key is written, a getter when its key is read, written with `+=` or `++`, or its object spread — into the props, inline, or into markup — or returned. A getter written in the props themselves runs too: core reads the props inside `use()` and keeps what the getter gave. One nested deeper does not, since core reads only the top level; nor does a function beside a getter, unless that getter uses `this`.

`fresh-object-in-hook-props` reads what a value is made of more precisely. **Newly reported:** a bag returned through a `let` whose one use is the return, or through `Object.freeze`, as the `const` spelling already was. `function-built-in-hook-props` and `dynamic-shape-in-hook-props` take the same bag, so they now judge these two spellings too. **No longer reported:** a value built by a function declared in the callback and called there, which is made of that function's whole body. A `let` helper is made of every function given to it; and a value taken by a computed key, as in `const { [self.props.id]: picked } = BY_ID`, which is made of the key.

A plain field handed over as it is, as in `mode: self.mode`, is no longer taken as reading nothing when a subclass anywhere in the program, also one reached through a cast or a `const` holding a class, a cast or an alias, redeclares it as a `@state`, as a `@compute`, with a decorator of the app's own, or as an `accessor`: on that subclass's instances, reading it reads a signal. A `declare` that only narrows the type, and core's `@persist` alone, define nothing, and do not count. A mixin base, `extends withX(Base)`, is not followed.

`fresh-object-in-hook-props` walks a getter as the other rules do: one nested below the top of the props, or in a local nobody reads, is not run, so a read in it no longer makes the callback rerun.

Known boundaries, each a shape the run model takes as not run though it runs: a setter written by a destructuring assignment, as in `({ v: o.at } = src)`; a method using `this` copied in by a spread or attached after the object is written; and a `let` helper given a function by a destructuring or logical assignment.
