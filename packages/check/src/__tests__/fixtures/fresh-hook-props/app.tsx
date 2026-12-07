import { Component, Hook, StableProps, bootstrap, compute, createContext, state } from "@ramonda/core";

import { InstalledHook } from "./installed";

const [BaseProvider, Consumer] = createContext({ conf: { dense: false }, n: 0 });

/**
 * A SECOND pair, so the consumer this component reads from is not the one it also provides.
 *
 * With one pair it consumed at `upstream` and provided at `e`, in that order — which is a real
 * `context-consumed-above-its-provider` fault, and one this fixture is not about. It was invisible
 * until every fixture began importing the framework as `@ramonda/core`: `context-pair` identifies a
 * pair by the module it came from, so a relative import hid the pair and silenced the rule.
 */
const [UpstreamProvider, UpstreamConsumer] = createContext({ conf: { dense: false }, n: 0 });
void UpstreamProvider;

/** A provider with the key DECLARED on a subclass, which is how it had to be said before. */
@StableProps("conf")
class SettledProvider extends BaseProvider {}

/** The same declaration made where the context is CREATED, which is what the docs teach now. */
const [SettledAtCreation, AtCreationConsumer] = createContext(
  { conf: { dense: false }, n: 0 },
  { stableProps: ["conf"] },
);
void AtCreationConsumer;

/** A hook of our own, whose source is in front of the rule. */
class Plain extends Hook<{ conf: unknown; n: number }> {}

@StableProps("conf")
class Settled extends Hook<{ conf: unknown; n: number }> {}

class Reporting extends Component<{ id: string }> {
  @state tick = 0;
  plain = 1;
  upstream = this.use(UpstreamConsumer);

  @compute get n() {
    return this.tick + 1;
  }

  // REPORTED — the callback reads `@state`, so it runs again and rebuilds the literal.
  a = this.use(Plain, () => ({ conf: { dense: true }, n: this.tick }));

  // REPORTED — a `@compute` is a signal like any other.
  b = this.use(Plain, () => ({ conf: { dense: true }, n: this.n }));

  // REPORTED — every prop is a signal.
  c = this.use(Plain, () => ({ conf: { dense: true }, n: this.props.id.length }));

  // REPORTED — a field holding another hook: its props and state are signals too.
  d = this.use(Plain, () => ({ conf: { dense: true }, n: this.upstream.n }));

  // REPORTED — an array is the same fault, and a Provider is the case that matters most.
  e = this.use(BaseProvider, () => ({ conf: ["a", "b"], n: this.tick }));

  // Not reported: the callback reads nothing, so it is called once at mount and the literal
  // keeps one identity for the life of the component.
  f = this.use(Plain, () => ({ conf: { dense: true }, n: 0 }));

  // Not reported: a plain field is not a signal, so nothing can make the callback run again.
  g = this.use(Plain, () => ({ conf: { dense: true }, n: this.plain }));

  // Not reported: the hook DECLARED the key a value, which is the answer to this report.
  h = this.use(Settled, () => ({ conf: { dense: true }, n: this.tick }));

  // Not reported either: a Provider takes the declaration on a subclass.
  i = this.use(SettledProvider, () => ({ conf: { dense: true }, n: this.tick }));

  // Not reported: reached through a `.d.ts`, which carries no decorators — a declaration there
  // cannot be seen, so its absence cannot be proved.
  j = this.use(InstalledHook, () => ({ conf: { dense: true }, n: this.tick }));

  // Not reported: a hook with no callback at all.
  k = this.use(UpstreamConsumer);

  // Not reported: the context declared the key where it was created, and the rule reads that too.
  l = this.use(SettledAtCreation, () => ({ conf: { dense: true }, n: this.tick }));

  /*
   * The callback as the docs write it: the owner arrives as its parameter, `self`. A rule that
   * recognised only `this.` was silent on every one of these — found by measuring the runtime's
   * RMD022 against the checker, shape by shape.
   */

  // REPORTED — `@state` read through the parameter.
  m = this.use(Plain, (self: Reporting) => ({ conf: { dense: true }, n: self.tick }));

  // REPORTED — a prop read through the parameter.
  n2 = this.use(Plain, (self: Reporting) => ({ conf: { dense: true }, n: self.props.id.length }));

  // REPORTED — a function expression, and a block body.
  p = this.use(Plain, function (self: Reporting) {
    return { conf: { dense: true }, n: self.tick };
  });

  // REPORTED — the parameter destructured: `tick` is still `@state`.
  q = this.use(Plain, ({ tick }: Reporting) => ({ conf: { dense: true }, n: tick }));

  // Not reported: the array is MADE of what reruns the callback, so it differs whenever it is
  // rebuilt — a query key, written the way the docs write one.
  r = this.use(Plain, (self: Reporting) => ({ conf: ["todo", self.props.id], n: 0 }));

  // Not reported: the only read is inside a function handed over in the bag, which the callback
  // never runs — so nothing can run it again. Measured: the runtime reports nothing here.
  s2 = this.use(Plain, () => ({ conf: { dense: true }, n: 0, run: () => this.tick }));

  // Not reported: the same key, built in a local one line up — what it reads is what it is made of.
  // Found by review: the reads in the local's initialiser were counted as reads outside the value.
  t = this.use(Plain, (self: Reporting) => {
    const conf = ["todo", self.props.id];
    return { conf, n: 0 };
  });

  // Not reported: the same, one local further away — still what the key is made of.
  u = this.use(Plain, (self: Reporting) => {
    const id = self.props.id;
    const conf = ["todo", id];
    return { conf, n: 0 };
  });

  // Not reported: a destructured local is the value it is taken from.
  v = this.use(Plain, (self: Reporting) => {
    const { id } = self.props;
    const conf = ["todo", id];
    return { conf, n: 0 };
  });

  // REPORTED — read through the parameter's rest copy, which is a read of `tick` at the call.
  w = this.use(Plain, ({ ...all }: Reporting) => ({ conf: { dense: true }, n: all.tick }));

  // Not reported: a plain field through the parameter is still not a signal.
  o = this.use(Plain, (self: Reporting) => ({ conf: { dense: true }, n: self.plain }));

  render() {
    return <li>{this.tick}</li>;
  }
}

bootstrap(<Reporting id="x" />, null);

/** Two values taken from one place: only the one the key is made of is part of the key. */
class Destructures extends Component<{ id: string; page: number }> {
  @state tick = 0;

  // REPORTED — `page` is taken from the same `self.props` as `id`, and moving it runs the callback
  // again with `id` unchanged: the key is rebuilt with nothing in it changed.
  a = this.use(Plain, (self: Destructures) => {
    const { id, page } = self.props;
    return { conf: ["todo", id], n: page };
  });

  // REPORTED — the same through an array: `t` is `self.tick`, which the key is not made of.
  b = this.use(Plain, (self: Destructures) => {
    const [id, t] = [self.props.id, self.tick];
    return { conf: ["todo", id], n: t };
  });

  // Not reported: only `id` is taken, and the key is made of it.
  c = this.use(Plain, (self: Destructures) => {
    const { id } = self.props;
    return { conf: ["todo", id], n: 0 };
  });

  // Not reported: both are taken and both are in the key, renamed or not.
  d = this.use(Plain, (self: Destructures) => {
    const { id: theId, page } = self.props;
    return { conf: ["todo", theId, page], n: 0 };
  });

  render() {
    return <li>{this.tick}</li>;
  }
}

bootstrap(<Destructures id="x" page={1} />, null);

/** A reactive read one method or getter away: the callback runs again when it moves. */
class ReadsThroughAMethod extends Component {
  @state page = 0;
  plain = 0;

  currentPage() {
    return this.page;
  }

  get shownPage() {
    return this.page + 1;
  }

  plainValue() {
    return this.plain;
  }

  // REPORTED — `currentPage()` reads `@state page`.
  a = this.use(Plain, () => ({ conf: { dense: true }, n: this.currentPage() }));

  // REPORTED — the same through a plain getter.
  b = this.use(Plain, (self: ReadsThroughAMethod) => ({ conf: { dense: true }, n: self.shownPage }));

  // Not reported: the method reads a plain field, which is no signal.
  c = this.use(Plain, () => ({ conf: { dense: true }, n: this.plainValue() }));

  render() {
    return <li>{this.page}</li>;
  }
}

bootstrap(<ReadsThroughAMethod />, null);

/** A rest copy of the owner, read only inside a function handed over. */
class RestCopy extends Component {
  @state tick = 0;
  @state other = 0;

  // REPORTED — `{ ...all }` copies every member at the call, `@state` included: measured, the
  // callback ran again when `other` moved, though nothing reads it.
  a = this.use(Plain, ({ ...all }: RestCopy) => ({ conf: { dense: true }, n: 0, run: () => all.tick }));

  render() {
    return <li>{this.tick}</li>;
  }
}

/** The same copy, of a component with no signal to copy. */
class RestCopyOfNothing extends Component {
  plain = 0;

  // Not reported: a copy of plain fields reads no signal.
  a = this.use(Plain, ({ ...all }: RestCopyOfNothing) => ({ conf: { dense: true }, n: 0, run: () => all.plain }));

  render() {
    return <li>{this.plain}</li>;
  }
}

bootstrap(<RestCopy />, null);
bootstrap(<RestCopyOfNothing />, null);

/** An inner parameter that shares the owner's name is not the owner. */
class ShadowsTheOwner extends Component {
  @state tick = 0;

  // Not reported: the inner `self` is a row, and its `tick` is the row's — no signal is read.
  a = this.use(Plain, (self: ShadowsTheOwner) => ({
    conf: { dense: true },
    n: [{ tick: 1 }].map((self) => self.tick)[0],
  }));

  // Not reported: the same through a destructured inner parameter called `tick`.
  b = this.use(Plain, () => ({
    conf: { dense: true },
    n: [{ tick: 1 }].map(({ tick }) => tick)[0],
  }));

  // REPORTED — the owner destructured: `tick` is read at the call whether or not `_unused` is.
  // Measured in core: the callback ran again when `tick` moved.
  c = this.use(Plain, ({ tick: _unused }: ShadowsTheOwner) => ({ conf: { dense: true }, n: 0 }));

  render() {
    return <li>{this.tick}</li>;
  }
}

bootstrap(<ShadowsTheOwner />, null);

/** Review of the method follow and the destructure split: two shapes that must stay silent. */
class ReviewEdges extends Component {
  @state page = 0;
  @state other = 0;

  currentPage() {
    return this.page;
  }

  // Not reported: the method is handed over, not called — the callback reads nothing.
  a = this.use(Plain, () => ({ conf: { dense: true }, n: 0, run: this.currentPage }));

  // Not reported: the rest binding is made of BOTH elements after the first.
  b = this.use(Plain, (self: ReviewEdges) => {
    const [_first, ...rest] = [0, self.page, self.other];
    return { conf: ["todo", ...rest], n: 0 };
  });

  // Not reported: the destructured `page` is what the key is made of.
  c = this.use(Plain, ({ page }: ReviewEdges) => ({ conf: ["todo", page], n: 0 }));

  // Not reported: the same through a local.
  d = this.use(Plain, ({ page: p }: ReviewEdges) => {
    const conf = ["todo", p];
    return { conf, n: 0 };
  });

  render() {
    return <li>{this.page}</li>;
  }
}

bootstrap(<ReviewEdges />, null);

/** The method a call finds is the one with a body: a setter or an overload written first is not it. */
class FindsTheBody extends Component {
  @state page = 0;

  set shown(_value: number) {}
  get shown() {
    return this.page;
  }

  pageOf(): number;
  pageOf(offset: number): number;
  pageOf(offset = 0) {
    return this.page + offset;
  }

  // REPORTED — the getter reads `page`, though the setter is written first.
  a = this.use(Plain, () => ({ conf: { dense: true }, n: this.shown }));

  // REPORTED — the implementation reads `page`, though two overloads are written first.
  b = this.use(Plain, () => ({ conf: { dense: true }, n: this.pageOf() }));

  render() {
    return <li>{this.page}</li>;
  }
}

bootstrap(<FindsTheBody />, null);

/** A static member of the same name is the class's, not the instance's: `this.label` never reaches it. */
class StaticBeside extends Component {
  @state page = 0;
  static page = 0;

  static get label() {
    return String(this.page);
  }
  label = "plain";

  // Not reported: `this.label` is the plain instance field; the static getter is never run.
  a = this.use(Plain, () => ({ conf: { dense: true }, n: this.label.length }));

  render() {
    return <li>{this.page}</li>;
  }
}

bootstrap(<StaticBeside />, null);

function holds(_value: unknown): number {
  return 0;
}

/** Shapes a review raised on this branch — each one planted, and the core ones measured. */
class CodeReviewEdges extends Component<{ id: string; page: number }> {
  @state tick = 0;
  filters = { page: 1 };

  #currentTick() {
    return this.tick;
  }
  arrowTick = () => this.tick;
  tickPlus(by: number) {
    return this.tick + by;
  }
  set shown(_value: number) {}
  get shown() {
    return this.tick;
  }

  // 1 — Not reported: the copy's only `@state` is what the key is made of.
  r1 = this.use(Plain, ({ ...all }: CodeReviewEdges) => ({ conf: ["todo", all.tick], n: 0 }));

  // 2 — Not reported: the destructure runs inside a handed-over function, not at the call. Every
  //     binding in it is inside the value, so none is "beside" it.
  r2 = this.use(Plain, (self: CodeReviewEdges) => ({
    conf: {
      save: () => {
        const { id, page: _p } = self.props;
        console.log(id);
      },
    },
    n: 0,
  }));

  // 3 — REPORTED: a private method reads `tick`.
  r3 = this.use(Plain, () => ({ conf: { dense: true }, n: this.#currentTick() }));

  // 4 — REPORTED: an arrow field reads `tick`.
  r4 = this.use(Plain, () => ({ conf: { dense: true }, n: this.arrowTick() }));

  // 5 — Not reported: a rest copy of the props subscribes to nothing — measured in core, `{ id, ...rest }`
  //     never ran again when `page` moved — and `rest.page` reads the copy, not a prop.
  r5 = this.use(Plain, (self: CodeReviewEdges) => {
    const { id, ...rest } = self.props;
    return { conf: ["todo", id], n: rest.page };
  });

  // 6 — REPORTED: `page` beside `id` comes from the props; the `page` in the key is a plain field's.
  r6 = this.use(Plain, (self: CodeReviewEdges) => {
    const { page } = self.filters;
    const { id, page: _p } = self.props;
    return { conf: ["todo", id, page], n: 0 };
  });

  // 7 — REPORTED, and named as written: `this.tickPlus(2)`.
  r7 = this.use(Plain, () => ({ conf: { dense: true }, n: this.tickPlus(2) }));

  // 8 — Not reported: an assignment runs the setter; the getter is never read.
  r8 = this.use(Plain, () => {
    this.shown = 0;
    return { conf: { dense: true }, n: 0 };
  });

  // 9 — REPORTED: a nested destructure of the parameter's props reads `page` at the call (measured).
  r9 = this.use(Plain, ({ props: { id, page: _p } }: CodeReviewEdges) => ({ conf: ["todo", id], n: 0 }));

  // 10 — Not reported: `props` itself is not a signal — measured, `({ props: _p })` never ran again.
  r10 = this.use(Plain, (self: CodeReviewEdges) => {
    const { tick: _t, props: _p } = self;
    return { conf: ["todo", _t], n: 0 };
  });

  // 10 — REPORTED: `props` handed to a function is read by it, as far as anything here can see — the
  //      function may read any prop (third review: `readsPage(self.props)` was missed).
  r11 = this.use(Plain, ({ props }: CodeReviewEdges) => ({ conf: { dense: true }, n: holds(props) }));

  // REPORTED — a destructure off the parameter's `props` reads the prop it names.
  r12 = this.use(Plain, ({ props }: CodeReviewEdges) => {
    const { page } = props;
    return { conf: { dense: true }, n: page };
  });

  // REPORTED — and so does a bracketed read.
  r13 = this.use(Plain, ({ props }: CodeReviewEdges) => ({ conf: { dense: true }, n: props["page"] }));

  render() {
    return <li>{this.tick}</li>;
  }
}

bootstrap(<CodeReviewEdges id="x" page={1} />, null);

/** The second review's shapes — each one planted. */
class SecondReview extends Component<{ id: string; page: number; filter: { kind: string } }> {
  @state tick = 0;
  arrowTick = () => this.tick;
  cur() {
    return this.tick;
  }
  get fnGetter() {
    const t = this.tick;
    return () => t;
  }
  set shown(_value: number) {}
  get shown() {
    return this.tick;
  }

  // s1 — REPORTED: `page` is taken beside `t`, through a nested pattern off the owner.
  s1 = this.use(Plain, (self: SecondReview) => {
    const {
      tick: t,
      props: { page: _p },
    } = self;
    return { conf: ["todo", t], n: 0 };
  });

  // s2 — Not reported: the only prop read is what the key is made of, through a nested pattern.
  s2 = this.use(
    Plain,
    ({
      props: {
        filter: { kind },
      },
    }: SecondReview) => ({ conf: ["todo", kind], n: 0 }),
  );

  // s3 — REPORTED: `page` is taken beside `id` off the parameter's own `props`.
  s3 = this.use(Plain, ({ props }: SecondReview) => {
    const { id, page } = props;
    return { conf: ["todo", id], n: page };
  });

  // s4 — REPORTED: an arrow field taken off the parameter and called reads `tick`.
  s4 = this.use(Plain, ({ arrowTick }: SecondReview) => ({ conf: { dense: true }, n: arrowTick() }));

  // s5 — REPORTED: a getter runs on the read, whether or not what it hands back is then called.
  s5 = this.use(Plain, () => ({ conf: { dense: true }, n: this.fnGetter() }));

  // s6 — REPORTED: `self.props` handed to a function, as `({ props })` handed to one is.
  s6 = this.use(Plain, (self: SecondReview) => ({ conf: { dense: true }, n: holds(self.props) }));

  // s7 — REPORTED: a local destructure of the owner reads what it names.
  s7 = this.use(Plain, (self: SecondReview) => {
    const { tick } = self;
    return { conf: { dense: true }, n: tick };
  });

  // s8 — Not reported: a destructuring assignment runs the setter only.
  s8 = this.use(Plain, () => {
    [this.shown] = [1];
    return { conf: { dense: true }, n: 0 };
  });

  // s8b — Not reported: the same through an object pattern.
  s8b = this.use(Plain, () => {
    ({ a: this.shown } = { a: 1 });
    return { conf: { dense: true }, n: 0 };
  });

  // s9 — REPORTED: a method reached by a bracketed key.
  s9 = this.use(Plain, () => ({ conf: { dense: true }, n: this["cur"]() }));

  // s10 — REPORTED: a read off `props` through a cast.
  s10 = this.use(Plain, ({ props }: SecondReview) => ({ conf: { dense: true }, n: (props as { page: number }).page }));

  render() {
    return <li>{this.tick}</li>;
  }
}

bootstrap(<SecondReview id="x" page={1} filter={{ kind: "a" }} />, null);

function readsPage(props: { page: number }): number {
  return props.page;
}

class Inner extends Hook<{ n: number }> {}

function readsTick(owner: { tick: number }): number {
  return owner.tick;
}

/** The third review's shapes and their siblings — each one planted. */
class ThirdReview extends Component<{ id: string; page: number }> {
  @state tick = 0;
  q = this.use(Inner, () => ({ n: 1 }));
  arrowTick = () => this.tick;
  cur() {
    return this.tick;
  }
  get shownPage() {
    return this.tick + 1;
  }

  // ── 1: props or the owner reached by an alias, or handed to a function ──
  // REPORTED — the function reads what it is handed; nothing here can see it does not.
  t1 = this.use(Plain, (self: ThirdReview) => ({ conf: { dense: true }, n: readsPage(self.props) }));
  // REPORTED — an alias of the props.
  t2 = this.use(Plain, (self: ThirdReview) => {
    const p = self.props;
    return { conf: { dense: true }, n: p.page };
  });
  // REPORTED — an alias of the owner.
  t3 = this.use(Plain, (self: ThirdReview) => {
    const s = self;
    return { conf: { dense: true }, n: s.tick };
  });
  // REPORTED — a destructured `props` handed to a function.
  t4 = this.use(Plain, ({ props }: ThirdReview) => ({ conf: { dense: true }, n: readsPage(props) }));
  // REPORTED — every key of the props, read.
  t5 = this.use(Plain, (self: ThirdReview) => ({ conf: { dense: true }, n: Object.keys(self.props).length }));

  // ── 2: a getter runs when a destructure takes it ──
  // REPORTED — through the parameter.
  t6 = this.use(Plain, ({ shownPage }: ThirdReview) => ({ conf: { dense: true }, n: shownPage }));
  // REPORTED — through a local.
  t7 = this.use(Plain, (self: ThirdReview) => {
    const { shownPage } = self;
    return { conf: { dense: true }, n: shownPage };
  });
  // REPORTED — taken and never used: it ran anyway.
  t8 = this.use(Plain, ({ shownPage: _g }: ThirdReview) => ({ conf: { dense: true }, n: 0 }));
  // Not reported: the value is made of it.
  t9 = this.use(Plain, ({ shownPage }: ThirdReview) => ({ conf: ["todo", shownPage], n: 0 }));

  // ── 3: what a local destructure of the owner holds ──
  // REPORTED — `props` taken off the owner, then read.
  t10 = this.use(Plain, (self: ThirdReview) => {
    const { props } = self;
    return { conf: { dense: true }, n: props.page };
  });
  // REPORTED — a hook field taken off the owner, then read.
  t11 = this.use(Plain, (self: ThirdReview) => {
    const { q } = self;
    return { conf: { dense: true }, n: q.props.n };
  });

  // ── 4: every way of calling ──
  // REPORTED — an arrow field through the rest copy, which keeps own fields.
  t13 = this.use(Plain, ({ tick, ...all }: ThirdReview) => ({ conf: ["todo", tick], n: all.arrowTick() }));
  // REPORTED — `.call`, `.apply`, `.bind(…)()`, and a parenthesised callee.
  t14 = this.use(Plain, () => ({ conf: { dense: true }, n: this.cur.call(this) }));
  t15 = this.use(Plain, () => ({ conf: { dense: true }, n: this.cur.apply(this, []) }));
  t16 = this.use(Plain, () => ({ conf: { dense: true }, n: this.cur.bind(this)() }));
  t17 = this.use(Plain, () => ({ conf: { dense: true }, n: this.cur() }));

  // ── 5: a method taken off its owner has no `this` — it throws, so it is not followed ──
  // Not reported (another fault; see the TODO): through the parameter, a local and the rest copy.
  t18 = this.use(Plain, ({ cur }: ThirdReview) => ({ conf: { dense: true }, n: cur() }));
  t19 = this.use(Plain, (self: ThirdReview) => {
    const { cur } = self;
    return { conf: { dense: true }, n: cur() };
  });
  t20 = this.use(Plain, ({ tick, ...all }: ThirdReview) => ({ conf: ["todo", tick], n: all.cur() }));

  // ── 6: a key written as a string ──
  // REPORTED — a bracketed `@state`, a bracketed `props`, a bracketed prop, a quoted destructure key.
  t21 = this.use(Plain, () => ({ conf: { dense: true }, n: this["tick"] }));
  t22 = this.use(Plain, (self: ThirdReview) => ({ conf: { dense: true }, n: self["props"].page }));
  t24 = this.use(Plain, (self: ThirdReview) => ({ conf: { dense: true }, n: self.props["page"] }));
  t23 = this.use(Plain, ({ ["tick"]: _q }: ThirdReview) => ({ conf: { dense: true }, n: 0 }));

  // ── 7: a default belongs to its binding ──
  // Not reported: in a local, in the parameter, in an array, and through a local in the default.
  t25 = this.use(Plain, (self: ThirdReview) => {
    const { page = self.tick } = self.props;
    return { conf: ["todo", page], n: 0 };
  });
  t26 = this.use(Plain, ({ props: { id = String(this.tick) } }: ThirdReview) => ({ conf: ["todo", id], n: 0 }));
  t27 = this.use(Plain, (self: ThirdReview) => {
    const [first = self.tick] = [self.props.page];
    return { conf: ["todo", first], n: 0 };
  });
  t28 = this.use(Plain, (self: ThirdReview) => {
    const fallback = self.tick;
    const { page = fallback } = self.props;
    return { conf: ["todo", page], n: 0 };
  });

  // ── 1, for the owner: handed to a function, or spread ──
  // REPORTED — the function reads what it is handed: the parameter, `this`, and a spread copy.
  t29 = this.use(Plain, (self: ThirdReview) => ({ conf: { dense: true }, n: readsTick(self) }));
  t30 = this.use(Plain, () => ({ conf: { dense: true }, n: readsTick(this) }));
  t31 = this.use(Plain, (self: ThirdReview) => ({ conf: { dense: true }, n: Object.keys({ ...self }).length }));
  // Not reported: compared, neither read nor handed on — the owner and its props alike.
  t32 = this.use(Plain, (self: ThirdReview) => ({ conf: { dense: true }, n: self === undefined ? 1 : 0 }));
  t33 = this.use(Plain, (self: ThirdReview) => ({ conf: { dense: true }, n: self.props === undefined ? 1 : 0 }));

  render() {
    return <li>{this.tick}</li>;
  }
}

bootstrap(<ThirdReview id="x" page={1} />, null);
