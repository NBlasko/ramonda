---
"@ramonda/css": patch
---

On a Vite 8 dev server, a stylesheet asked for while a save is still being handled has the new rules. Before, Vite could keep the previous save's rules, and the page showed them until the next save.
