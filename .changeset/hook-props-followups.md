---
"@ramonda/check": minor
---

One run model for every rule that walks a hook's props callback. `clock-read-while-rendering`, `field-read-before-it-is-declared` and `cached-read-of-a-plain-field` now decide which functions run while the callback runs the same way `fresh-object-in-hook-props` does.

**Newly reported:** a read inside a function held in a local object and called in the callback, as in `const o = { now: () => Date.now() }; … at: o.now()`. It runs at once, so its clock read, its read of a field declared below, or its read of a plain field counts. So does a function in an object handed to any call but `Object.keys` or `Object.freeze`, as in `on: wrap({ run: () => self.late })`: the call may run it.

**No longer reported:** a clock read inside a function the callback hands to the hook in an array, as in `at: [() => Date.now()]`. The hook runs it later; the callback does not. A bag returned through a `let` or through `Object.freeze`, and a member of a local object handed over as it is, as in `on: o.run`, are handed over the same way. A function in a local object runs by its own key only: `o.id()` does not run `o.now`. A setter runs when its key is written, a getter when its key is read or its object spread. A getter written in the props themselves runs too: core reads the props inside `use()` and keeps what the getter gave. One nested deeper does not, since core reads only the top level; nor does a function beside a getter, unless that getter uses `this`.

`fresh-object-in-hook-props` reads what a value is made of more precisely. **Newly reported:** a bag returned through a `let` whose one use is the return, as the `const` spelling already was. **No longer reported:** a value built by a function declared in the callback and called there, as a `function` or held by a `const`, which is made of what that function returns; and a value taken by a computed key, as in `const { [self.props.id]: picked } = BY_ID`, which is made of the key.

A plain field handed over as it is, as in `mode: self.mode`, is no longer taken as reading nothing when a subclass anywhere in the program, also one reached through a `const` holding a class or a cast, redeclares it as a `@state`, as a `@compute`, with a decorator of the app's own, or as an `accessor`: on that subclass's instances, reading it reads a signal. A `declare` that only narrows the type, and core's `@persist` alone, define nothing, and do not count. A mixin base, `extends withX(Base)`, is not followed.
