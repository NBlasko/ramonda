---
"@ramonda/core": minor
"@ramonda/build": minor
---

Beside each template it compiles, `@ramonda/build` writes the code that puts that template's values on the page:
each element with a hole found by its place in the template, and each hole written by what it is — a class, an
attribute, a listener, a text, children — as the compiler knew it from the name and the tag. A block built that
way is updated by the same code, and nothing is read from the template's description on either pass. A field, a
media element, and an element with a `ref`, a `style` or a name kept in a property are written through the
attribute diff, as before. A block a hydration adopted is updated from the description.

`@ramonda/core`'s `jsx-runtime` and `jsx-dev-runtime` export what that code calls: `__attr`, `__on`, `__text`,
`__retext`, `__children`, `__rechildren`, `__ruled` and `__reruled`.

A listener written this way is added before the one it replaces is taken off, so a value the DOM refuses leaves
the old listener in place until an update hands one the DOM accepts.

Measured with js-framework-benchmark (Ryzen 5 2500U, Chrome; the median of three runs of fifteen), script, with
the code the compiler writes: create 1,000 rows written as a method 26.4 → 18.4 ms, as components 58.7 → 50.4 ms;
create 10,000 rows 205.2 → 156.3 ms; append 1,000 rows 32.5 → 26.3 ms; memory after creating 1,000 rows
3.53 → 3.14 MB. The benchmark's bundle grows by 1.7 KB minified, 0.4 KB compressed.
