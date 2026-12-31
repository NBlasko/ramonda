---
"@ramonda/form": patch
"@ramonda/check": patch
---

A component that reads a field node of the form without the `Field` hook now shows what the form holds, and renders again on every change anywhere in the form. It used to stay at the first value, and one handed a row of a `Field` still does. `unwatched-fields` refuses both, and says what each costs.
