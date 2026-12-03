---
"@ramonda/check": patch
---

`unexposed-env-read` is asked only of a project whose `package.json` lists `@ramonda/build`: that plugin
is what replaces Vite's `VITE_` prefix, so a Ramonda app on plain Vite is no longer failed for reading
`VITE_*`. Three rules' advice no longer calls them warnings — every rule fails the run.

`row-compares-a-shared-value` no longer reports a hook's plain field, which never moves; a class that is
not a component; or one comparison twice when a base and its subclass both list over the inherited row.
`reset-the-model-does-not-hear` no longer reports text or a number beside a reset button as content
that may hold a field.
A line a base class writes is reported once, not once under the base and again under every subclass.
