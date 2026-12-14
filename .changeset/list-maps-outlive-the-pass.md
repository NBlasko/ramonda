---
"@ramonda/core": patch
---

A list keeps the maps that find its rows from one render to the next, and a new array writes into them only what changed in it: a row that stayed where it was costs them nothing, where every row was written again before. Measured on js-framework-benchmark (1,000 rows, headless Chrome): updating every 10th row is about 0.07–0.1 ms faster in script, swapping two rows 1.3 → 1.1 ms; creating, replacing and clearing rows are unchanged.
