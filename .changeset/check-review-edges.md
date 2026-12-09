---
"@ramonda/check": minor
---

`fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` now count any use of the owner, or its props, in a hook's props callback as a read that can run it again. They no longer try to tell which uses reach a signal.

That question has no static answer. Methods, getters, helpers, aliases and `await` were followed, and then which helpers could be trusted, over thirteen review rounds. Every round found another way a function taken off the owner runs where the walk did not look: a nested destructure, a `let`, a method handed to `map`, a field holding a function from elsewhere. So the use itself is the read now: a member read, a method called, the owner handed to a function, destructured, compared.

**Still not counted:**

- a use inside what the value is made of, as in `key: ["todo", self.props.id]`, including through locals it is built from and a default it takes;
- a use inside a function in the props, at any depth: in an object, an array or markup, or held in a `const` object that is put in the props. It runs later, not while the callback does. A getter in the props does run, because reading the props runs it, and so does every function in an object that has a getter, which can reach them through `this`;
- a function the callback never runs, such as one only under `void`;
- a method or plain field handed to the hook as it is, as in `onSubmit: this.save`, `key: this.key`, or `onSubmit: save` from a destructured `({ save })`. Reading it runs no code. Only a method with no decorator, or a field written with a value, with no decorator and without `declare` or `accessor`. Never `props`, never under a spread, and never a member an installed base class declares, whose `.d.ts` hides a `@state`;
- `this` inside a `function` of its own, except in a method's computed name, which runs where the object is built;
- the owner named in a type, as in `typeof self.load`. An instantiation expression, `self.make<number>`, runs and counts.

**Newly reported:** a callback that uses a plain field any other way, as in `n: self.plain + 1`. A plain field is not a signal, so this callback does not really run again. The fix is the same as for a real read: `@StableProps`, `stableProps` where the context is created, or the literal outside the callback.

**Also:**

- the parameter destructured reads what it names at the call, so a name it takes that the value is not made of counts, and so does a rest copy;
- a local destructure of the owner's props, with the value made of one of its names, counts the names taken beside it;
- a local the value is made of that holds the owner or its props, as in `const s = self` or `const [s] = [self]`, counts where it is used beside the value;
- a nested destructure of an object or array written out there takes only the part it names, so a read beside that part counts.
