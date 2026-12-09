import { Component, Hook, bootstrap, state } from "@ramonda/core";

class Plain extends Hook<{ n: unknown; run?: () => unknown; owner?: unknown; Row?: unknown }> {}

const KEY = "tick";

function labelOf(owner: { tick: number }): string {
  return `#${owner.tick}`;
}

class Base extends Component {
  label(): string {
    return "base";
  }
}

class Shapes extends Base {
  @state tick = 0;

  // REPORTED — `arguments` in a `function` callback.
  a1 = this.use(Plain, function (_self: Shapes) {
    // biome-ignore lint/complexity/noArguments: the shape under test
    return { n: (arguments[0] as Shapes).tick };
  });
  // REPORTED — `super`.
  s1 = this.use(Plain, () => ({ n: super.label() }));
  // REPORTED — a computed key in a destructure: of the parameter, and of a local taken off the owner.
  k1 = this.use(Plain, ({ [KEY]: v }: Shapes) => ({ n: v }));
  k2 = this.use(Plain, (self: Shapes) => {
    const { [KEY]: v } = self;
    return { n: v };
  });
  // REPORTED — a class written in the callback.
  c1 = this.use(Plain, () => {
    class Row {}
    return { n: 0, Row };
  });
  // REPORTED — the owner held whole by a local: by name, through a literal, through a branch, by an
  // assignment.
  l1 = this.use(Plain, (self: Shapes) => {
    const s = self;
    return { n: s.tick };
  });
  l2 = this.use(Plain, (self: Shapes) => {
    const [s] = [self];
    return { n: s.tick };
  });
  l3 = this.use(Plain, (self: Shapes) => {
    const s = self.tick > 1 ? self : self;
    return { n: s.tick };
  });
  l4 = this.use(Plain, () => {
    let s: Shapes | undefined;
    s = this;
    return { n: s.tick };
  });

  // Not reported: a destructure of the owner names what it takes; a member read off it; the owner
  // handed to a function, or to the hook; a key read by `self[k]`; a computed key in a destructure of
  // something else; `arguments` of a function of its own.
  v1 = this.use(Plain, (self: Shapes) => {
    const { tick } = self;
    return { n: tick };
  });
  v2 = this.use(Plain, (self: Shapes) => {
    const t = self.tick;
    return { n: t };
  });
  v3 = this.use(Plain, (self: Shapes) => ({ n: labelOf(self), owner: self }));
  v4 = this.use(Plain, (self: Shapes) => ({ n: self[KEY] }));
  v5 = this.use(Plain, () => {
    const { [KEY]: x } = { tick: 1 };
    return { n: x };
  });
  v6 = this.use(Plain, () => ({
    n: 0,
    run: function () {
      // biome-ignore lint/complexity/noArguments: the shape under test
      return arguments.length;
    },
  }));

  render() {
    return <p>{this.tick}</p>;
  }
}

bootstrap(<Shapes />, null);
