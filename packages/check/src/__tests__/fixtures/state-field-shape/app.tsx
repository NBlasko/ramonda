import { Component, state } from "@ramonda/core";

const KEY = "count";

/** Reported, three times: a private name, a computed one, a static field. */
export class Shapes extends Component {
  @state #hidden = 0;
  @state [KEY] = 0;
  @state static shared = 0;
  render() {
    return <div />;
  }
}

/** Not reported: a TypeScript `private` field is a plain name when it runs. */
export class Private extends Component {
  @state private count = 0;
  @state open = false;
  render() {
    return <div />;
  }
}

/** A base with state, for the subclasses below. */
export class Panel extends Component {
  @state open = false;
  @state count = 0;
  render() {
    return <div />;
  }
}

/** Reported, twice: a plain field and a getter named as the base's state — not `toggle`, a name of its own. */
export class HidesIt extends Panel {
  open = true;
  get count() {
    return 1;
  }
  toggle() {}
}

/** Reported: a second `@state` on the name — the instance has it as state already. */
export class StatesItAgain extends Panel {
  @state override open = true;
}

/** Not reported: members with names of their own, a static, and a write in the constructor. */
export class KeepsIt extends Panel {
  label = "x";
  static count = 2;
  constructor(...args: ConstructorParameters<typeof Panel>) {
    super(...args);
    this.count = 5;
  }
}

/** Reported once: a method named as the base's state — its overload's signature is types only. */
export class MethodHides extends Panel {
  open(): void;
  open() {}
}

/** Not reported: `declare` narrows the type and writes nothing at run time. */
export class OnlyNarrows extends Panel {
  declare open: true;
}

/** Reported: a parameter property is a field of the subclass, written in the constructor's parameters. */
export class ParamHides extends Panel {
  constructor(
    public open: boolean,
    ...args: ConstructorParameters<typeof Panel>
  ) {
    super(...args);
  }
}
