---
"@ramonda/css": patch
---

`ramonda-css format` no longer hangs on a file bigger than 64KB. The text was handed to biome through Node's synchronous `input`, which on macOS left about one run in fifty waiting for good; it is handed over as a file now. Every tool the wrappers run is also stopped after a minute with a message that says so, rather than waiting forever.
