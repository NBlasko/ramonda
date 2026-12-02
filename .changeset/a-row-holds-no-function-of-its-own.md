---
"@ramonda/core": patch
---

A list row's scope is a class: it is its own listener, heard through `reBuild`, and carries no function of its own,
where each row made two closures. A `@memoized` builder records what it reads into a set made only when it reads
something, so a handler factory such as `select(id)` makes no set, tracker or closure for each row. Measured
allocating 1,000 rows written as a method: 2,736 → 2,416 bytes a row; memory after creating them 3.61 → 3.51 MB.
