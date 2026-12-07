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
  b = this.use(Plain, (self: ShadowsTheOwner) => ({
    conf: { dense: self.plain === 0 },
    n: [{ tick: 1 }].map(({ tick }) => tick)[0],
  }));
  plain = 0;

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
