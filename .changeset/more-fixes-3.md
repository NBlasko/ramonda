---
"@ramonda/check": minor
---

`ramonda-check --fix` answers more faults. An `aria-live` that undoes its role is removed: `role="alert" aria-live="polite"` becomes `role="alert"`, which interrupts as an alert should.

`live-region-that-contradicts-its-role` no longer reports `role="timer"`: a timer is silent by default, and `aria-live` is what makes it speak.
