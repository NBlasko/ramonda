---
"@ramonda/check": minor
---

`fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` now count any use of the owner, or its props, in a hook's props callback as a read that can run it again. They no longer try to tell which uses reach a signal.

That question has no static answer. Methods, getters, helpers, aliases and `await` were followed, and then which helpers could be trusted, over thirteen review rounds. Every round found another way a function taken off the owner runs where the walk did not look: a nested destructure, a `let`, a method handed to `map`, a field holding a function from elsewhere. So the use itself is the read now: a member read, a method called, the owner handed to a function, destructured, compared.

**Still not counted:**

- a use inside what the value is made of, as in `key: ["todo", self.props.id]`, including through locals it is built from and a default it takes. Not for `function-built-in-hook-props`: there any use where the callback runs counts, what the function is built of too;
- a use inside a function in the props, at any depth: in an object, an array or markup, or held in a `const` object or markup that is put in the props. A function that calls itself runs only when something else calls it. It runs later, not while the callback does. A getter in the props does run, because reading the props runs it, and so does every function in an object that has a getter, which can reach them through `this`;
- a function the callback never runs, such as one only under `void`;
- the owner itself handed to the hook as it is, and a method or plain field handed as it is, as in `onSubmit: this.save`, `onSubmit: this["save"]` or a `const` key that holds `"save"`, `key: this.key`, or `onSubmit: save` from a destructured `({ save })` or `const { save } = self`. Reading it runs no code. Only a method with no decorator, or a field written with a value, with no decorator and without `declare` or `accessor`. Never `props`, never under a spread, and never a member an installed base class declares, whose `.d.ts` hides a `@state`;
- `this` inside a `function` or class of its own, except where the object or class is built: a method's or member's computed name, a class's `extends`, and a decorator, on the class, a member or a method;
- the owner named in a type, as in `typeof self.load`. An instantiation expression, `self.make<number>`, runs and counts.

**A known boundary:** a method or plain field handed over as it is is judged on the class that writes the `use` and its bases. A subclass that redeclares it as a `@state` or a `@compute` is not seen.

**Newly reported:** a callback that uses a plain field any other way, as in `n: self.plain + 1`, and one that uses a value read off the owner both in the value and beside it, as in `const id = self.props.id` with `conf: ["todo", id]` and `n: id.length`. Neither reads a signal the value does not, so this callback does not really run again. The fix is the same as for a real read: `@StableProps`, `stableProps` where the context is created, or the literal outside the callback. Also newly reported: `onPick: self.pick.bind(self)` in `function-built-in-hook-props` — hand `self.pick` over, as its advice says; and a use inside a method of a class written in the callback, which counts as if it ran, since `new K().m()` may run it. `clock-read-while-rendering` counts uses the same way for a clock read in the callback; its fix stays: read the clock in `@created`.

**Also:**

- one finder for a props callback, shared by every rule that reads one: written at the `use`, or handed by name as a variable holding an arrow or `function`, a declared function (the implementation of an overloaded one), `function () {…}.bind(this)`, or a method, `this.build`. `field-read-before-it-is-declared`, `unknown-hook-option` and `ref-built-where-it-cannot-be-kept` read a callback handed by name now too;
- one finder for the props a callback returns, so a bag held by a `const` declared in the callback, or chosen by a branch, is checked by `fresh-object-in-hook-props` and `function-built-in-hook-props` too;
- `this` is taken for the owner only in an arrow written in the class, or in a method handed as `this.build`, which core binds. In a `function` callback, or one written outside the class, it is undefined at run time, and `field-read-before-it-is-declared` and `cached-read-of-a-plain-field` no longer report a read off it;
- the parameter destructured, and a local destructure of the owner itself, reads what it names, so a name it takes that the value is not made of counts, and so does a rest copy, under a default too;
- a local destructure of the owner's props, with the value made of one of its names, counts the names taken beside it;
- a local the value is made of whose source uses the owner in any way, as in `const s = self`, `const [s] = [self]` or `const s = c ? self : other`, counts where it is used beside the value. A member read off such a local is never taken for a method or plain field handed over as it is: it may hold the props;
- a destructure of an object or array written out there takes only the part it names, at any depth. A read beside that part counts, and so does a read beside a spread there. A name taken beside the value from something the owner reaches counts, through such a literal too.
