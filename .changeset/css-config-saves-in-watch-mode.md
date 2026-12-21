---
"@ramonda/css": patch
---

A saved `ramonda.css.ts` now reaches a build that is watching:

- In esbuild's watch mode, editing a config rebuilds every file it decides something about, and writes its generated tokens again. Before, only a file proved against a package's needs watched one, so a narrowed property, a removed token or a need a package added went unnoticed until some other file was saved — and a changed token value never reached `tokens.css`.
- In Vite's dev server, a package's config outside the app's root is watched, so its save proves the package's files again.
- Saving a package's config in Vite no longer writes the app's codegen into the package; the package's generated module comes from its own `ramonda-css codegen`.
