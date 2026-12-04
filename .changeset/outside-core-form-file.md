---
"@ramonda/form": patch
---

A field edited through `<input type="file">` keeps what it held instead of storing the browser's made-up
`C:\fakepath\…` name, and `RMF005` says to read the files from `event.currentTarget.files` in a handler of
your own — what `ramonda-check` already said a file input hands back.
