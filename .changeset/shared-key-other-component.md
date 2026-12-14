---
"@ramonda/core": patch
---

A row of one component put under a key that rows of another component share is built new, and each of their instances stays with a row of its own component. It took the first of their instances before, which was destroyed — `@destroyed` ran and its state was lost — while a row of that component was still on the page.
