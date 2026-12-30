---
"@ramonda/check": minor
---

`ramonda-check --fix` answers three more faults, and `--json` carries the edit: `@persist` beside `@state` is removed, the second of two identical decorators side by side is removed, and a `__DEV__` guard written with `&&` or `?:` becomes an `if`. Where the edit could change more than the fault, as with a comment in the way, it is still only reported.

`decorator-that-adds-nothing` names `@persist` also when it is written above `@state`. It named `@state`, and removing that one takes the signal away.

`--fix` puts every edit where the author's file has it. In a file with a style block it measured the place in the copy it checks, so it removed other text than the fault or none at all, and `--json` gave the wrong offsets.
