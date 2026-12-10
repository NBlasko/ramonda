---
"@ramonda/check": patch
---

`row-without-a-key` names `RMD067` as the runtime report for a `list()` row with no key, and says that such a row throws. It reads a row built by a method or a field handed over as `this.name` — `list(rows, this.renderRow)` — as well as one written in place or held in a `const`, and so does `index-as-key`.
