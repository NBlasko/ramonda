---
"@ramonda/check": minor
---

`ramonda-check --fix` names the field in an `autocomplete` no browser knows, where the word can only mean one: `zip` becomes `postal-code`, `phone` becomes `tel`, `shipping city` becomes `shipping address-level2`. `password` is still only reported, as it may be the current one or a new one.

`--fix` also takes `async` off a `render()` that awaits nothing and returns markup. One that awaits is still only reported: its data has to be loaded outside the render.

`live-region-that-contradicts-its-role` no longer reports `role="timer"`: a timer is silent by default, and `aria-live` is what makes it speak.

`ramonda-check --fix` no longer removes a contradicting `aria-*` that has a comment inside it or after it, and leaves an attribute written twice in different letter case to its author.

`async-render` no longer reports a `static async render()`, which is not the one a component renders with.
