---
"@ramonda/css": minor
---

**Breaking:** a rule under a selector wins by the selector's weight, as in plain CSS:

- Before, a browser compared cascade layers first, so a shorthand in a state lost to a longhand on the element: `padding-left: 4px; &:hover { padding: 8px; }` kept `4px` on hover, and `&:hover { color: red; }` lost to the same property in a `@media`. Rules under a selector are now in a layer of their own, `ramonda.s`, with one layer inside it for each weight. **Build a package that ships style blocks again** with this version.
- `selector-weight` is a new rule. It refuses a selector whose weight the stylesheet has no layer for: one with an id, `:where()` on the element itself, one with more than five classes, attributes and states or more than three elements, and the prefixed `:-webkit-any()` and `:-moz-any()`. The message says what to write instead.
- `override-out-of-order` also compares two selectors of one weight. `&:hover { padding-left: 2px; } &:focus { padding: 9px; }` is refused, in a block and across a spread, because the stylesheet cannot let the later one win.
- A rule nested in a list, such as `&:hover, &.on { & b { … } }`, applies under every selector in the list. Before, it applied under the last one only. A list that names a pseudo-element, such as `&::before, &::after`, takes no nested rule and `rule-out-of-place` says so: a browser drops the pseudo-elements there.
- An arm of a list that does not name the element, such as `b` in `&:hover, b { … }`, is about a `b` inside the element, as in CSS nesting. Before, it styled every `b` on the page.
- `all` clears a prefixed property written before it, such as `-webkit-transition`, and a prefixed shorthand written after a longhand it sets is reported.
- `override-out-of-order` compares two shorthands that only overlap, such as `border-top` under `@media print` and then `border-color`, and stays quiet about an `!important` declaration beside an ordinary one, two arms of one `match` or `when … else`, and two breakpoints that never hold together.
