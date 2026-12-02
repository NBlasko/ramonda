---
"@ramonda/core": patch
---

A component keeps fewer objects alive. A prop has a signal only once something besides the component's own render
reads it — a `@compute`, an effect, a hook's props, a list row — and the store of a component's prop signals is made
with the first of them: a change of props renders the component again, so a prop its render alone reads needs none.
A compiled block makes its list of text nodes when its first string is written, so a block whose holes write no text
— a row of components, an icon — keeps none. A component's runtime holds its lifecycle lists (`@mounted`,
`@effect`, `@updated` and the rest) in one field that every component shares until something is added to one of
them, where it held each list in a field of its own.

Measured in headless Chrome (Ryzen 5 2500U) after creating 1,000 rows of five components: 123,826 → 108,819 live
objects, 3,044 → 2,563 KB. The sixth create of 1,000 rows on a fresh page — the one js-framework-benchmark measures
after five warm-ups — went from 40.0 to 33.8 ms (median of 20 loads, no CPU slowdown): the young-generation
collection inside it from 10.9 to 5.7 ms.
