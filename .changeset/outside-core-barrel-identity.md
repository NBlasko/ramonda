---
"@ramonda/check": patch
---

A core function or lifecycle decorator reached through an app's own barrel — `export * from "@ramonda/core"`, then `list` or `@created` from it, or `ui.list` through its namespace — is core's in every rule. The identity question for a function stopped at a star re-export, and `lifecycle-env` kept its own copy of the decorator one without the step that answers it, so `fresh-array-to-list`, `row-reads-a-plain-field`, `row-compares-a-shared-value`, `markup-helper-in-render`, `unguarded-async-lifecycle`, `field-set-by-an-event` and the request rules went quiet there. A namespace of core itself is read in four rules that asked a plain name only: `core.Head`, `core.createContext`, `core.requestKey` and `core.list`.
