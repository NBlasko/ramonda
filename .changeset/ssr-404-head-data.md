---
"create-ramonda": patch
---

The SSR template bakes `404.html` from the same fields as every other page, `data` included: the `<html data-*>` attributes the `"*"` route's `Head` sets — a theme, say — are on the not-found page too.
