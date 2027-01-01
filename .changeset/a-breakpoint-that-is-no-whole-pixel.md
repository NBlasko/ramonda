---
"@ramonda/css": patch
---

A style under a breakpoint that is no whole pixel reaches the page. `@media (max-width: 767.98px)`, `(max-width: 39.99rem)` and `(min-width: 40.5px)` compiled to a cascade layer with a point in its name, which no browser reads, so everything inside was dropped without a word.
