---
"@ramonda/core": patch
---

A component instance makes less for hydration: the names of a class's `@state` and `@persist` fields are held once, on its prototype, not in a set every instance makes; and the record of what each serialized field held as constructed — which only the server's serializer reads — is taken on the server alone, once the component knows its side, so a client makes none.
