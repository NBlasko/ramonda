---
"@ramonda/check": minor
---

`live-region-that-contradicts-its-role` no longer reports `role="timer"`: a timer is silent by default, and `aria-live` is what makes it speak.

`ramonda-check --fix` no longer removes a contradicting `aria-*` that has a comment inside it or after it, and leaves an attribute written twice in different letter case to its author.
