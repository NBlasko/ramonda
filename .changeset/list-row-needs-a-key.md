---
"@ramonda/core": minor
---

Every `list()` row needs a `key`, computed from its item. A list finds a row by its item while the item is the same object, and by its key once a new object stands for it — a refetch, a `JSON.parse`, an array built fresh. A row without a key throws `RMD067`, in every build, as the row's own error: in a list already on the page, that row shows what it showed and the other rows are drawn. Rows are no longer paired by comparing their fields, so `RMD051` is retired and `SAME_ITEM` is removed from the exports — a lens `set` that replaces an item keeps its row through the item's key.

Two different items under one key each keep a node of their own: the first takes the first node of that key, each later one the next, in order, and a row whose item did not change keeps the node it had. Development reports the collision as `RMD002`. The same object shown twice is one item, and is not reported.
