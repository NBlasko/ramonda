---
"@ramonda/check": minor
---

A package's graph says which props each component calls while it renders, in `calls`. `clock-read-while-rendering`, `state-written-while-rendering` and `ref-built-where-it-cannot-be-kept` now look into a function handed to an installed component too: `<Table row={this.row} />`, with `Table` of a package. Build the package again to have it in its graph. Until then nothing is said.

`browser-read-in-the-first-render` follows a function handed over as a prop, to a component of the app or of a package that surely calls it in its first render. A `window.innerWidth` or a `localStorage` read in `row` is reported in a project that renders on a server, where the page shows it or the read throws. Not where the component calls it on a branch, in a list or in a `try`.
