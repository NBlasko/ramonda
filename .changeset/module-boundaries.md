---
"@ramonda/check": minor
---

Module boundaries, on where `src/modules/` exists. A module is a folder under it: its root files are
public, its subfolders private, and the rest of `src/` is the app. Four reports fail the run: a file
importing another module's private file, a module importing the app, modules importing each other in a
cycle (a type import counts), and a file directly in `src/modules/` in no module. Imports are resolved
the way TypeScript resolves them, path aliases and `import … = require()` included; test files are
not judged. A `ramonda-check-ignore` holds any of the four while it is fixed; for a cycle it goes on the
import that is going, and a cycle the rest still holds is reported.
