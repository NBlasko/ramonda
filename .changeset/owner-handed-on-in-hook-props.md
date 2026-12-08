---
"@ramonda/check": minor
---

New rule, `owner-handed-on-in-hook-props`: a hook's props callback that uses the whole owner, or all of its props, while it runs is refused. Handing it to a function is refused, as in `labelOf(self)`, `pageOf(self.props)` or `new Formatter(self)`. So is any use outside a closed list, as in `self ?? fallback`, `[self]`, `({ count } = self)` or `let s = self`, a key only known at run time, as in `self[key]`, and a call through the owner, or through a name taken from it, to a function that is not one of its own methods or the language's built-ins, as in `self.tools.run()` or `tools.run()`. A method of an installed package counts: it may run what the app handed it. The list allows a member read by name, a destructure by name at any depth, a `const` name, a spread into the props, a comparison with `===`, `void`, a value in the props, and the owner as `this` of its own method, called there (`self.label.call(self)`, `self.label.bind(self)()`). A rest copy of the owner, `const { ...all } = self`, is held to the same list. Comparing through a function, as in `Object.is(self, other)`, is handing it on and is refused. The callback runs again when something it read moves. What such a function reads is in its body, and in whatever that body hands it on to, so it is not visible where the callback is.

Write the reads out instead:

- hand over the values, as in `labelOf(self.count)`;
- a helper shared between components declares what it reads in its signature, as in `function labelOf({ count }: { count: number })`. That is not refused when each name is a value: a `@state`, a `@compute`, a getter, a plain field holding plain data, or `props` destructured in turn. No name may be computed at run time, the helper may not read `arguments`, and it must be a `const`, a function declaration or a `readonly` field. A method, or a function kept in an object, can be replaced before it is called. A method, a field holding a function or a call's result, or a rest copy names something whose reads are in its body again;
- a value one class derives is a `@compute`;
- a call that needs the owner only later goes inside a function in the props, as in `onReset: () => resetFrom(self)`. It runs then, not while the callback does. The function may sit in a nested object, an array or markup. The props may be chosen by `?:`, `||` or `??`, or held in a `const` whose one use is the `return`.

`fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` count a refused handing as a read.
