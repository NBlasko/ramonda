---
"@ramonda/check": minor
---

New rule, `component-without-a-name`: a component or a hook written as a class expression
(`const Card = class extends Component {…}`) or as an `export default class` with no name is refused.
No rule about a class read either shape, so a component written that way passed the whole check in
silence. Declare it — `export class Card extends Component`; a class a function makes is declared inside
it and returned.
