---
"@ramonda/css": patch
---

The esbuild plugin notices a file that loses its last style block on a rebuild in either plugin order. With `@ramonda/build`'s plugin listed first, that plugin loads a file that has no block left, and this one never reads it; a styled file whose text changed is now taken off the sheet at the end of the build unless this plugin read it again, so the sheet no longer promises a class nothing names and the rebuild succeeds.
