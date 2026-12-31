---
"@ramonda/core": patch
---

A component renders again when something changes that it read through a function it was given. `<Table row={this.row} />` hands over the same method on every render, so where `Table` calls `this.props.row(item)` in its own `render()` and `row` reads the parent's `@state`, props, `@compute` or context, the page kept the first value. The same goes for `fallback` of an `ErrorBoundary` and for a hook's props that read one. A `list()` handed the method did hear it, and still does so row by row.

Two cases stay as they were. A component whose error a `@catchError` was told of does not hear what is behind such a function until it renders for a reason of its own, new props or its own `@state`, so a handler that writes what the function reads is told once. And a function that writes state while the component renders wakes no other component with it. One that also reads that state in a render has the component render again on its next change: `log(line) { this.lines = [...this.lines, line]; }`, called from a child's `render()`.

A component whose hook's props callback threw on an update renders again once what it read changes. It used to stay marked as waiting for a render, and nothing rendered it any more, a change of its own `@state` included.
