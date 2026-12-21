---
"@ramonda/core": patch
---

A node another library puts into an element — a chart's `<canvas>` in a `<div ref>` — stays through the renders after it on a page adopted from the server, as it does on one built in the browser. Hydration records the children it adopts into each element, as a render records the ones it places, so the first update after it reads that record instead of the page. An element where the server sent more than the client renders is read from the page as before, and the extra markup is taken out.

A library started from a ref's callback keeps its nodes too. A ref is still handed its element before the element's children are built or adopted; what the callback adds to the element is kept out of the way until they are, then put back where it put it. Before, hydration took such a node for markup the server sent (RMD007, then removed by the first update), and a compiled element took it for the text node it writes its text into, losing the node or the text.
