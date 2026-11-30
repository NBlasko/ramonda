---
"@ramonda/core": minor
"@ramonda/check": minor
---

`Active` answers which row is the active one, as Solid's `createSelector` does:
`private selection = this.use(Active, () => ({ value: this.selectedId }))`, then
`this.selection.is(item.id)` in the row. A row asking `is` while it is built listens to its own key alone, so a
move of the value builds again only the rows that asked about the old key and the new one. The value is read once
in the owner's update, after its `@watchProp`s, and the two keys' rows are marked there. Outside a list row `is`
is exactly `value === key`. The key's type is the value's, taken from the callback; when the key can hold what
the value's type cannot, name a type that holds both — `Active<string>` for a `string` id against a literal
union, `Active<number | undefined>` for an optional id against a `number`. In js-framework-benchmark's table of
1,000 rows, a click that selects a row takes 9.0 ms of script, against 21.4 ms with
`this.selectedId === row.id` written in the row (a Ryzen 5 2500U laptop, Chrome 152). `ramonda-check` reports
that comparison as the new `row-compares-a-shared-value`: a strict equality, or a `switch`, between a value the
row computes and a `@state`, a `@compute`, a prop, a hook's state or a getter over any of them, followed into a
method of the same class. `Active` is used as it is: a class that extends it throws, in every build, as the
new `RMD065`.
