import { Component, Hook, bootstrap, compute, persist, state } from "@ramonda/core";

class Ready extends Hook<undefined> {
  ready = true;
}
class Uses extends Hook<{ on: unknown }> {}

class Base extends Component {
  inherited = true;
}

/** A callback written once and shared, handed to `use` by name (twenty-seventh review). */
const sharedOn = (self: Reported) => ({ on: self.limit });

class Reported extends Base {
  // REPORTED — a hook declared below: a TypeError at mount.
  a = this.use(Uses, (self: Reported) => ({ on: self.browser.ready }));
  // REPORTED — a plain field declared below: `undefined`, and it stays that way.
  b = this.use(Uses, (self: Reported) => ({ on: self.limit }));
  // REPORTED — `@state` declared below is undefined at that moment too.
  c = this.use(Uses, () => ({ on: this.count }));
  // REPORTED — through a destructured parameter.
  d = this.use(Uses, ({ limit }: Reported) => ({ on: limit }));
  // REPORTED — destructuring reads the field when the callback is called, even where the only use of
  // it is inside a function handed over in the bag: that function keeps the `undefined` it was given.
  e = this.use(Uses, ({ total }: Reported) => ({ on: () => total }));
  // REPORTED — `@state` with no initialiser is still made a signal at its own line, below this one.
  f = this.use(Uses, (self: Reported) => ({ on: self.pending }));
  // REPORTED — a rest element copies every field when the callback is called; `all.total` is one.
  g = this.use(Uses, ({ ...all }: Reported) => ({ on: () => all.total }));
  // A callback handed by name reads the same field too early (twenty-seventh review).
  h = this.use(Uses, sharedOn);
  // A getter in the props runs inside `use()`, and its value is kept: measured, `undefined` (round 3).
  j = this.use(Uses, (self: Reported) => ({
    get on() {
      return self.limit;
    },
  }));
  // An accessor of a local object runs by its own key: a setter written to, a getter read, and a getter
  // under a spread, which reads every key (round 4 of fix/hook-props-followups).
  k = this.use(Uses, (self: Reported) => {
    const o = {
      set x(_v: number) {
        void self.limit;
      },
    };
    o.x = 1;
    return { on: 1 };
  });
  l = this.use(Uses, (self: Reported) => {
    const o = {
      get v() {
        return self.limit;
      },
    };
    return { on: o.v };
  });
  m = this.use(Uses, (self: Reported) => {
    const o = {
      get v() {
        return self.limit;
      },
    };
    return { on: { ...o } };
  });
  // An object put in another local keeps its key: `w.o.v = 1` writes the setter (round 5).
  n = this.use(Uses, (self: Reported) => {
    const o = {
      set v(_x: number) {
        void self.limit;
      },
    };
    const w = { o };
    w.o.v = 1;
    return { on: 1 };
  });
  // A function held in a local object and called runs at once (TODO item 5).
  i = this.use(Uses, (self: Reported) => {
    const o = { run: () => self.limit };
    return { on: o.run() };
  });

  browser = this.use(Ready);
  limit = 10;
  total = 3;
  @state count = 0;
  @state pending?: number;

  render() {
    return <p />;
  }
}

class Silent extends Base {
  early = 5;
  ready = this.use(Ready);

  // Declared above: set by the time the callback runs.
  a = this.use(Uses, (self: Silent) => ({ on: self.early + (self.ready.ready ? 1 : 0) }));
  // A method and a getter live on the prototype, there from the start.
  b = this.use(Uses, (self: Silent) => ({ on: self.label() + self.doubled }));
  // A base class's field is set before this class's fields.
  c = this.use(Uses, (self: Silent) => ({ on: self.inherited }));
  // Read inside a function handed over in the bag: run later, when everything is set.
  d = this.use(Uses, (self: Silent) => ({ on: () => self.late }));
  // A `declare` field and one with no initialiser emit no assignment here: `props` is the base's, set
  // before this class's fields, and the other is `undefined` wherever it is declared.
  e = this.use(Uses, (self: Silent) => ({ on: self.props }));
  f = this.use(Uses, (self: Silent) => ({ on: self.typedOnly }));
  // Handed to the hook, not run: a bag returned through a `let`, one passed through `Object.freeze`
  // (round 1 of fix/hook-props-followups); a member of a local object handed over, and a frozen bag
  // returned (round 2).
  j = this.use(Uses, (self: Silent) => {
    // biome-ignore lint/style/useConst: the shape under test
    let p = { on: () => self.late };
    return p;
  });
  k = this.use(Uses, (self: Silent) => ({ on: Object.freeze({ run: () => self.late }) }));
  l = this.use(Uses, (self: Silent) => {
    const o = { run: () => self.late };
    return { on: o.run };
  });
  m = this.use(Uses, (self: Silent) => Object.freeze({ on: () => self.late }));
  // Round 4: a frozen local whose member is handed over; a member beside one that is called; a getter
  // nested in the bag, which core never reads; a function beside a getter that does not use `this`; a
  // setter nothing writes; and a bag returned through `let`.
  o = this.use(Uses, (self: Silent) => {
    const o = Object.freeze({ run: () => self.late });
    return { on: o.run };
  });
  p = this.use(Uses, (self: Silent) => {
    const o = { run: () => self.late, id: () => 1 };
    void o.id();
    return { on: o.run };
  });
  q = this.use(Uses, (self: Silent) => ({
    on: {
      get v() {
        return self.late;
      },
    },
  }));
  r = this.use(
    Uses,
    (self: Silent) =>
      ({
        on: () => self.late,
        get n() {
          return 1;
        },
      }) as { on: unknown },
  );
  s = this.use(Uses, (self: Silent) => {
    const o = {
      set x(_v: number) {
        void self.late;
      },
    };
    return { on: o };
  });
  // A `function` callback's `this` is not the owner: undefined, and moving `late` fixes nothing
  // (twenty-ninth review; `dynamic-shape-in-hook-props` refuses it).
  // biome-ignore lint/complexity/useArrowFunction: the shape under test
  g = this.use(Uses, function (this: Silent) {
    return { on: this.late };
  });

  // `@persist` alone defines nothing: `draft` is `undefined` wherever it is declared.
  h = this.use(Uses, (self: Silent) => ({ on: self.draft }));
  // An inner `all` is somebody else's: only the rest copy's own binding reads too early.
  i = this.use(Uses, ({ ...all }: Silent) => ({ on: () => [all].map((all) => all.late) }));

  declare props: Record<string, unknown>;
  typedOnly: number | undefined;
  @persist draft?: string;

  late = 1;

  label() {
    return "x";
  }
  @compute get doubled() {
    return this.early * 2;
  }
  render() {
    return <p />;
  }
}

bootstrap(
  <>
    <Reported />
    <Silent />
  </>,
  null,
);
