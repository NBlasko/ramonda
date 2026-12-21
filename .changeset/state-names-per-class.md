---
"@ramonda/core": patch
---

A component instance makes less for hydration: the names of a class's `@state` and `@persist` fields are held once, on its prototype, not in a set every instance makes; and the record of what each serialized field's initializer produced — which only the server's serializer reads, to leave out a field still at its initial primitive — is taken on the server alone, as the fields are initialized, and kept beside the instance rather than on it, so a client makes none and a hook that freezes itself is remembered too.
