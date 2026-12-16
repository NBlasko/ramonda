---
"@ramonda/css": minor
---

The app proves a package's `needs`. Its build — Vite or esbuild — and its `ramonda-css` check stop at a need the app's `tokens` do not declare, or declare as another kind, and name the package, the token and the line to add to the app's `ramonda.css.ts`. A narrower kind meets a wider need: a `length` where a package needs a `length-percentage`, an `integer` where it needs a `number`. The check proves a package only when the app takes styles from it. A build that passed with a need unmet — a `var()` nothing set — now stops.
