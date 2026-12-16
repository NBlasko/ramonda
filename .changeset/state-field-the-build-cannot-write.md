---
"@ramonda/check": minor
---

`state-field-the-build-cannot-write` reports, as an error, `@state` on a `#private` field — a decorator cannot see its reads, so writing it renders nothing — on a field with a computed name, and on a `static` field. A TypeScript `private` field is the answer: private when it type-checks, a plain name when it runs.

`state-hidden-by-a-subclass` reports, as an error, a subclass member — a plain field, a getter, a method — named as a `@state` field it inherits: a plain field holds the value and no write of it renders again, and a getter or a method answers in its place, differently with the build and without. Re-declaring it as `@state` is not reported.
