---
"@ramonda/core": minor
"@ramonda/check": minor
---

`Active` answers which row is the active one, so that a change runs only the rows whose answer changed.
`private active = this.use(Active, () => ({ value: this.selected }))`, then `this.active.is(row.id)` in
the row: each row reads a signal of its own key, and a move from one row to another runs those two. A write
asks for the owner's update and the keys move there, before its rows; `is` asked from a handler or a server
render reads the value as it is now and keeps nothing. In js-framework-benchmark's table of 1,000 rows, a
click that selects a row takes 9.6 ms of script, against 21.3 ms with `this.selected === row.id` written in
the row (a Ryzen 5 2500U laptop, Chrome 152). `ramonda-check` reports that comparison as the new
`row-compares-a-shared-value`: a strict equality, or a `switch`, between a row's key and a `@state`, a
`@compute`, a prop, a hook's state or a getter over any of them, followed into a method of the same class.
