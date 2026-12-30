---
"@ramonda/check": minor
---

`ramonda-check --fix` answers more faults. An `aria-live` that undoes its role is removed: `role="alert" aria-live="polite"` becomes `role="alert"`, which interrupts as an alert should.
