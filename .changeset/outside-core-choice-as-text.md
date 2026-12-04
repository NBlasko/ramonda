---
"@ramonda/form": patch
"@ramonda/check": patch
---

A number or a day chosen from a `<Select>` or radios is now told to hold the choice as text in the
schema — `string()` in bguard, `z.string()` in Zod — and to turn it into a number or a date where it is used. The
advice was `z.coerce.number()`, which did not clear the report: a coercing schema's input side is
`unknown` in bguard and Zod 4, so the field had no `inputValue`. `ramonda-check` gives the same advice
for a day as for a number, instead of `<input type="date">`.
