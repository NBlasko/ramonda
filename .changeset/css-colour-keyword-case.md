---
"@ramonda/css": patch
---

Under a config that takes colours only from tokens (`"<color>": { hardcoded: false }`), case no longer changes the answer:

- **Breaking:** a named colour in another case is still a colour written out. The build, which runs no TypeScript, served `color: Red`. It now refuses it as it refuses `red`. A custom property is still read exactly, since `--area: Highlight` is a name.
- **Breaking:** `transparent`, `currentcolor` and `currentColor` are taken only in those spellings, everywhere. Before, a shorthand let `border: 1px solid TRANSPARENT` through while a longhand refused `background-color: Transparent`. Both are now refused once, with the spelling to write.
