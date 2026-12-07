---
"@ramonda/check": patch
---

`fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` now see more reads that run a hook's props callback again:

- what a destructure takes beside the binding a value is made of. With `const { id, page } = self.props` and a key made of `id`, moving `page` rebuilds the key with nothing in it changed;
- a method called or a plain getter read through the owner, written in any of these ways:
  - `page: this.currentPage()`;
  - a `#private` method;
  - a bracketed key such as `this["cur"]()`;
  - an arrow-function field;
  - the implementation behind overloads;
  - a getter whose result is called;
- the owner or its props destructured, which reads what it names at that point, whether or not it is used. This applies in the parameter, as in `({ tick: _unused })` and `({ props: { page } })`, and in a local, as in `const { tick } = self`;
- the owner's rest copy, `({ ...all })`, which reads every `@state` it copies.

Some shapes are no longer reported:

- `props` taken whole off the owner and never read from, including `self.props` passed on whole;
- a method that is handed over without being called;
- a setter that is assigned to, including through a destructuring assignment;
- a static member that shares a name with something on the instance.

The destructures and the rest copies were measured in core. The callback ran again for `({ tick: _unused })`, for `({ props: { page } })` and for an owner rest copy. It did not run again for `({ props: _p })` or for a rest copy of the props.
