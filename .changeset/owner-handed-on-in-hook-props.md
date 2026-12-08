---
"@ramonda/check": minor
---

New rule, `owner-handed-on-in-hook-props`: a hook's props callback that hands the whole owner, or all of its props, to a function while it runs is refused, as in `labelOf(self)`, `pageOf(self.props)` or `new Formatter(self)`. The callback runs again when something it read moves. What such a function reads is in its body, and in whatever that body hands it on to, so it is not visible where the callback is.

Write the reads out instead:

- hand over the values, as in `labelOf(self.count)`;
- a helper shared between components declares what it reads in its signature, as in `function labelOf({ count }: { count: number })`. That is not refused;
- a value one class derives is a `@compute`;
- a call that needs the owner only later goes inside a function in the props, as in `onReset: () => resetFrom(self)`. It runs then, not while the callback does.

`fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` count a refused handing as a read.
