---
"@ramonda/router": patch
"create-ramonda": patch
---

`matchCompiled` strips a trailing slash before it matches, as the Router does. A server that set its status with it, as the SSR template does, answered `/players/8/` with a 404 while rendering the player.

The ISR cache strips it too, so `/about/` is the cached `/about` and not a live render on every request; and the SSR template's server strips it before it looks a page up among the baked static pages; files and the `/assets/` 404 still take the path as asked.
