---
"@ramonda/check": patch
---

`form-field-without-what-the-form-needs` reads every spread of a prop on a field, not only the last: what a use hands in them is read together, in the order written, and each key is whoever writes it last — a spread, or an attribute the field writes after it. A handler handed in one spread no longer leaves a value in the other reported, a value with no handler in an earlier spread is reported, a handler an earlier spread takes away is reported unless a later one hands it back, and a spread that is not a prop is taken to be able to hand anything.
