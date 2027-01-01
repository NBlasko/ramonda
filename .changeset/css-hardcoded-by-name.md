---
"@ramonda/css": minor
---

**Breaking:** `hardcoded: false` set by a property's name or on `"*"` is enforced by the build too:

- Before, only a kind selector such as `"<color>"` reached the build's rules. Under `color: { hardcoded: false }` or `"*": { hardcoded: false }`, the editor and `ramonda-css` refused `color: red` and `padding-left: 8px`, and `npm run dev` served them. A composite property, such as `border: 1px solid red`, was refused by nothing, and under `"*"` neither was a custom property, such as `--gap: 8px`. The editor also stops offering colour words and colour functions there.
- A colour word inside a string or a `url()`, such as `url(/img/red.png)`, is no longer read as a colour. A `@@font-face` or `@@property` descriptor is not held to tokens, since it can take neither a token nor `var()`.
- A `values` list that holds a keyword in a third spelling, such as `position: { values: ["Absolute"] }`, is refused when the config loads, with the spelling to write. The list is read as `ramonda-css format` reads a use site. So is a value with such a word among several, a property name in another case on `transition-property`, and such a keyword on a kind selector. Before, no spelling of it could be written at a use site.
