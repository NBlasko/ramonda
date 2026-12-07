---
"@ramonda/check": patch
---

`interval-with-no-cleanup` reads an id through a cast: `this.timer = setInterval(…) as unknown as number`, which a project typed for both Node and the browser writes, was read as an id kept nowhere, so a component clearing it in `@destroyed` was reported. Parentheses, `!` and `satisfies` are looked through as well, on both sides — `clearInterval(this.timer!)` clears `timer`.
