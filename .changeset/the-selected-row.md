---
"@ramonda/core": minor
"@ramonda/check": minor
---

`list()` takes a `matchKey`: `list(this.rows, this.row, { matchKey: this.selected })`, and the row method is
handed whether its `key` is that value — `row(row: Row, selected: boolean)`. The list compares in the render
that hands it a new `matchKey` and runs again only the rows whose answer changed, the one that was selected
and the one that is now; an array of keys does the same for several rows at a time, and a new array holding
the same keys is no change. In js-framework-benchmark's table of 1,000 rows, a click that selects a row takes
9.2 ms of script, against 22.5 ms with `this.selected === row.id` written in the row (a Ryzen 5
2500U laptop, Chrome 152). `ramonda-check` reports that comparison as the new `row-compares-a-shared-value`: a
strict equality, or a `switch`, between a row's key and a `@state`, a `@compute`, a prop, a hook's state or a
getter over any of them, followed into a method of the same class.
