---
"@ramonda/core": patch
---

A hook, a `@compute`, a context's reader and an effect hold one object each, where they held four to seven functions and
the scope those shared; a write to `@state`, a render, a `@mounted`, a `@destroyed` and a `@watchProp` comparison make no
function of their own. What they do is unchanged.

Measured in headless Chromium against the version before it, in one run, creating 1,000 components that use two hooks,
two computes, a context and an effect: 11.2 → 7.7 MB allocated, and writing to each of them 4.4 → 3.6 MB. For 1,000 rows
of plain components: 9.2 → 8.6 MB and 5.3 → 5.0 MB. The client bundle is about 130 bytes larger, compressed.
