---
"@ramonda/css": patch
---

`ramonda-css check` compiles a block in a workspace package the app imports, with that package's own config — its `needs`. The file used to reach the type check raw, as seven syntax errors at the `@@(`, while the package's own check passed. Files under `node_modules` are left alone.
