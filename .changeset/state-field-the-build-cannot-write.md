---
"@ramonda/check": minor
---

`state-field-the-build-cannot-write` reports, as an error, `@state` on a `#private` field — a decorator cannot see its reads, so writing it renders nothing — on a field with a computed name, and on a `static` field. A TypeScript `private` field is the answer: private when it type-checks, a plain name when it runs.
