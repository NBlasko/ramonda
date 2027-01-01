---
"create-ramonda": patch
---

A new SSR project's production server answers a page that throws with a plain message, and writes the stack to its log. It used to send the stack, with the server's file paths, to the visitor. In a project made earlier, change the last `catch` of `renderProd` in `server.mjs`.
