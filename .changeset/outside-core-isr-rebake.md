---
"@ramonda/router": patch
---

An ISR page rebaked while its own eviction was in flight is kept. The rebake used to write first, and
the delete already on its way then removed the new page and left its key counted with nothing behind
it, so the next page evicted a live one too. The cache now waits for the delete of that key before
writing, so a store receives "delete, then set". `IsrStore` is unchanged.
