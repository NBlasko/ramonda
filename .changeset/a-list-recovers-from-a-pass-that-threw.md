---
"@ramonda/core": minor
---

A list holds what it shows after a pass that threw and two items under one identity, and refuses a pass inside its own

- A pass in which a row throws — in its callback, or after it: a diagnostic, or the key written onto its
  element — goes on past that row, over the array the list had and over a new one alike, and throws the first
  error once it ends. Each later error unlike every one before it in the pass — another kind, another
  message, or thrown from another place — is reported as an uncaught error is (`reportError`) once the render
  ends, and in a server render, where nothing hears it, to the console: a value every row reads that throws is
  one error, thrown once; an error of another realm is told apart as one of the page's, and one that cannot be
  read is like no other. The first ten such errors are reported one by one, and one more report counts the
  rest: a message that holds each row's data makes every row's error unlike the others. An array whose reads throw — a revoked Proxy — ends the pass there: the list keeps the
  array it had and the rows it did not reach, and a pass that ends so before its first row leaves what was to draw to the next render.
  That pass never reaches the page, and the rows above a list inside a row open again; the next render draws every row of its array but the
  ones that threw. A row that threw shows what the page showed — nothing, if it is new to the list, and never what a
  pass that threw built for it — listens to what
  it read, and runs again once that moves or another object takes its place, as a row that finished does: one
  that read nothing runs again only for another object. So an owner rendering the list from its `@catchError` settles after
  one error — a list whose callback stays the same function and that has finished a pass before. A list whose
  first pass throws is dropped with its rows, and built anew on the next render of its owner. When a refetched
  object throws as the list reads it to find its row, the list carries no identity onto that array: each new
  object gets a row of its own, and the error is thrown once the pass ends.
- A `@compute` whose getter throws passes what it read before it threw to whoever read it: a row, a render or an
  effect that read it runs again once one of those moves, as a row that threw waits for.
- A list takes a row as keyed by the key its callback wrote, never by the id the list wrote in its place: a
  list whose rows carry no key keeps them through a refetch after a render that took every row as it was, and
  one whose every row is keyed stays so after a row throws. An element copied from one the list keyed, with a
  key the callback wrote, keeps that key.
- `each` given as `undefined` or `null`, or any other value that is not an array and is falsy, is a list of
  no items: its rows are let go, and nothing is held for them.
- **Breaking:** a list built while it is being built throws `[RMD066]`, in every build. That pass is the renders run
  from a row callback: `flushSync()` called there throws `[RMD066]` before it renders anything, and `fireEvent`
  and a synchronous `act()`, which call it, throw it after the event or the callback has run. Run the renders
  after the render instead: in a test, after the call that rendered; in an app, from a handler or
  `@mounted`. A list unmounted from a row callback lets go of every row when its pass ends.
- An object a list gives an id of its own keeps the identity it already carries: that is its row in another
  list, which a refetch there finds by it. A list writes an identity only onto an object that carries none.
  An object whose reads throw — a revoked Proxy — keeps its identity where a frozen one does, and its row
  waits as any row that threw; two copies of core in one build read the same identities, and a list renders
  in a realm whose global cannot be written.
  An identity given to one object of the array — by `merge()` from the app's own key, by the list that showed
  the object first — finds its row; one given to two objects is no answer for either. For every other object,
  a refetch finds its row through the list's own pairing of the two arrays — the row of the object it replaces, in this list, unless an object
  given an identity finds that row — and carries onto the object the identity the old one carries, which
  every other list showing it finds its row by, unless an object of the array was given it: each of two copies of one object keeps its row, in a list
  that shows the object twice and in one beside it that shows it once, and so does each object of an array
  changed in place since.
- One id is one row in a pass. An item whose carried identity a row of the pass already holds — an object
  carrying another's identity from a refetch elsewhere, shown beside it; two objects a refetch carried one
  identity onto — gets an id and a row of its own, and listens to what its callback read. The item a row was
  built for keeps that row, wherever the other stands.
