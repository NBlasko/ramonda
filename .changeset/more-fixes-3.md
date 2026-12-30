---
"@ramonda/check": minor
---

`ramonda-check --fix` names the field in an `autocomplete` no browser knows, where the word can only mean one: `zip` becomes `postal-code`, `phone` becomes `tel`, `shipping city` becomes `shipping address-level2`. `password` is still only reported, as it may be the current one or a new one.

`live-region-that-contradicts-its-role` no longer reports `role="timer"`: a timer is silent by default, and `aria-live` is what makes it speak.

`ramonda-check --fix` no longer removes a contradicting `aria-*` that has a comment inside it or after it, and leaves an attribute written twice in different letter case to its author.
