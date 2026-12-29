---
"@ramonda/css": minor
---

`override-out-of-order` refuses two selectors of one weight that set one property to two values and can both hold, in a block and across a spread: `&:hover { color: red; } &:focus { color: blue; }`. Another block that used one of the two rules could turn them round. The message gives the spelling to write, `&:hover:not(:focus)`, or a rule for both, `&:hover:focus { … }`.
