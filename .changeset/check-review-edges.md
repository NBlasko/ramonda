---
"@ramonda/check": patch
---

`fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` now see more reads that run a hook's props callback again, and fewer that do not.

**How the callback reaches the owner and its props:**

- through `this`, the parameter, or a `const` alias such as `const s = self` or `const p = self.props`;
- through a destructure, in the parameter or in a local, matched by the key itself, so `["id"]` and `id` are one key, in the parameter as in a local. A destructure reads what it names at that point, whether or not it is used: `({ tick: _unused })`, `({ props: { page } })`, `const { tick } = self`. A later use of the binding reads nothing more. A hook field it takes is read where it is used;
- through what a destructure takes beside the binding a value is made of. With `const { id, page } = self.props` and a key made of `id`, moving `page` rebuilds the key with nothing in it changed;
- through the owner's rest copy, in the parameter `({ ...all })` or in a local `const { ...all } = self`, or a spread into the props, `{ ...self }` or `<div {...self} />`. Each copies every `@state`, and a hook field read off the copy, or destructured from it, is read. A spread anywhere else is refused;
- handed to any function. That is refused by `owner-handed-on-in-hook-props` and counted as a read.

**How a member is named:** `.x`, `.#x`, `["x"]` (a cast around the key too), or a quoted or literal computed destructure key.

**What runs a member:**

- a getter runs on any read, including when a destructure takes it, and again when it is read later;
- a method or an arrow-function field runs when it is called, as `x()` or `(x)()`. `.call`, `.apply` or `.bind` on a member, and a call to a member holding anything else, is refused by `owner-handed-on-in-hook-props` and counted as a read;
- the implementation behind overloads is followed;
- an arrow field taken off the parameter or the rest copy is followed when called.

**What runs while the callback runs** is a closed list. It is not a model of the program. It applies in an own method and in a function written in the callback:

- an `async` function stops at an `await` that is a statement of its body, or at a `for await`. Any other `await` lets the walk go on, one in a `try` too, because its `catch` or `finally` may run first. A function declared after the `await` is hoisted, so it counts where it is called: before the `await`, it runs; after it, it does not;
- a function written in the callback does not run when it is a value in the props, at any depth: in an object, an array or markup, or through `Object.keys`. The props are what is returned: through `?:`, `||` or `??`, or a `const` whose one use is the `return`. A getter written in the props does run, because reading the props runs it, and so does what it calls. A function held in an object or array in a `const` counts as that `const` is used: put in the props, it does not run. It also does not run when every use of the local holding it is `void`, a statement on its own, or a comparison. Every other function counts as run, called or not. A generator counts once it is called;
- an object handed to any call may have its functions called, except through `Object.keys`.

**No longer reported:**

- `props` taken whole without being handed on: compared, or spread into a copy;
- a method that is handed over without being called;
- a method taken off its owner and then called. It has no `this`, so it throws rather than reading anything;
- a setter that is assigned to, including through a destructuring assignment;
- a static member that shares a name with something on the instance;
- a default in a destructure, when the value is made of that binding;
- a function in the props, however deep.

**Measured in core:** the callback ran again for `({ tick: _unused })`, for `({ props: { page } })` and for an owner rest copy. It did not run again for `({ props: _p })` or for a rest copy of the props.
