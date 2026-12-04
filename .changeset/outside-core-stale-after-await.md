---
"@ramonda/check": patch
---

`cached-read-of-a-plain-field` and `row-reads-a-plain-field` now count a write an `async @created` makes after an `await`. Nothing waits for it, so a `@compute` or a row that read the field first keeps the old value. A write before the first `await` is still the starting value.
