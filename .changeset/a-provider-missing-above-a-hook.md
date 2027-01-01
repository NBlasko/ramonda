---
"@ramonda/check": minor
---

`ramonda-check` reports a missing provider when the context is read through a hook, as `Query` and `Navigator` read theirs. An app with a `Query` and no `QueryClientProvider` used to pass, and each page with a query threw. It is reported when nothing the app mounts publishes the context; a provider that is there and in the wrong place is still found only when the page renders.

Nothing is reported where the provider may be in something that could not be read: a hook chosen at runtime, or a package that ships no graph or one an older version wrote. A context declared `optional` is not reported either.
