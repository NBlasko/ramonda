---
"@ramonda/css": minor
---

`override-out-of-order` refuses two selectors of one weight that set one property to two values and can both hold, in a block and across a spread: `&:hover { color: red; } &:focus { color: blue; }`. Another block that used one of the two rules could turn them round. The message gives the spelling to write, `&:hover:not(:focus)`, or a rule for both, `&:hover:focus { … }`.

`narrower-after-a-whole-shorthand` also refuses two shorthands that only overlap, when both reach the stylesheet whole: `border-color: var(--a); border-top: var(--b);` both set `border-top-color`. The merge warns about such a pair in development.

Across a spread, `ramonda-css check` now reads what stands below a `when`, and knows that only one branch of a `when … else` is there. Before, it stopped at the first `when`.

Across a spread it also refuses two conditions as strong as each other, as it does in one block: `@supports (display: grid) { color: red; }` in the block spread, and `@supports (display: flex) { color: blue; }` below it.

And two conditions as strong as each other are compared by where the sheet puts each declaration, not by its name: `border-top: var(--b)` under one after `border: 1px solid red` under the other is refused, since the pieces win, and the same two the other way round are not.

Two values of one feature, `@media (min-height: 20rem)` and `@media (min-height: 40rem)`, are still not compared. A `max-height` beside the first, below the second, keeps them apart.
