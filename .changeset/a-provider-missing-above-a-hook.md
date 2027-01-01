---
"@ramonda/check": minor
---

`ramonda-check` reports a missing provider when a package's context is read through the package's hook, as `Query` reads its client. An app with a `Query` and no `QueryClientProvider` used to pass, and each page with a query threw.

It is reported when the app never names anything that may publish the context — a provider, or a function of that package, whose body is not installed — and no other package it has installed uses the one the context comes from. A provider that is named and stands in the wrong place is still found only when the page renders.
