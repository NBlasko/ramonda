---
"@ramonda/check": minor
---

`tag-needs-its-parent`, `interactive-inside-interactive` and `parent-with-a-foreign-child` now judge markup that shows only sometimes. `this.user ? <a /> : <button />` may show the link at any moment, so an `<a>` around that component is reported. `this.props.href ? <a /> : <button />` is judged by what the tag writes: `<a><Action href="/x" /></a>` is reported, and `<a><Action /></a>` is not. The same goes for the tags a component puts around its children, and for a component of an installed package, whose graph now says what each tag rests on. Where the condition cannot be read, nothing is reported.

`interactive-inside-interactive` and `parent-with-a-foreign-child` also read an element that has a spread on it.
