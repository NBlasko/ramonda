---
"@ramonda/core": patch
---

A component keeps fewer objects alive. A compiled block makes its list of text nodes when its first string is
written, so a block whose holes write no text — a row of components, an icon — keeps none. A component's runtime
holds its lifecycle lists (`@mounted`, `@effect`, `@updated` and the rest) in one field that every component
shares until something is added to one of them, where it held each list in a field of its own. Measured in
headless Chrome (Ryzen 5 2500U) after creating 1,000 rows of five components: 123,826 → 119,828 live objects,
3,044 → 2,845 KB.
