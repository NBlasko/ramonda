---
"@ramonda/check": minor
---

`ramonda-check` reports a missing provider when a package's context is read through the package's hook, as `Query` reads its client. An app with a `Query` and no `QueryClientProvider` used to pass, and each page with a query threw.

It is reported when nothing the app imports from the package can publish the context, and no other package it has installed uses that one. Importing a function of the package, whose body is not installed, is enough to keep it quiet. So is a provider that is there and stands in the wrong place, which is still found only when the page renders.
