---
"@ramonda/check": patch
---

`fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` now see more reads that run a hook's props callback again, and fewer that do not.

**How the callback reaches the owner and its props:**

- through `this`, the parameter, or a local alias such as `const s = self` or `const p = self.props`;
- through a destructure, in the parameter or in a local. A destructure reads what it names at that point, whether or not it is used: `({ tick: _unused })`, `({ props: { page } })`, `const { tick } = self`. A later use of the binding reads nothing more. A hook field it takes is read where it is used;
- through what a destructure takes beside the binding a value is made of. With `const { id, page } = self.props` and a key made of `id`, moving `page` rebuilds the key with nothing in it changed;
- through the owner's rest copy, `({ ...all })`, or a spread `{ ...self }`. Each copies every `@state`;
- handed to a function whose parameter destructures it. The signature names what is read. Any other handing is refused by `owner-handed-on-in-hook-props` and counted as a read.

**How a member is named:** `.x`, `.#x`, `["x"]`, or a quoted or literal computed destructure key.

**What runs a member:**

- a getter runs on any read, including when a destructure takes it, and again when it is read later;
- a method or an arrow-function field runs when it is called, in any of these ways: `x()`, `(x)()`, `.call`, `.apply` or `.bind()()`;
- the implementation behind overloads is followed;
- an arrow field taken off the parameter or the rest copy is followed when called.

**Only what runs while the callback runs counts**, in an own method and in a function written in the callback:

- an `async` function, up to the first `await` that always runs. An `await` in an `if` or `?:` arm, a loop body, a `case`, a `catch`, after `&&`, `||` or `??`, or in an optional chain's arguments may not run, so the walk goes on. A `for await`, and an `await` in a `for` condition, always wait once;
- a generator, only when what it hands back is iterated where it is made: spread, `for…of`, `yield*`, an array destructure, `.next()`, or handed to a call;
- a nested function, where it is called. It is silent only in the shapes known not to run: a declaration or a local never called or handed on, or called only from a function in the props; one handed back when the caller does not call it; a statement on its own; a function in a local array nothing uses; and a function in an object that is never called off it. Every other shape counts, such as an arm of `?:`, a `let` assigned later, or a `Promise` executor;
- an object handed to the app's own function may have its functions called. One handed to the library's, such as `Object.keys`, does not.

**No longer reported:**

- `props` taken whole without being handed on: compared, or spread into a copy;
- a method that is handed over without being called;
- a method taken off its owner and then called. It has no `this`, so it throws rather than reading anything;
- a setter that is assigned to, including through a destructuring assignment;
- a static member that shares a name with something on the instance;
- a default in a destructure, when the value is made of that binding;
- a generator called and not iterated, and a function returned or stored and not called.

**Measured in core:** the callback ran again for `({ tick: _unused })`, for `({ props: { page } })` and for an owner rest copy. It did not run again for `({ props: _p })` or for a rest copy of the props.
