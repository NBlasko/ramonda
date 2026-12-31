---
"@ramonda/check": patch
---

`clock-read-while-rendering`, `state-written-while-rendering` and `ref-built-where-it-cannot-be-kept` follow a function handed over as a prop. In `<Table row={this.row} />`, where `Table` calls `this.props.row(id)` in its own `render()`, `row` runs while `Table` renders, so a `Date.now()`, a write of the parent's `@state` or a `createRef()` in it is the same fault as in the parent's own render. The runtime reports it as RMD001, RMD021 or RMD061 once the page runs; the checker said nothing.

Followed: a prop called by way of a local, a destructure, a `??`, a helper, a base class, a `@compute` or a `list()`, one handed on to another component, and `fallback` of an `ErrorBoundary`. What is handed over may be a method, a static, a function of a module, an arrow in the tag, or one that a `@memoized` member answers with. The report names the way: `Table.render → row`. A function handed to an event is not one of these, and neither is one given to an installed component, whose source the checker does not read.

A `function press() { … }` or an object method `{ onClick() { … } }` written inside a render and only handed to an event no longer counts as run by that render. One the render calls still does.
