---
"@ramonda/core": patch
---

A list handed a new array takes the rows that did not move by position

An edit of a few rows hands a list a new array in which every other item is the same object, in the same
place, as last render. Each such row is now taken by its position, and only the rest is looked up by item;
the maps that find rows by item and by id are brought up to date from what changed, instead of being made
again for every row. An item the list holds more than once still goes through the maps, where which
occurrence it is decides its row. Measured in headless Chrome (Ryzen 5 2500U) on js-framework-benchmark's
update of every 10th of 1,000 rows: the list's pass went from about 0.8 to 0.6 ms, and the script time of
the update from 1.9 to 1.7 ms.
