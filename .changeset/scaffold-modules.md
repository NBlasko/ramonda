---
"create-ramonda": minor
---

A new project starts in modules: the first page is `src/modules/home/`, and `src/App.tsx` imports it —
in the SSR template each page is a module, with the style blocks they share in `src/modules/ui`.
`AGENTS.md` says where code goes and what `ramonda-check` holds a module to. There is no option: a
project that starts flat stays flat, and one layout is what the docs, the template and the checker
describe. Delete `src/modules/` and the boundary checks switch off.
