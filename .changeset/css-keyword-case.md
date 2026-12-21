---
"@ramonda/css": minor
---

A keyword is taken in one spelling, in the build too:

- A keyword in another case is reported: `position: Absolute` says `` `Absolute` is written `absolute` ``, and `ramonda-css format` fixes it. Before, the build served it, and on the properties typed as a union the editor refused it. Lower case is taken, and so is the spelling the CSS specification prints: `currentColor`, `ButtonText`, `Canvas`.
- A word a property does not take is reported by the build on every property. Before, the properties typed as a union, such as `position` and `text-align`, were left to TypeScript, which the build does not run. So `npm run dev` served `position: statik` and a browser dropped it.
- The editor and `ramonda-css check` say each of these once. The compiler's own word about the same fault is dropped.
- The five properties whose keywords the specification prints with capitals, such as `text-rendering: optimizeLegibility` and `pointer-events: visibleFill`, now take the lower case spelling in their type too. Before, the formatter's lower case was a type error there.
- A type error after a block, on the same line, is no longer hidden behind a rule's report about the block.
