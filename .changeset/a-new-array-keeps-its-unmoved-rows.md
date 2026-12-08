---
"@ramonda/core": patch
---

A list handed a new array takes the rows that did not move by position

An edit of a few rows hands a list a new array in which every other item is the same object, in the same
place, as last render. Each such row is now taken by its position: it goes into the maps that find rows by
item and by id as it is, without a lookup in last render's maps, and only the rest is looked up. An item the
list holds more than once still goes through the lookup, where which occurrence it is decides its row.
Counted per row of a keyed list: three map reads and writes for a row that stayed, seven for one looked up.

An edit that moves every row — a reverse, a shuffle, removing the first row — also walks the new maps once a
pass, to mark which rows hold their item once.
