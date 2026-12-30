---
"@ramonda/check": minor
---

`ramonda-check --fix` writes a field that holds an arrow function reading `this` as a method: `onPick = (id) => this.select(id)` becomes `onPick(id) { return this.select(id); }`. A field with a type of its own, a `#private` one, one that is written over, or one in a class with a base of the app's own is still only reported.

A component held in a `const` is written as a declaration: `const Card = class extends Component` becomes `class Card extends Component`, unless the class has another name inside or a type of the same name is beside it.

`aria-required="false"` beside `required` is removed, and the same for `disabled`, `checked`, `readonly`, `hidden` and `open`: the HTML attribute already says it, and the `aria-*` tells a screen reader the opposite.
