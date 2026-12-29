---
"@ramonda/build": patch
"@ramonda/css": patch
"@ramonda/mcp": patch
"@ramonda/server": patch
"create-ramonda": patch
---

Dependencies moved to their latest minor: `magic-string` 1.5 and `oxc-parser` 0.164 (build, css), the MCP SDK 2.6 (mcp), `linkedom` 0.18.15 (server) and `@clack/prompts` 1.9 (create-ramonda); a new project's dev tools are the current ones, Vite 8.4 among them.

`@ramonda/css` reads mdn-data 2.39: `text-autospace-size`, `text-decoration-skip-spaces` and `view-transition-group` are known properties now, a few initial values are corrected, and `margin-trim` and `scroll-marker-group`, whose grammars grew past a keyword list, are typed as any value — their values are still checked, against the grammar and the words the engines were measured to take, so `margin-trim: inline` passes as before.

It also reads what Chromium 161, Firefox 162 and WebKit 27.2 — the engines Playwright 1.66 ships — report. `line-clamp` resets `block-ellipsis`, `continue` and `max-lines` in WebKit now, the one engine that has it, so `line-clamp: none` written after a class setting one of them wins over it, as plain CSS does. `animation: auto` is still reported as read differently across engines although the newest three agree: a reader on an older Firefox or Safari still gets another animation, and a value once contested stays contested.
