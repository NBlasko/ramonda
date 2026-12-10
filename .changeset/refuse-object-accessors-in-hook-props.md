---
"@ramonda/check": minor
---

`dynamic-shape-in-hook-props` refuses two more shapes in a hook's props callback. Both have a plain way to write them, and both hide what runs while the callback does:

- **A getter or a setter in an object written in the callback.** It runs on a read or a write of its key, wherever that is. A getter at the TOP of the props the callback returns is still allowed: core reads it inside `use()`, and every rule counts it as run. Make the others methods of the class.
- **`this` in a method of an object written in the callback**, a getter at the top of the props included. It is that object, and reaches every other member through it. Make it a method of the class, or call the other function by name. A `function` handed elsewhere, such as an element's handler whose `this` is the element, is not this shape.

The run model the props-callback rules share loses its cases for these shapes. It no longer follows a function in a local object by its key either: a call of any member counts them all as run. Following each by its key missed a sibling run through a function written elsewhere, taken by a name, a spread, a branch or a later write, in every review round; the cost is that `o.id()` counts a handed-over `o.now` as run.
