---
"@ramonda/check": minor
---

New rule, `dynamic-shape-in-hook-props`: a hook's props callback that uses a shape hiding which of the owner's members it reads is refused. The shapes are:

- `arguments`, in a `function` callback. Name the parameter;
- `super`. Call through `this`;
- a computed key in a destructure of the owner, as in `const { [k]: v } = self`. Write `self[k]`, or name the member;
- a class written in the callback. Declare it in the module;
- a local that holds the owner whole, as in `const s = self`, `const [s] = [self]` or `s = c ? self : other`. Use the parameter or `this` itself.

A destructure of the owner, as in `const { save } = self`, names what it takes and is not refused.

`fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` read which members a callback uses. Each of these shapes turned a review round into a new branch of that question. Refusing them keeps the set of shapes those rules follow closed.
