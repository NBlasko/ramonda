---
"@ramonda/core": patch
---

A node taken out of the page is let go of once. A component's nodes were released when it was dropped and again
when they were taken out, and an element's children once by walking the element and again through its record:
clearing 1,000 rows of five components visited 23,000 nodes for the 10,000 that went. An element with a record
now lets its children go through the record — each child node and each component in it, in order — and then
lets go of only what the record does not name, such as a node app code put there; an element that hosts a
portal's block is walked as before.

`@destroyed` runs in the order components stand on the page — the order they mounted in — each after every
component inside it. Before, a component wrapped in an element went ahead of its siblings, so for
`<tr><A /><B (holding C) /><td><D /></td><E /></tr>` the order was C, D, A, B, E and is now A, C, B, D, E. An
element's ref is cleared before the components in it are let go of. Inside an element a `Portal` renders into, both
are as they were. A component's hooks still go in reverse of the order they were made, before the component's own
`@destroyed`.
