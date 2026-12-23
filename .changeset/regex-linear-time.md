---
"@ramonda/build": patch
"@ramonda/css": patch
"@ramonda/check": patch
---

Patterns that took the square of their input's length now take linear time: JSX text trimming in the build; in the CSS checker the `!important` strip, two selector reads, the number in a `@@property` or `@@keyframes` value, the module specifier a config proof reads, and the formatter's search for a block it put back. A long line of `/` no longer slows `ramonda-check` on a file. Nothing they report or produce changes.
