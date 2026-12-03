---
"@ramonda/css": patch
---

On Vite 8.4 and later the plugin asks for the stylesheet's source map under `dev.sourcemap.css`, so a fresh
project no longer prints Vite's deprecation of `css.devSourcemap` on every start and every test run. Before
8.4 it still sets `css.devSourcemap`, the only one those versions read.
