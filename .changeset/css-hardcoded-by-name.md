---
"@ramonda/css": minor
---

`hardcoded: false` set by a property's name or on `"*"` is enforced by the build too:

- Before, only a kind selector such as `"<color>"` reached the build's rules. Under `color: { hardcoded: false }` or `"*": { hardcoded: false }`, the editor and `ramonda-css` refused `color: red` and `padding-left: 8px`, and `npm run dev` served them. A composite property, such as `border: 1px solid red`, was refused by nothing.
- A `values` list that holds a keyword in a third spelling, such as `position: { values: ["Absolute"] }`, is refused when the config loads, with the spelling to write. Before, no spelling of it could be written at a use site.
