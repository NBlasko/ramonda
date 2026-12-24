---
"@ramonda/form": minor
"@ramonda/check": patch
---

`@ramonda/form/bguard` needs bguard 0.16:

- `htmlConstraints` gives `type="datetime-local"` only to a `date()` or a `coerceDate()`. Before, text checked with `isValidDateTime` got it too, and the control's value, `2026-12-23T10:00`, has no seconds and no zone, so the schema refused every value the control could produce. That field gets no `type` now. The two are told apart by the `x-bguard-type` mark bguard 0.16 writes.
- A number or a day chosen in a `Select` or a radio is now told the fix that keeps it a number: hold the choice as text and name the coercion's input, with `coerceNumber<string>()` in bguard or `z.coerce.number<string>()` in Zod. A day stays text and the app builds a local one, because a coercion reads `2026-12-23` as midnight UTC. Before, the advice was `string()` and a conversion of the app's own, because a bare coercion's input is `unknown`. `RMF005` and `form-value-in-the-wrong-control` both say it.
