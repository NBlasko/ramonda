---
"@ramonda/build": patch
"@ramonda/css": patch
"@ramonda/check": patch
---

Four patterns that took the square of their input's length now take linear time: JSX text trimming in the build, the `!important` strip and two selector reads in the CSS checker. A long line of `/` no longer slows `ramonda-check` on a file. Nothing they report or produce changes.
