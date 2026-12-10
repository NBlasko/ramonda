---
"@ramonda/check": minor
---

`dynamic-shape-in-hook-props` refuses two more shapes in a hook's props callback. Both have a plain way to write them, and both hide what runs while the callback does:

- **A getter or a setter in an object written in the callback.** It runs on a read or a write of its key, wherever that is. A getter at the TOP of the props the callback returns is still allowed: core reads it inside `use()`, and every rule counts it as run. Make the others methods of the class.
- **`this` in a function written in the callback**, a method of an object or a `function`. It gets the object it is called on and reaches every other member through it. Make it a method of the class, or call the other function by name.

The run model the props-callback rules share loses its cases for these shapes. A function written OUTSIDE the callback that uses its own `this` cannot be refused there. So an object in the callback is followed key by key only when none of its members can be one: a spread, a member whose type may be a function and is not an arrow or a function written there or a name holding an arrow (`run: modRun`, `run: c ? modRun : other`), or a member written after the object is built (`o.run = modRun`), makes every member one that may run.
