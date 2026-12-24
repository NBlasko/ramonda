---
"@ramonda/css": patch
---

`ramonda-css format` no longer hangs on a file bigger than 64KB. The text was handed to biome through Node's synchronous `input`, which on macOS left about one run in fifty waiting for good; it is handed over as a file now. The wrappers also stop waiting for a tool after a minute and say it did not answer, rather than waiting forever.
