---
"@ramonda/check": patch
---

`cached-read-of-a-plain-field` now reads a hook's props callback written as `function (self) { … }` through the functions it declares and calls: `const read = () => self.rate; return { value: read() }` is reported as the arrow-callback form already was.
