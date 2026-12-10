---
"@ramonda/router": minor
"create-ramonda": minor
---

**Breaking:** `parseUrlString`, `buildUrl` and `matchParams` are no longer exported. Each takes or gives a string nothing checks, a second way beside the typed routes and `params` that answer the same questions, and no app used them. The router keeps them inside.

Two stay: `matchCompiled`, which a server uses to tell which route a request is (the SSR template sets its 404 status with it), and `sanitizeHref`, the guard for an href built from data. If you used `matchParams(path, "/players/:id")` in the app, the route's own `params` already hold the values. A server that asked it which route a request is asks `matchCompiled(path, routes)` of the table it registered, and compares the `key` it returns: `"*"` is the fallback, whether the table has one or not. A plain script with no route table has no replacement; copy the pattern match it needs.
