---
"@ramonda/check": minor
---

`tag-needs-its-parent`, `interactive-inside-interactive` and `parent-with-a-foreign-child` now see through a component. `<a><NavLink /></a>` is reported when `NavLink` gives an `<a>`, and so is a `<div>` between the tags of a component that puts a `<ul>` around its children. A component of the app is read from its source and an installed one from its package's graph, which now says which tags each component gives and which it puts around its children. A package built with an earlier version is read as before, until it is built again.

A component a package gives out as a constant under another type, `export const NavLink = Anchor as …`, is now found in its graph too.
