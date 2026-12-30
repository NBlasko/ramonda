---
"@ramonda/check": minor
---

New rule `props-read-as-a-whole`: `<div {...this.props}>`, `const { tone, ...rest } = this.props`, `Object.keys(this.props)`, `"title" in this.props` and the like. Props are read by name and the object they are read from lists none, so each of these gives nothing, and what the caller wrote is lost without a word. The report writes out the call to use instead: `{...forwarded(this, ["tone", "children"])}`.
