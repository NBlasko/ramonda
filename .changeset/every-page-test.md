---
"create-ramonda": minor
---

An SSR project with the `testing` add-on starts with `src/every-page.test.tsx`. It renders every page on the server at the address a reader opens, hydrates it, and fails on any diagnostic on the way.

It catches two faults nothing else in a new project did: a query or a hash read into the markup of a page that was baked without one, and a page with a `:param` that throws, which no build renders. A route added to the table fails the type check until it has an address there.
