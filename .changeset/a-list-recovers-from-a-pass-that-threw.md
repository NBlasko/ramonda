---
"@ramonda/core": patch
---

A list holds what it shows after a pass that threw, a pass inside another, and two items under one identity

- A pass whose row callback throws leaves the list as the last pass that finished left it. Its array and its
  callback are remembered only once a pass over them finishes, so handing them back builds them; the rows it
  made are let go; and a row whose callback threw runs again on the next pass that reaches it.
- `each` given as `undefined` or `null` is a list of no items: its rows are let go, and nothing is held for
  them.
- A pass of a list that runs inside a pass of the same list — a row callback that flushes the queue — lets
  go of no row until the outermost pass ends, and builds a row of its own where the outer pass took a row or
  is running its callback. Every row the list shows listens to what it read, once.
- One id is one row in a pass. An item whose carried identity a row of the pass already holds — a spread copy
  beside its original, two copies from a refetch — gets an id and a row of its own, and listens to what its
  callback read.
