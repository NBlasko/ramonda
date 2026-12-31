---
"@ramonda/core": patch
---

A component renders again when something changes that it read through a function it was given. `<Table row={this.row} />` hands over the same method on every render, so where `Table` calls `this.props.row(item)` in its own `render()` and `row` reads the parent's `@state`, props, `@compute` or context, the page kept the first value. The same goes for `fallback` of an `ErrorBoundary`, for a hook's props and for a subscription that read one. A `list()` handed the method did hear it, and still does so row by row.
