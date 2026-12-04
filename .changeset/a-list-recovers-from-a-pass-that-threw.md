---
"@ramonda/core": minor
---

A list holds what it shows after a pass that threw and two items under one identity, and refuses a pass inside its own

- A pass whose row callback throws leaves the list as the last pass that finished left it, and the rows it
  made are let go. Its array and its callback are remembered only once a pass over them finishes, so handing
  a new array or callback back builds it. Over the array the list already had, the list settles where it was:
  no callback runs until something a row read moves. The row that threw keeps listening to what it read, and
  then it runs again, with every row that pass ran before it. A row it built for an object carrying another
  object's identity goes back to the object the page shows in it, and listens to what that object read.
- `each` given as `undefined` or `null`, or any other value that is not an array and is falsy, is a list of
  no items: its rows are let go, and nothing is held for them.
- A list built while it is being built throws `[RMD066]`, in every build. That pass is the renders run
  from a row callback: `flushSync()` called there — or `act()` and `fireEvent`, which call it — throws `[RMD066]`
  before it runs anything. Run the renders
  after the render instead: in a test, after the call that rendered; in an app, from a handler or
  `@mounted`. A list unmounted from a row callback lets go of every row when its pass ends.
- An object a list gives an id of its own keeps the identity it already carries: that is its row in another
  list, which a refetch there finds by it. A list writes an identity only onto an object that carries none.
- One id is one row in a pass. An item whose carried identity a row of the pass already holds — an object
  carrying another's identity from a refetch elsewhere, shown beside it; two objects a refetch carried one
  identity onto — gets an id and a row of its own, and listens to what its callback read. The item a row was
  built for keeps that row, wherever the other stands.
