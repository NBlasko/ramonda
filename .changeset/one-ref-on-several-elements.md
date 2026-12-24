---
"@ramonda/core": patch
---

One ref on several elements goes to the element still holding it when the one that holds it is removed
or given another ref, in any component, on a page built in the browser and on one adopted from the
server, once the update is over; until then, and with none left, it is `null`. A ref target that is not
a `createRef` has no `current` apart from what it is handed: it is handed `null` at once, and the element
still holding it once the update is over. One that a new element took before the old one went is left
with the new one, and a ref given to a `<Select>` or a `<TextArea>` is shared as one on its element is. A render that
leaves each element holding its ref hands the ref's callback nothing, so a library started from the
callback starts once per element.

An element a render built before it threw is removed with that render, and its ref goes at once to the
element still holding it, or to `null` — a `createRef`'s `current` then, and its callback once the commit is
over; any other ref target is handed it then: with the compiler as without it.

A ref's callback that throws as its element is removed no longer stops the rest of the removal: the error
goes to the component whose render removed the element, once the update is over.
