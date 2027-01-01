---
"@ramonda/css": minor
---

**Breaking:** a keyword is taken in one spelling, in the build too:

- A keyword in another case is reported: `position: Absolute` says `` `Absolute` is written `absolute` ``, and `ramonda-css format` fixes it. Before, the build served it, and on the properties typed as a union the editor refused it. Lower case is taken, and so is the spelling the CSS specification prints: `currentColor`, `ButtonText`, `Canvas`.
- A word a property does not take is reported by the build on every property. Before, the properties typed as a union, such as `position` and `text-align`, were left to TypeScript, which the build does not run. So `npm run dev` served `position: statik` and a browser dropped it.
- The editor and `ramonda-css check` say each of these once. The compiler's own word about the same fault is dropped.
- The types take both spellings too. The five properties whose keywords the specification prints with capitals, such as `text-rendering: optimizeLegibility`, now take the lower case. Under a config, a colour property now takes `currentColor`, `Canvas` and the other printed names.
- `ramonda-css format` fixes only a third spelling, and writes the printed one where there is one: `CANVAS` becomes `Canvas`, and `FLEX` becomes `flex`. It now also fixes a one-line block, a block's first and last lines, choices and `match` arms. It no longer changes a comment, a string or a token path.
- A type error after a block, on the same line, is no longer hidden behind a rule's report about the block.
