---
"@ramonda/core": patch
---

A list handed a new array takes the rows that did not move by position

An edit of a few rows hands a list a new array in which every other item is the same object, in the same
place, as last render. Each such row is now taken by its position: it goes into the maps that find rows by
item and by id as it is, without a lookup in last render's maps, and only the rest is looked up. An item the
list holds more than once still goes through the lookup, where which occurrence it is decides its row.
Counted per row of a keyed list: three map reads and writes for a row that stayed, seven for one looked up.

Measured on 1,000 keyed rows (Ryzen 5 2500U). In headless Chrome, js-framework-benchmark's update of every
10th row: the update's script time went from 1.91 to 1.81 ms (median of six runs each). In the engine alone
(Node, median of 200 passes, run twice), an edit that moves every row — a reverse, a shuffle, removing the
first row — takes 3 to 8% longer, about 0.01 to 0.02 ms a pass, because each pass also walks its new maps
to mark which rows hold their item once.
