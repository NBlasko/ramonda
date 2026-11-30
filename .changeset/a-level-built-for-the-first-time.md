---
"@ramonda/core": patch
---

A level of children built for the first time builds each child in order and records it, with nothing to match
it against: no pool of earlier nodes, no index of keys, no search for a slot. A new element whose children hold a
component or a list records them and puts their nodes in, in order, without reading its own empty children back
from the DOM, reordering them or looking for any to take out. Every later render matches as before.

Measured with js-framework-benchmark (Ryzen 5 2500U, Chrome), script: appending 1,000 rows of five components
60.4 → 50.8 ms, creating 10,000 of them 520 → 484 ms, creating 1,000 rows written as a method 29.5 → 24.8 ms.
Nothing a component or a list does changes, nor the order anything runs in.
