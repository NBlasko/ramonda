---
"@ramonda/core": minor
---

**Breaking:** every `list()` row needs a `key`, computed from its item. A list finds a row by its item while the item is the same object, and by its key once a new object stands for it — a refetch, a `JSON.parse`, an array built fresh. A row without a key throws `RMD067`, in every build, as the row's own error, and so does a key that is not a string or a number (`key={item}` would read as one key for every row). In a list already on the page, that row shows what it showed, and the other rows are drawn on the owner's next render, as after any row that throws. Rows are no longer paired by comparing their fields, so `RMD051` is retired and `SAME_ITEM` is removed from the exports — a lens `set` that replaces an item keeps its row through the item's key.

Two different items under one key each get a node of their own: the first takes the first node of that key, each later one the next, in order. Development reports two different items under one key as `RMD002`, a row kept from the last render and a new one alike, and compares keys as the diff matches them — `1` and `"1"` are one key. The key no longer says which row is which, so a row that changed can take the node the other one had. The same object shown twice is one item, and is not reported.
