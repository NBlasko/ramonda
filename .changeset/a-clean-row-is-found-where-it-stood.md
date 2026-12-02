---
"@ramonda/core": patch
---

A list row that did not change is looked for where it stood before the index of keys is built. In a pass over a
new array — every tenth row replaced, the rest the same objects — the rows that did not change did not move
either, so each is found in one step; only a row that moved builds the index. Updating every tenth of 1,000 rows
built the index and looked up 900 keys in it, and now builds none. Measured with js-framework-benchmark (Ryzen 5
2500U, Chrome), script, rows written as a method: update every tenth row 13.1 → 9.5 ms, select a row 9.5 → 5.7 ms.

A row that did not change takes only the node written from it, so two rows under one key (`RMD002`) each show their
own content when they swap, when a row is added after them, or when rows around them move. Before, adding a row
after two rows keyed `"a"` showed the second row's text in both.
