---
"@ramonda/check": minor
---

New rule, `dynamic-shape-in-hook-props`: a hook's props callback that uses a shape hiding which of the owner's members it reads is refused.

The owner, `this` or the callback's parameter, may appear only as `self.member`, `self[key]`, the source of a declared destructure with named keys and no rest copy, as in `const { save } = self`, or a value in the props the callback returns, as in `form: this` or `owner: c ? this : undefined`: written at the return, in either arm of a branch, or held by a `const` whose one use is the return. Anywhere else it is handed on whole and refused, as in `const s = self`, `[self]`, `labelOf(self)`, `labelOf({ owner: self })`, `{ ...self }`, a default or a `for … of`. Read the members it needs instead, as in `labelOf(self.tick)`. A type that names it, as in `typeof self.load`, is not refused.

Also refused:

- `arguments`, in a `function` callback. Name the parameter;
- `super`. Give the base's member its own name and call it through `this`: `this.label()` would call an override;
- a computed key in a destructure of the owner itself, as in `const { [k]: v } = self` or the parameter's top level. Write `self[k]`, or name the member. One nested under a member, as in `{ props: { [k]: v } }`, is not refused, as `const { [k]: v } = self.props` is not;
- a class written in the callback. Declare it in the module;
- `this` or `super` where it is not the owner: in a `function` callback, or one written outside the class. The runtime calls the callback as a plain function, so `this` there is undefined. Use the parameter. A method handed as `this.build` is bound to the instance and is not refused.

`fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` read which members a callback uses. Each of these shapes turned a review round into a new branch of that question, and so did a list of shapes to refuse. A list of where the owner may appear is closed, so the set those rules follow stays closed.
