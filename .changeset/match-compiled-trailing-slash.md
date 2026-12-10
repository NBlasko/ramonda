---
"@ramonda/router": patch
---

`matchCompiled` strips a trailing slash before it matches, as the Router does. A server that set its status with it, as the SSR template does, answered `/players/8/` with a 404 while rendering the player.
