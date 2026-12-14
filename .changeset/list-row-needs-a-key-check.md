---
"@ramonda/check": patch
---

`row-without-a-key` names `RMD067` as the runtime report for a `list()` row with no key, and says that such a row throws. It reads a row built by a method or a field handed over as `this.name` or `this.#name` — `list(rows, this.renderRow)` — or by a function declared by name, as well as one written in place or held in a `const`, and every `return` of the callback, inside an `if`, a `switch`, a loop or a `try` too. `index-as-key` reads the same rows.
