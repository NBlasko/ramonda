---
"@ramonda/css": patch
---

`ramonda-css check` compiles a block in a workspace package the app imports, with that package's own config — its `needs`. The file used to reach the type check raw, as seven syntax errors at the `@@(`, while the package's own check passed. The app's check writes only its own generated module: when a package it reaches has none, and the app uses its styles, it says so (`generated-module-stale`) and names the folder to run `ramonda-css codegen` in. A package whose config cannot be read is one finding (`package-codegen-refused`), and the app's own findings still come. A block in a file under `node_modules` is one finding, `block-in-a-dependency`, in place of the syntax errors. Codegen writes each file whole, so two checks side by side never read half of one.
