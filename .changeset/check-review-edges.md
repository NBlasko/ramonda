---
"@ramonda/check": patch
---

Four reads that run a hook's props callback again are seen by `fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering`:

- what a destructure takes beside the binding a value is made of — `const { id, page } = self.props` with a key made of `id`, where moving `page` rebuilds it with nothing in it changed;
- a method called or a plain getter read through the owner — `page: this.currentPage()`;
- the owner destructured in the parameter, which reads what it names at the call whether or not it is used — `({ tick: _unused })`;
- the owner's rest copy, `({ ...all })`, which reads every `@state` it copies.

The last two were measured in core: the callback ran again when that state moved.
