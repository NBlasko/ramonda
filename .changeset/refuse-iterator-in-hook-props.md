---
"@ramonda/check": minor
---

`dynamic-shape-in-hook-props` refuses an iterator in an object written in a hook's props callback, `*[Symbol.iterator]() { … }`. A spread, a `for…of`, a destructure or `Array.from` runs it wherever the object goes, and `seed: [...o]` in the props was read as only handed over, so a clock read inside it went unreported. Write a generator function and call it by name: `[...ticks()]`.
