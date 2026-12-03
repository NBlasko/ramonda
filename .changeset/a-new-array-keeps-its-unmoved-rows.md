---
"@ramonda/core": patch
---

A list handed a new array takes the rows that did not move by position

An edit of a few rows hands a list a new array in which every other item is the same object, in the same
place, as last render. Each such row is now taken by its position: it goes into the maps that find rows by
item and by id as it is, without a lookup in last render's maps, and only the rest is looked up. An item the
list holds more than once still goes through the lookup, where which occurrence it is decides its row.
Counted per row of a keyed list: four map operations for a row that stayed, seven for one looked up. No
edit costs more map operations than before — on 1,000 rows, update every 10th 7,000 → 4,300, swap two rows
7,000 → 4,006, and the same as before for an edit that moves every row. Measured in headless Chrome (Ryzen
5 2500U) on js-framework-benchmark's update of every 10th of 1,000 rows: the script time of the update went
from 1.91 to 1.81 ms (median of six runs each).
