---
"@ramonda/check": minor
---

New rule, `owner-handed-on-in-hook-props`: a hook's props callback may use the whole owner, or all of its props, only on a closed list, while it runs. The callback runs again when something it read moves, so what it reads has to be written where it is.

The list:

- read a member by name, as in `self.tick` or `self["tick"]`;
- call one of its own methods, or a field holding an arrow or function written there;
- destructure it by name, at any depth, or give it a `const` name. Both are held to the same list, a rest copy `const { ...all } = self` too;
- spread it into an object or markup, `{ ...self }` or `<div {...self} />`;
- compare it with `===` or `!==`, or `void` it;
- put it in the props as a value, at any depth.

Everything else is refused:

- handing it to any function or constructor, as in `labelOf(self)`, `pageOf(self.props)` or `new Formatter(self)`. That includes a helper whose signature names what it reads, such as `function labelOf({ count }: { count: number })`, because the function called may not be the one written;
- `.call`, `.apply` or `.bind` on a member;
- `self ?? fallback`, `[self]`, `[...self]` (which runs its iterator), `self == x` (which runs `toString`), `({ count } = self)`, `let s = self`, and a key only known at run time, as in `self[key]`;
- a call through the owner, or through a name taken from it, to a function that is not one of its own methods or the language's built-ins, as in `self.tools.run()` or `tools.run()`. A method of an installed package counts: it may run what the app handed it.

Write the reads out instead:

- hand over the values, as in `labelOf(self.count)`. A helper shared between components takes them as parameters;
- a value one class derives is a `@compute`;
- a call that needs the owner only later goes inside a function in the props, as in `onReset: () => resetFrom(self)`. It runs then, not while the callback does. The function may sit in a nested object, an array or markup. The props may be chosen by `?:`, `||` or `??`, or held in a `const` whose one use is the `return`.

`fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` count a refused use as a read.
