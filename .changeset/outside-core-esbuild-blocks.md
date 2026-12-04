---
"@ramonda/build": patch
"@ramonda/css": patch
---

Under esbuild, a file holding a `@@( … )` style block is JSX-compiled. esbuild hands each file to one
`onLoad`: the compiler cannot read a block and passed the file on, and `@ramonda/css`'s plugin then
loaded it as plain JSX, in either plugin order. The build plugin now offers its compile step on its
plugin object, and the css plugin runs it on the code it produced. Neither package depends on the other.
