---
"@ramonda/css": patch
---

The dev server answers for a file's stylesheet only when it has compiled that file. An address with any other path before `.ramonda-css.css` used to answer with that file's text inside the source map, from outside the project too.
