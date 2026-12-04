---
"@ramonda/core": patch
---

A list holds what it shows after a pass that threw, a pass inside another, and two items under one identity

- A pass whose row callback throws leaves the list as the last pass that finished left it, and the rows it
  made are let go. Its array and its callback are remembered only once a pass over them finishes, so handing
  a new array or callback back builds it. Over the array the list already had, the list settles where it was:
  no callback runs until something a row read moves. The row that threw keeps listening to what it read, and
  then it runs again, with every row that pass ran before it.
- `each` given as `undefined`, `null` or `false` (`cond && rows`) is a list of no items: its rows are let go,
  and nothing is held for them.
- A pass of a list that runs inside a pass of the same list — a row callback that flushes the queue — lets
  go of no row until the outermost pass ends, and builds a row of its own where the outer pass took a row or
  is running its callback. Every row the list shows listens to what it read, once. A list disposed while a
  pass of it runs lets go of every row when that pass ends.
- One id is one row in a pass. An item whose carried identity a row of the pass already holds — an object
  carrying another's identity from a refetch elsewhere, shown beside it; two objects a refetch carried one
  identity onto — gets an id and a row of its own, and listens to what its callback read. The item a row was
  built for keeps that row, wherever the other stands.
