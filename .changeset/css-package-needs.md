---
"@ramonda/css": minor
---

A package's `ramonda.css.ts` may declare `needs` instead of `tokens`: the tokens its blocks read, by name and kind, with no value — `needs: { $color: kind("color", ["surface", "primary.main"]) }`. Its blocks read them as an app's read `tokens`, and the kind checks every use. A package reads a need and never sets it: setting one is reported, and `toStyle` refuses it with a type that says the app sets it (`SetByTheApp`, exported). A name every JavaScript object already has (`constructor`, `__proto__`) is refused. Codegen writes the types and no stylesheet, and removes one an earlier run wrote, because only the app that uses the package can say what a token is: a package's own values went nowhere, or fought the app's `:root` over import order. A config with both `tokens` and `needs`, a list under `tokens` and values under `needs` are refused. The app proving it declares every need comes next.
