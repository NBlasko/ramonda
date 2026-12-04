---
"@ramonda/check": patch
---

A computed key of an object literal's method or accessor — `{ [this.k]() { … } }` — is now read where it is written: it runs while the object is built, though the method's body runs later. `cached-read-of-a-plain-field`, `fresh-object-in-hook-props`, `field-read-before-it-is-declared` and `clock-read-while-rendering` see a read in one.
