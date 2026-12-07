---
"@ramonda/check": patch
---

`field-set-by-an-event` reads a `function` handed the component's `this` — `forEach(function () { … }, this)`, `.call(this)` — as the component's own, as the other rules on this branch do, so an edit sent from one during a commit is reported. One handed another object is still that object's.
