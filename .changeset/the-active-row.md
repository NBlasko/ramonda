---
"@ramonda/core": minor
"@ramonda/check": minor
---

`Active` answers which row is the active one, so that a change runs only the rows whose answer changed.
`private active = this.use(Active, () => ({ value: this.selected }))`, then `this.active.is(row.id)` in
the row: each row reads a signal of its own key, and a move from one row to another runs those two. The
answer moves in the write itself; a read nothing records — an event handler, a server render — compares
with the value as it is now and keeps nothing. In js-framework-benchmark's table of 1,000 rows, a click
that selects a row takes 9.3 ms of script, against 21.5 ms with `this.selected === row.id` written in the
row. `ramonda-check` reports that comparison as the new `row-compares-a-shared-value`: a strict equality, or a `switch`, between a row's key and a `@state`, a
`@compute`, a getter, a prop or a hook's state, followed into a method of the same class.
