import { Component, Hook, bootstrap, state } from "@ramonda/core";

class Plain extends Hook<{ n: unknown; run?: () => unknown; owner?: unknown; Row?: unknown }> {}

const KEY = "tick";
const LOOKUP = { a: { tick: 1 }, b: { tick: 2 } };

function labelOf(owner: { tick: number }): string {
  return `#${owner.tick}`;
}

/** A props callback written once and shared, handed to `use` by name. */
const sharedProps = (self: Shapes) => ({ n: labelOf(self) });
/** One that reads `this`, which is not the owner outside the class. */
// biome-ignore lint/complexity/useArrowFunction: the shape under test
const sharedThis = function (this: { tick: number } | undefined) {
  return { n: this?.tick };
};

class Base extends Component {
  label(): string {
    return "base";
  }
  shared(self: Shapes) {
    return { n: labelOf(self) };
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
  // REPORTED — the owner anywhere but `self.member`, `self[key]` or a destructure's source: by name,
  // through a literal, through a branch, by an assignment, taken back out of a literal, as a default, in
  // a `for … of`, handed to a function, put in the props, spread.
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
  l5 = this.use(Plain, (self: Shapes) => ({ n: [self][0].tick }));
  l6 = this.use(Plain, (self: Shapes, s: Shapes = self) => ({ n: s.tick }));
  l7 = this.use(Plain, (self: Shapes) => {
    let n = 0;
    for (const s of [self]) n = s.tick;
    return { n };
  });
  l8 = this.use(Plain, (self: Shapes) => {
    const { s = self }: { s?: Shapes } = {};
    return { n: s.tick };
  });
  l9 = this.use(Plain, (self: Shapes) => ({ n: labelOf(self) }));
  l11 = this.use(Plain, (self: Shapes) => ({ n: 0, ...self }));

  // REPORTED — the twenty-fourth review: the owner handed on in a method's computed name, evaluated as
  // the object is built; a rest copy of it, in a local and in the parameter; an array destructure of it.
  m1 = this.use(Plain, () => ({
    n: 0,
    run: {
      [labelOf(this)]() {
        return 1;
      },
    },
  }));
  r1 = this.use(Plain, (self: Shapes) => {
    const { ...all } = self;
    return { n: labelOf(all) };
  });
  r2 = this.use(Plain, ({ ...all }: Shapes) => ({ n: labelOf(all) }));
  r3 = this.use(Plain, (self: Shapes) => {
    const [first] = self as unknown as number[];
    return { n: first };
  });

  // REPORTED — the twenty-fifth review: a callback handed by name is read as one written here.
  n1 = this.use(Plain, sharedProps);
  // REPORTED — the twenty-sixth review: `this` in a callback written outside the class.
  n2 = this.use(Plain, sharedThis);
  // REPORTED — the twenty-seventh review: `this` in a `function` callback written here is not the
  // owner either; the runtime calls it as a plain function.
  // biome-ignore lint/complexity/useArrowFunction: the shape under test
  n3 = this.use(Plain, function (this: Shapes) {
    return { n: this.tick };
  });
  // REPORTED — and a method handed as `this.build` is read like one written here.
  n4 = this.use(Plain, this.build);

  build(self: Shapes) {
    return { n: labelOf(self) };
  }
  // REPORTED — the twenty-eighth review: a static member of that name does not hide the base's method.
  static shared(): void {}
  n5 = this.use(Plain, this.shared);
  // REPORTED — a getter or setter in an object written in the callback, but at the top of the props;
  // and `this` in the getter at the top of the props (cut
  // out of the run model, after review rounds on fix/hook-props-followups found faults in nothing else).
  o1 = this.use(Plain, (self: Shapes) => {
    // A getter and a setter of one key: one shape, reported once (round 9).
    const o = {
      get v() {
        return self.tick;
      },
      set v(_x: number) {},
    };
    return { n: o.v };
  });
  o2 = this.use(Plain, (self: Shapes) => ({
    n: {
      get v() {
        return self.tick;
      },
    },
  }));
  o3 = this.use(Plain, (self: Shapes) => {
    const o = {
      set v(_x: number) {
        void self.tick;
      },
    };
    o.v = 1;
    return { n: 0 };
  });
  o4 = this.use(Plain, (self: Shapes) => ({
    now: () => self.tick,
    get n() {
      return this.now() + this.now(); // reported once, for the getter
    },
  }));
  o8 = this.use(Plain, () => {
    const base = { now: () => 1 };
    return {
      __proto__: base,
      get n() {
        return super.now();
      },
    };
  });
  o9 = this.use(Plain, (self: Shapes) => {
    const o = {
      *[Symbol.iterator]() {
        yield self.tick;
      },
    };
    return { n: [...o].length };
  });
  o6 = this.use(Plain, () => ({
    get n() {
      return labelOf(this as unknown as Shapes);
    },
  }));

  // Not reported: a destructure of the owner names what it takes; a member read off it; a key read by
  // `self[k]`; a computed key in a destructure of something else, a table indexed by a prop included;
  // `arguments` of a function of its own; the owner named in a type; the owner as a value in the props
  // returned, written there, in either arm of a branch, or held by a `const` whose one use is the return; a computed key or a rest copy nested under a
  // member, as one of `self.props` is.
  v1 = this.use(Plain, (self: Shapes) => {
    const { tick } = self;
    return { n: tick };
  });
  v2 = this.use(Plain, (self: Shapes) => {
    const t = self.tick;
    return { n: t };
  });
  v3 = this.use(Plain, ({ tick }: Shapes) => ({ n: tick }));
  v4 = this.use(Plain, (self: Shapes) => ({ n: self[KEY] }));
  v5 = this.use(Plain, (self: Shapes) => {
    const { [KEY]: x } = LOOKUP[self.tick > 0 ? "a" : "b"];
    return { n: x };
  });
  v6 = this.use(Plain, () => ({
    n: 0,
    run: function () {
      // biome-ignore lint/complexity/noArguments: the shape under test
      return arguments.length;
    },
  }));
  v8 = this.use(Plain, (self: Shapes) => ({ n: 0, owner: self as Shapes }));
  v9 = this.use(Plain, () => {
    return { n: 0, owner: this };
  });
  v10 = this.use(Plain, (self: Shapes) => (self.tick > 0 ? { n: 0, owner: self } : { n: 1, owner: null }));
  v11 = this.use(Plain, ({ props: { [KEY]: v } }: Shapes & { props: { tick: number } }) => ({ n: v }));
  v12 = this.use(Plain, ({ props: { ...rest } }: Shapes) => ({ n: rest }));
  v13 = this.use(Plain, (self: Shapes) => {
    const { [KEY]: v } = self.props as { tick: number };
    return { n: v };
  });
  // Not reported — the twenty-eighth review: core binds a method to the instance, so `this` in one
  // handed as `this.build` IS the owner.
  // Not reported — the thirty-first review: the owner chosen by a branch in the returned props.
  v17 = this.use(Plain, (self: Shapes) => ({ n: 0, owner: self.tick > 0 ? self : undefined }));
  v15 = this.use(Plain, this.fromThis);
  // Not followed — the twenty-ninth review: a bound argument shifts the parameters, so `label` is not
  // the owner.
  // biome-ignore lint/complexity/useArrowFunction: the shape under test
  v16 = this.use(
    Plain,
    function (label: string) {
      return { n: [label] };
    }.bind(this, "x"),
  );
  fromThis() {
    return { n: this.tick };
  }
  v14 = this.use(Plain, (self: Shapes) => {
    const bag = { n: 0, owner: self };
    return bag;
  });
  v7 = this.use(Plain, (self: Shapes) => {
    const t: typeof self.tick = 0;
    return { n: t };
  });
  // Not reported — a getter at the top of the props (core reads it inside `use()`, and every rule counts
  // it as run); a method in a local object that does not use `this`.
  v18 = this.use(Plain, (self: Shapes) => ({
    get n() {
      return self.tick;
    },
  }));
  // Not reported — a `function` handler whose `this` is the element, not an object written here (round 3
  // of fix/router-lock-and-shapes).
  v20 = this.use(Plain, () => ({
    n: (
      <button
        type="button"
        onclick={function (this: HTMLButtonElement) {
          this.blur();
        }}
      >
        x
      </button>
    ),
  }));
  // Not reported — a `function` value in a handler map: called by whoever it is handed to, with that
  // caller's `this` (round 4 of fix/router-lock-and-shapes).
  v21 = this.use(Plain, () => ({
    n: {
      click: function (this: HTMLElement) {
        this.blur();
      },
    },
  }));
  // Not reported — a method of a local object using `this`: a call of any member already counts them
  // all as run; and a handler map written with shorthand, as `v21` is with `function` (round 5 of
  // fix/router-lock-and-shapes).
  v22 = this.use(Plain, (self: Shapes) => {
    const o = {
      now: () => self.tick,
      at() {
        return this.now();
      },
    };
    return { n: o.at() };
  });
  v23 = this.use(Plain, () => ({
    n: {
      click(this: HTMLElement) {
        this.blur();
      },
    },
  }));
  v19 = this.use(Plain, (self: Shapes) => {
    const o = {
      at() {
        return self.tick;
      },
    };
    return { n: o.at() };
  });

  render() {
    return <p>{this.tick}</p>;
  }
}

bootstrap(<Shapes />, null);
