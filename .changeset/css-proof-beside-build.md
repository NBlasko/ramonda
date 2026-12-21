---
"@ramonda/build": patch
"@ramonda/css": patch
---

With esbuild, a package's file that `ramonda()` compiles — JSX in a `.tsx`, a `@state` field in a `.ts` — is proved against the app's config as `ramondaCss()` proves any other, in either order. esbuild gives a file to one `onLoad`, so with `ramonda()` listed first such a file never reached the css plugin, and one reading a token the app does not declare built without a word. The css plugin now offers its proof step to the build's plugin, as the build's plugin offers its compile step to the css plugin.
