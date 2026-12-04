---
"@ramonda/check": patch
---

`row-compares-a-shared-value` reads more of how a row is written: a value read through a local
(`const sel = this.selected`, `const { selected } = this`, `const { current } = this.props`), a
comparison in a callback handed to an array's own method (`row.tags.some((tag) => tag === this.selected)`),
a row handed as `this.row.bind(this)` or `this["row"]`, a `this` parameter, an overloaded helper and one
reached through `super`. It no longer reports the outer class's row for a class declared inside a
method, nor a `function` row, whose `this` is not the component.

It also no longer reports a row that reads the value some other way too — shows it, or asks
`here.startsWith(…)` — since that row goes on reading it with `Active`, and the advice gains nothing.
