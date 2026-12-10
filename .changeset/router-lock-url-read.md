---
"@ramonda/router": patch
---

A test now locks where the Router re-reads the URL on hydration: in its `@created`, so a child reading `hashParams` in its own `@created` or `@mounted` sees the browser's URL, hash included, and not the server's. Moving the re-read after hydration had been made and reverted twice; the router's tests passed either way.
