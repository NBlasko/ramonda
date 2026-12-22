---
"@ramonda/core": patch
---

One ref on several elements goes to the element still holding it when the one that holds it is removed
or given another ref, in any component, on a page built in the browser and on one adopted from the
server: handed `null` at once, and that element once the render is over; with none left on the page, it
stays `null`. A render that leaves each element holding its ref hands the ref's
callback nothing, so a library started from the callback starts once per element.

An element a render built before it threw is removed with that render, and its ref's callback is handed
`null` once the commit is over — with the compiler as without it.
