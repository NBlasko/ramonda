---
"@ramonda/check": minor
---

`dynamic-shape-in-hook-props` refuses two more shapes in a hook's props callback. Both have a plain way to write them, and both hide what runs while the callback does:

- **A getter or a setter in an object written in the callback.** It runs on a read or a write of its key, wherever that is. A getter at the TOP of the props the callback returns is still allowed: core reads it inside `use()`, and every rule counts it as run. The props are the object literal returned, written at the return or held by a `const` or `let` used only there; a getter in a local used anywhere else as well is refused. Make the others methods of the class.
- **`this` or `super` in the getter at the top of the props**, reported once per getter. Core reads that getter inside `use()`, and its `this` reaches the other members, which no rule follows from there. Call the other function by name, or make the getter a method of the class. A method of a local object, or a handler, may use `this`: a call of any member of a local object already counts them all as run, and a handler gets its `this` from whoever calls it.

The run model the props-callback rules share loses its cases for these shapes. It no longer follows a function in a local object by its key either: a call of any member counts them all as run; only testing a value, `if (o.size)`, `!o` or `typeof o.k`, runs nothing. Following each by its key missed a sibling run through a function written elsewhere, taken by a name, a spread, a branch or a later write, in every review round; the cost is that `o.id()` counts a handed-over `o.now` as run. Where that is reported, hold the two in separate locals.
