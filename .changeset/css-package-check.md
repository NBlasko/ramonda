---
"@ramonda/css": patch
---

`ramonda-css check` compiles a block in a workspace package the app imports, with that package's own config — its `needs`. The file used to reach the type check raw, as seven syntax errors at the `@@(`, while the package's own check passed. A file reached through `node_modules` is compiled too, as the editor and `ramonda-check` compile it. Before it checks, `ramonda-css` runs codegen for every package it reaches, so a package's blocks are checked against its current types.
