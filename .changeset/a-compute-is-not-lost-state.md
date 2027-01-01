---
"@ramonda/core": patch
---

`RMD034` no longer reports a `@compute` getter on a server render. One that gave a new array or object once its data arrived was called a field written during create, with advice to mark it `@persist`. The check no longer runs the getter either.
