---
"@ramonda/css": minor
---

The app proves a package's `needs`. Its build — Vite or esbuild — and its `ramonda-css` check stop at a need the app's `tokens` do not declare, or declare as another kind, and name the package, the token and the line to add to the app's `ramonda.css.ts`. A narrower kind meets a wider need: a `length` where a package needs a `length-percentage`, an `integer` where it needs a `number`. The check proves against the tsconfig's own config when it is an app's, and proves every package its program takes styles from; a build proves against the config where the bundler runs. A build that passed with a need unmet — a `var()` nothing set — now stops.
