---
"@ramonda/check": minor
---

One run model for every rule that walks a hook's props callback. `clock-read-while-rendering`, `field-read-before-it-is-declared` and `cached-read-of-a-plain-field` now decide which functions run while the callback runs the same way `fresh-object-in-hook-props` does.

**Newly reported:** a read inside a function held in a local object and called in the callback, as in `const o = { now: () => Date.now() }; … at: o.now()`. It runs at once, so its clock read, its read of a field declared below, or its read of a plain field counts.

**No longer reported:** a clock read inside a function the callback hands to the hook in an array, as in `at: [() => Date.now()]`. The hook runs it later; the callback does not.

`fresh-object-in-hook-props` reads what a value is made of more precisely:

- **Newly reported:** a literal a condition only chooses, as in `conf: self.tick > 0 ? { dense: true } : { dense: false }` or `conf: self.tick > 0 && { dense: true }`. Each run builds an equal new one, whatever the condition reads.
- **No longer reported:** a value built by a function declared in the callback and called there, which is made of what that function reads; and a value taken by a computed key, as in `const { [self.props.id]: picked } = BY_ID`, which is made of the key.

A plain field handed over as it is, as in `mode: self.mode`, is no longer taken as reading nothing when a subclass anywhere in the program redeclares it as a `@state`: on that subclass's instances, reading it reads a signal.
