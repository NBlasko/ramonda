---
"@ramonda/form": patch
"@ramonda/check": patch
---

A component that reads a form field it was handed without the `Field` hook now shows what the form holds, and renders again on every change anywhere in the form. It used to stay at the first value. `unwatched-fields` still refuses it, and says what it costs: with 300 rows, one keystroke renders all of them, and one of them with `Field`.
