---
"@ramonda/css": patch
---

`ramonda-css check` compiles a block in a workspace package the app imports, with that package's own config — its `needs`. The file used to reach the type check raw, as seven syntax errors at the `@@(`, while the package's own check passed. Before it checks, `ramonda-css` runs codegen for every package it reaches inside the app's repository, so a package's blocks are checked against its current types; a check that writes nothing, like the MCP's, says when a reached package's generated module is stale (`generated-module-stale`). A package whose config cannot be read, or whose folder codegen cannot write, is one finding (`package-codegen-refused`) and the app's own findings still come. A block in a file under `node_modules` is one finding, `block-in-a-dependency`, in place of the syntax errors. Codegen writes each file whole, so two checks side by side never read half of one.
