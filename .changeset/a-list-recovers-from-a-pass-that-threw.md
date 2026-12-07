---
"@ramonda/core": minor
---

A list holds what it shows after a pass that threw and two items under one identity, and refuses a pass inside its own

- A pass whose row callback throws never reaches the page. The row that threw listens to what it read, and
  runs again once that moves, so an owner rendering the list from its `@catchError` settles, after one error
  a row.
  - Over the array the list had, every other row the pass kept from the page runs on the next render, and the
    row that threw shows what it showed.
  - Over a new array, the list shows the rows it had, and the rows the pass made are let go. Handed that array
    again, it shows them still; it builds the array once something it holds moves — what the row that threw
    read among it — or when another array or callback comes. A row the pass built for an object carrying
    another object's identity goes back to the object the page shows in it.
- `each` given as `undefined` or `null`, or any other value that is not an array and is falsy, is a list of
  no items: its rows are let go, and nothing is held for them.
- A list built while it is being built throws `[RMD066]`, in every build. That pass is the renders run
  from a row callback: `flushSync()` called there throws `[RMD066]` before it renders anything, and `fireEvent`
  and a synchronous `act()`, which call it, throw it after the event or the callback has run. Run the renders
  after the render instead: in a test, after the call that rendered; in an app, from a handler or
  `@mounted`. A list unmounted from a row callback lets go of every row when its pass ends.
- An object a list gives an id of its own keeps the identity it already carries: that is its row in another
  list, which a refetch there finds by it. A list writes an identity only onto an object that carries none,
  and a refetch carries onto each new object the id the list gave the row it replaces: each of two copies of
  one object keeps its row.
- One id is one row in a pass. An item whose carried identity a row of the pass already holds — an object
  carrying another's identity from a refetch elsewhere, shown beside it; two objects a refetch carried one
  identity onto — gets an id and a row of its own, and listens to what its callback read. The item a row was
  built for keeps that row, wherever the other stands.
