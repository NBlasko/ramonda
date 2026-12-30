---
"@ramonda/check": minor
---

`ramonda-check --fix` answers three more faults, and `--json` carries the edit: `@persist` beside `@state` is removed, the second of two identical decorators side by side is removed, and a `__DEV__` guard written with `&&` or `?:` becomes an `if`. Where the edit could change more than the fault, as with a comment in the way, it is still only reported.

`decorator-that-adds-nothing` names `@persist` also when it is written above `@state`. It named `@state`, and removing that one takes the signal away.
