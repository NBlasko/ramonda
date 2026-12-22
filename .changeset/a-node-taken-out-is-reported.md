---
"@ramonda/core": patch
---

A development build reports `RMD068` when a node a render placed is no longer where it put it and the
render did not take it out — a library handed an element with children of its own writing `innerHTML`,
code writing `textContent`. Asked where a pass reads what it placed last time: an element's own children,
an element with a component among them, a component rendering on its own, and a compiled block. A text
node replaced by text loses nothing and is not reported.
