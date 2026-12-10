---
"@ramonda/check": patch
---

`fresh-object-in-props` and `class-instead-of-classname` no longer say a deliberate exception is written down with `ramonda-check-ignore`. An ignore is for a line being fixed; a prop that is meant to be a new object each render is declared with `@StableProps`.
