---
"@ramonda/check": minor
---

`ramonda-check` reports a missing provider when the context is read through a hook, as `Query` and `Navigator` read theirs. An app with a `Query` and no `QueryClientProvider` above it used to pass, and each page with a query threw. The report names the component that uses the hook, and that line. Nothing is reported where a provider above could not be read: a hook chosen at runtime, or a package that ships no graph or one an older version wrote. A context declared `optional` is still not reported.
