---
"@ramonda/check": minor
---

New rule: `browser-read-in-the-first-render`. In a project that renders on a server, it reports `localStorage`, `window.innerWidth`, `matchMedia`, `navigator.language` and the like where the server surely reads them and either throws there, or shows what the browser will not. That is a `render()`, a field, a `@created` or `@mounted` with no `env`, and what each of them calls.

Planted in an app with a test for every page, `window.innerWidth` in a render passed the build, the types and every test, because in a test the server half has a browser's `window` too. On a real server it is `undefined`. `typeof window !== "undefined"` does not guard against it: a server render has a `window`, with none of this on it.

A read on any branch, or in a loop or a row callback, is not reported, and neither is a component that only a branch shows: `this.isClient ? <Chart /> : <Skeleton />` stays the way to show what only a browser knows.

Also:

- `tag-needs-its-parent` reports a `<tr>` straight in a `<table>` where a server surely sends it. The HTML parser puts a `<tbody>` around it, so hydration finds an element the client never wrote.
- `clock-read-while-rendering` and `state-written-while-rendering` read a function handed by name to `list` or an array method, `list(rows, this.row)` or `rows.map(rowOf)`. Only one written in the call was read.
