---
"@ramonda/core": patch
---

A node another library puts into an element — a chart's `<canvas>` in a `<div ref>` — stays through the renders after it on a page adopted from the server, as it does on one built in the browser. Hydration records the children it adopts into each element, as a render records the ones it places, so the first update after it reads that record instead of the page. An element where the server sent more than the client renders is read from the page as before, and the extra markup is taken out.

A library started from a ref's callback keeps its nodes too. A ref's `current` is set before the element's children are built or adopted, as before; its callback now runs once they are in place, on a compiled element and on one hydration adopts. Before, hydration took the callback's node for markup the server sent (RMD007, then removed by the first update), and a compiled element took it for the text node it writes its text into, losing the node or the text. A compiled element whose text turns into children also keeps a node another library added beside that text.
