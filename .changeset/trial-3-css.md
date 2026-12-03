---
"@ramonda/css": patch
---

On Vite 8 the plugin asks for the stylesheet's source map under `dev.sourcemap`, so a fresh project no longer
prints Vite's deprecation of `css.devSourcemap` on every start and every test run.
