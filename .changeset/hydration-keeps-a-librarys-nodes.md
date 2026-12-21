---
"@ramonda/core": patch
---

A node another library puts into an element — a chart's `<canvas>` in a `<div ref>` — stays through the renders after it on a page adopted from the server, as it does on one built in the browser. Hydration records the children it adopts into each element, as a render records the ones it places, so the first update after it reads that record instead of the page. An element where the server sent more than the client renders is read from the page as before, and the extra markup is taken out.
