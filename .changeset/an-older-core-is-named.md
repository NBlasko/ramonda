---
"@ramonda/build": patch
---

A build whose `@ramonda/core` is older than the `@state` this package writes stops with what to do: upgrade the two together. It used to fail with `No matching export … for import "__state"` in every file that has a `@state` field, or with `__stateNames is not a function` in a test run.
