---
"@ramonda/check": minor
---

One run model for every rule that walks a hook's props callback. `clock-read-while-rendering`, `field-read-before-it-is-declared` and `cached-read-of-a-plain-field` now decide which functions run while the callback runs the same way `fresh-object-in-hook-props` does.

**Newly reported:** a read inside a function held in a local object and called in the callback, as in `const o = { now: () => Date.now() }; … at: o.now()`. It runs at once, so its clock read, its read of a field declared below, or its read of a plain field counts. So does a function in an object handed to any call but `Object.keys` or `Object.freeze`, as in `on: wrap({ run: () => self.late })`: the call may run it.

**No longer reported:** a clock read inside a function the callback hands to the hook in an array, as in `at: [() => Date.now()]`. The hook runs it later; the callback does not. A bag returned through a `let` or through `Object.freeze`, and a member of a local object handed over as it is, as in `on: o.run`, are handed over the same way. So is a getter in the props: it runs when the hook reads them, and what it reads is never kept.

`fresh-object-in-hook-props` reads what a value is made of more precisely. **No longer reported:** a value built by a function declared in the callback and called there, which is made of what that function reads; and a value taken by a computed key, as in `const { [self.props.id]: picked } = BY_ID`, which is made of the key.

A plain field handed over as it is, as in `mode: self.mode`, is no longer taken as reading nothing when a subclass anywhere in the program redeclares it as a `@state`, or with any other decorator or as an `accessor`: on that subclass's instances, reading it reads a signal. A `declare` that only narrows the type emits nothing, and does not count.
