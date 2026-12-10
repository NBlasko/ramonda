---
"@ramonda/router": minor
"create-ramonda": minor
---

**Breaking:** `parseUrlString`, `buildUrl` and `matchParams` are no longer exported. Each takes or gives a string nothing checks, a second way beside the typed routes and `params` that answer the same questions, and no app used them. The router keeps them inside.

Two stay: `matchCompiled`, which a server uses to tell which route a request is (the SSR template sets its 404 status with it), and `sanitizeHref`, the guard for an href built from data. If you used `matchParams(path, "/players/:id")`, put the pattern in a table with `createRoutes` and ask `matchCompiled(path, table)`.
