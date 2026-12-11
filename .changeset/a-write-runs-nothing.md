---
"@ramonda/check": patch
---

The props-callback rules no longer count a plain write over a local as running what it held. `let src = { *[Symbol.iterator]() { … } }; src = [1, 2]; … [...src]` was reported as running the iterator, though `src` is an array by the time it is spread. A compound write, `label += "!"`, still counts: it reads the value first and may convert it.
