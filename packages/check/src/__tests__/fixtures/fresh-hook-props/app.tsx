import { Component, Hook, StableProps, bootstrap, compute, createContext, persist, state } from "@ramonda/core";

import { InstalledBase } from "./base";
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

  // Not reported: a plain field handed to the hook as it is, a value in the props — reading it runs no
  // code and reads no signal.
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

  // REPORTED — the parameter's rest copy reads every field at the call.
  w = this.use(Plain, ({ ...all }: Reporting) => ({ conf: { dense: true }, n: all.tick }));

  // Not reported: the same through the parameter.
  o = this.use(Plain, (self: Reporting) => ({ conf: { dense: true }, n: self.plain }));

  render() {
    return <li>{this.tick}</li>;
  }
}

bootstrap(<Reporting id="x" />, null);

function labelOf(owner: { plain: number }): string {
  return `#${owner.plain}`;
}

/**
 * Any use of the owner counts, wherever it reaches. Thirteen review rounds tried to say which uses
 * read a signal, and each found a new way a function taken off the owner runs out of sight — so every
 * shape below is reported by the use itself, and none of them needs the walk to follow anything.
 */
/** An untyped value whose `arguments` is a plain key, and resolves to nothing. */
// biome-ignore lint/suspicious/noExplicitAny: the shape under test
const LOOSE: any = { arguments: 1 };

/** A lookup a value is taken from by a computed key. */
const BY_ID: Record<string, number> = { a: 1 };

/** Bags built once, at module load. */
const MODULE_BAG = { conf: { dense: true }, n: 0 };
const OTHER_BAG = { conf: { dense: false }, n: 1 };

/** A shared `function` reading the owner through `arguments`, and an overloaded one. */
function sharedArgs(_self: AnyUse) {
  // biome-ignore lint/complexity/noArguments: the shape under test
  return { conf: { dense: true }, n: (arguments[0] as AnyUse).tick };
}
function overloaded(self: AnyUse): { conf: { dense: boolean }; n: number };
function overloaded(self: AnyUse | undefined): { conf: { dense: boolean }; n: number };
function overloaded(self: AnyUse | undefined) {
  return { conf: { dense: true }, n: self?.tick ?? 0 };
}

/** A declared function handed by name, with a function in its props that runs later. */
function declaredProps(self: AnyUse) {
  return { conf: { dense: true }, n: 0, run: () => self.tick };
}

/** A props callback written once and shared, handed to `use` by name. */
const sharedProps = (self: AnyUse) => ({ conf: { dense: true }, n: self.tick });

class AnyUse extends Component<{ id: string; page: number }> {
  @state tick = 0;
  plain = 1;
  tools = { run: () => this.tick };
  arrowTick = () => this.tick;

  load(): number {
    return this.plain;
  }

  get maker(): <T>(value: T) => T {
    return (value) => value;
  }

  // REPORTED — a method called, whatever it reads; the owner handed to a function; a function taken off
  // it by a nested destructure, a `let`, or handed to the library; a function written in the callback
  // and run there; a getter in the props; a name the parameter takes beside the value; a name a local
  // destructure takes beside it; `typeof`.
  u1 = this.use(Plain, (self: AnyUse) => ({ conf: { dense: true }, n: self.load() }));
  u2 = this.use(Plain, (self: AnyUse) => ({ conf: { dense: true }, n: labelOf(self).length }));
  u3 = this.use(Plain, (self: AnyUse) => {
    const {
      tools: { run },
    } = self;
    return { conf: { dense: true }, n: run() };
  });
  u4 = this.use(Plain, (self: AnyUse) => {
    let t = self.tools;
    t = self.tools;
    return { conf: { dense: true }, n: t.run() };
  });
  u5 = this.use(Plain, (self: AnyUse) => ({ conf: { dense: true }, n: [1].map(self.arrowTick)[0] }));
  u6 = this.use(Plain, (self: AnyUse) => {
    const f = () => self.plain;
    return { conf: { dense: true }, n: f() };
  });
  u7 = this.use(Plain, (self: AnyUse) => ({
    conf: { dense: true },
    get n() {
      return self.plain;
    },
  }));
  u8 = this.use(Plain, ({ tick, props: { id } }: AnyUse) => ({ conf: ["todo", id], n: 0 }));
  u9 = this.use(Plain, (self: AnyUse) => {
    const { id, page } = self.props;
    return { conf: ["todo", id], n: 0 };
  });
  u10 = this.use(Plain, (self: AnyUse) => ({ conf: { dense: true }, n: typeof self === "object" ? 1 : 0 }));
  // REPORTED — a plain field used other than as a value in the props: any use counts, signal or not.
  // The cost of the worst case; the declaration answers it as it answers a real read.
  u11 = this.use(Plain, (self: AnyUse) => ({ conf: { dense: true }, n: self.plain + 1 }));

  // REPORTED — the fifteenth review: the props spread into the props, or into markup there; `this` in a
  // method's computed key, evaluated as the object is built; a local alias of the owner, or of its props,
  // the value is made of, used beside it.
  u12 = this.use(Plain, (self: AnyUse) => ({ ...self.props, conf: { dense: true }, n: 0 }));
  u13 = this.use(Plain, (self: AnyUse) => ({ conf: { dense: true }, n: 0, view: <p {...self.props} /> }));
  u14 = this.use(Plain, () => ({
    conf: { dense: true },
    n: Object.keys({
      [this.tick]() {
        return 1;
      },
    }).length,
  }));
  u15 = this.use(Plain, (self: AnyUse) => {
    const s = self;
    return { conf: ["todo", s.props.id], n: s.plain + 1 };
  });
  u16 = this.use(Plain, (self: AnyUse) => {
    const p = self.props;
    const { id, page } = p;
    return { conf: ["todo", id], n: page };
  });
  // REPORTED — the sixteenth review: an alias taken through a written-out array; a nested destructure
  // of a written-out object, `self.tick` beside the part taken; an instantiation expression, which runs
  // the getter; a getter in the props reaching a function beside it through `this`.
  u17 = this.use(Plain, (self: AnyUse) => {
    const [s] = [self];
    return { conf: ["todo", s.props.id], n: s.tick };
  });
  u18 = this.use(Plain, (self: AnyUse) => {
    const {
      a: { id },
    }: { a: { id: string }; t: number } = { a: { id: self.props.id }, t: self.tick };
    return { conf: ["todo", id], n: 0 };
  });
  u19 = this.use(Plain, (self: AnyUse) => ({ conf: { dense: true }, n: 0, f: self.maker<number> }));
  u20 = this.use(Plain, (self: AnyUse) => ({
    conf: { dense: true },
    run: () => self.tick,
    get n() {
      return this.run();
    },
  }));
  // REPORTED — the seventeenth review: a name taken beside the value through a literal written there; a
  // read beside a spread in a literal written there; `this` in a class's member name or `extends`, which
  // run where the class is built.
  u21 = this.use(Plain, (self: AnyUse) => {
    const {
      a: { id, page },
    } = { a: self.props };
    return { conf: ["todo", id], n: 0 };
  });
  u22 = this.use(Plain, (self: AnyUse) => {
    const { id }: { id: string; t: number } = { ...self.props, t: self.tick };
    return { conf: ["todo", id], n: 0 };
  });
  u23 = this.use(Plain, () => {
    class Keyed {
      // @ts-expect-error — the compiler refuses `this` here; a `.js` file is not checked and runs it.
      [this.tick]() {
        return 1;
      }
    }
    return { conf: { dense: true }, n: 0, Keyed };
  });
  u24 = this.use(Plain, () => {
    const Based = class extends (this.tick ? Object : Object) {};
    return { conf: { dense: true }, n: 0, Based };
  });
  // REPORTED — the eighteenth review: an alias through a conditional; a member read off an alias of the
  // props, never taken for the owner's method of that name; a decorator on a method of a class built in
  // the callback; a name nested under a parameter's default.
  u25 = this.use(Plain, (self: AnyUse) => {
    const s = self.tick > 100 ? self : self;
    return { conf: ["todo", s.props.id], n: s.tick };
  });
  u26 = this.use(Plain, (self: AnyUse) => {
    const p = self.props as AnyUse["props"] & { load: () => number };
    return { conf: ["todo", p.id], run: p.load };
  });
  u27 = this.use(Plain, () => {
    class Marked {
      @tagged(this.tick)
      m() {
        return 1;
      }
    }
    return { conf: { dense: true }, n: 0, Marked };
  });
  u28 = this.use(Plain, ({ props: { id, page } = { id: "", page: 0 } }: AnyUse) => ({ conf: ["todo", id], n: 0 }));
  // REPORTED — the twenty-second review: `super`; `arguments` of a `function` callback. Each is refused
  // by `dynamic-shape-in-hook-props` too. (Its computed key under a default is `v25` now: the key is
  // what the value is made of.)
  u32 = this.use(Plain, () => ({ conf: { dense: true }, n: super.render() }));
  u33 = this.use(Plain, function (_self: AnyUse) {
    // biome-ignore lint/complexity/noArguments: the shape under test
    return { conf: { dense: true }, n: (arguments[0] as AnyUse).tick };
  });
  // REPORTED — the twenty-fifth review: a callback handed by name is read as one written here.
  u35 = this.use(Plain, sharedProps);
  // REPORTED — the twenty-seventh review: `arguments` in a shared `function`; an overloaded function;
  // a bag held by a `const`; and both arms of a branch.
  u36 = this.use(Plain, sharedArgs);
  u37 = this.use(Plain, overloaded);
  u38 = this.use(Plain, (self) => {
    const bag = { conf: { dense: true }, n: self.tick };
    return bag;
  });
  u39 = this.use(Plain, (self) => (self.tick > 0 ? { conf: { dense: true }, n: 1 } : { conf: [1], n: 2 }));
  // REPORTED — the twenty-eighth review: a method handed as `this.build` reads the owner through
  // `this`, which core binds.
  u40 = this.use(Plain, this.withThis);
  // REPORTED — round 4: a bag returned through a `let` is the bag.
  u43 = this.use(Plain, (self) => {
    // biome-ignore lint/style/useConst: the shape under test
    let p = { conf: { dense: true }, n: self.tick };
    return p;
  });
  withThis() {
    return { conf: { dense: true }, n: this.tick };
  }
  // REPORTED — the cost, accepted: a method of a class written in the callback counts, though nothing
  // may call it there. Skipping it would miss `new K().m()`.
  u31 = this.use(Plain, (self: AnyUse) => {
    const K = class {
      m() {
        return self.tick;
      }
    };
    return { conf: { dense: true }, n: 0, K };
  });
  // REPORTED — the cost, accepted: a value read off the owner, used again beside the value. It reads
  // nothing more, but any local the owner reaches counts, as any use of the owner does.
  u29 = this.use(Plain, (self: AnyUse) => {
    const id = self.props.id;
    return { conf: ["todo", id], n: id.length };
  });

  // Not reported: the owner used only inside a function in the props, at any depth, or one held in a
  // `const` object put in the props; a function the callback never runs; a default the value is made
  // of; the value made of the whole destructure.
  v1 = this.use(Plain, (self: AnyUse) => ({
    conf: { dense: true },
    n: 0,
    run: [() => labelOf(self)],
    view: <button onclick={() => self.load()}>x</button>,
  }));
  v2 = this.use(Plain, (self: AnyUse) => {
    const opts = { run: () => self.tick };
    return { conf: { dense: true }, n: 0, opts };
  });
  v3 = this.use(Plain, (self: AnyUse) => {
    const later = () => self.tick;
    void later;
    return { conf: { dense: true }, n: 0 };
  });
  v4 = this.use(Plain, ({ plain, props: { id = String(plain) } }: AnyUse) => ({ conf: ["todo", id], n: 0 }));
  v5 = this.use(Plain, (self: AnyUse) => {
    const { id, page } = self.props;
    return { conf: ["todo", id, page], n: 0 };
  });
  // Not reported: a method and a plain field handed over as they are, values in the props.
  v6 = this.use(Plain, (self: AnyUse) => ({ conf: { dense: true }, n: self.plain, run: self.load }));
  // Not reported — the nineteenth review: a local destructure of the owner itself, read as the
  // parameter's is; the owner itself handed over; a method by a quoted key.
  v9 = this.use(Plain, (self: AnyUse) => {
    const { props, load } = self;
    return { conf: ["todo", props.id], n: 1, run: load };
  });
  v10 = this.use(Plain, (self: AnyUse) => ({ conf: { dense: true }, n: 0, owner: self }));
  v11 = this.use(Plain, (self: AnyUse) => ({ conf: { dense: true }, n: 0, run: self["load"] }));
  // Not reported — the twentieth review: a handler in markup held by a local; a method by a `const` key;
  // a recursive helper only handed over, which calls itself only once something else calls it.
  v12 = this.use(Plain, (self: AnyUse) => {
    const el = <button onclick={() => self.load()}>x</button>;
    return { conf: { dense: true }, n: 0, el };
  });
  v13 = this.use(Plain, (self: AnyUse) => {
    const k = "load" as const;
    return { conf: { dense: true }, n: 0, run: self[k] };
  });
  v14 = this.use(Plain, (self: AnyUse) => {
    const walk = (n: number): number => (n > 0 ? walk(n - 1) + self.tick : 0);
    return { conf: { dense: true }, n: 0, walk };
  });
  // Not reported — the twenty-first review: a name taken off a getter in a literal written there, the
  // value made of it.
  v15 = this.use(Plain, (self: AnyUse) => {
    const { id } = {
      get id() {
        return self.props.id;
      },
    };
    return { conf: ["todo", id], n: 0 };
  });
  // Not reported — the twenty-second review: a key held by a `const`, in a literal written there; a
  // function named only in a type, which does not run it.
  v16 = this.use(Plain, (self: AnyUse) => {
    const k = "id";
    const { id } = { [k]: self.props.id };
    return { conf: ["todo", id], n: 0 };
  });
  v17 = this.use(Plain, (self: AnyUse) => {
    function f() {
      return self.tick;
    }
    const t: ReturnType<typeof f> = 0;
    return { conf: { dense: true }, n: t, run: f };
  });
  // Not reported — the twenty-sixth review: a declared function handed by name, read as one written here.
  v18 = this.use(Plain, declaredProps);
  // Not reported — the twenty-eighth review: a module's `const` is built once, not by the callback.
  v19 = this.use(Plain, (self) => (self.tick > 0 ? MODULE_BAG : OTHER_BAG));
  // Not reported — TODO item 6a: a value built by a function declared in the callback is made of what
  // that function reads; 6b: the computed key a value is taken by is part of it.
  v21 = this.use(Plain, (self) => {
    function mk() {
      return { dense: self.tick > 0 };
    }
    return { conf: mk(), n: 0 };
  });
  v22 = this.use(Plain, (self) => {
    const { [self.props.id]: picked } = BY_ID;
    return { conf: [picked], n: 0 };
  });
  // Not reported — round 1 of fix/hook-props-followups: a condition that chooses the value is part of
  // it, as `{ dense: c }` is (TODO item 6c was wrong: the content moves when the condition does); and a
  // computed key the value is taken by, under a default too.
  v23 = this.use(Plain, (self) => ({ conf: self.tick > 0 ? { dense: true } : { dense: false }, n: 0 }));
  v24 = this.use(Plain, (self) => ({ conf: self.tick > 0 && { dense: true }, n: 0 }));
  // Not reported — round 5: an `if` choosing a helper's return is part of the value; and a `let`
  // helper given another function before the call is all its functions.
  v26 = this.use(Plain, (self) => {
    const mk = () => {
      if (self.tick > 0) return { dense: true };
      return { dense: false };
    };
    return { conf: mk(), n: 0 };
  });
  v27 = this.use(Plain, (self) => {
    let mk = () => ({ dense: true });
    mk = () => ({ dense: self.tick > 0 });
    return { conf: mk(), n: 0 };
  });
  // Not reported — a called helper is made of its whole body, a side read included, `function` or
  // `const` alike; and what shapes a returned local — a `let` set under an `if`, an `Object.assign`
  // (round 6 of fix/hook-props-followups: taking only the return was undone).
  v28 = this.use(Plain, (self) => {
    function mk() {
      void self.tick;
      return { dense: true };
    }
    return { conf: mk(), n: 0 };
  });
  v29 = this.use(Plain, (self) => {
    const mk = () => {
      void self.tick;
      return { dense: true };
    };
    return { conf: mk(), n: 0 };
  });
  v30 = this.use(Plain, (self) => {
    const mk = () => {
      let dense = false;
      if (self.tick > 0) dense = true;
      return { dense };
    };
    return { conf: mk(), n: 0 };
  });
  v31 = this.use(Plain, (self) => {
    const mk = () => {
      const o = {};
      Object.assign(o, { dense: self.tick > 0 });
      return o;
    };
    return { conf: mk(), n: 0 };
  });
  // Not reported — round 7: a getter nested below the top of the props, and one in a local nobody
  // reads: core never runs either, so the callback never reads `tick`.
  v32 = this.use(Plain, (self) => ({
    conf: { dense: true },
    n: 0,
    deep: {
      get x() {
        return self.tick;
      },
    },
  }));
  v33 = this.use(Plain, (self) => {
    const o = {
      get x() {
        return self.tick;
      },
    };
    void o;
    return { conf: { dense: true }, n: 0 };
  });
  v25 = this.use(Plain, (self: AnyUse) => {
    const { [self.tick > 0 ? "id" : "id"]: id = "" } = self.props;
    return { conf: ["todo", id], n: 0 };
  });
  // Not reported — the thirty-first review: `arguments` read off another value is not the callback's.
  // biome-ignore lint/complexity/useArrowFunction: the shape under test
  v20 = this.use(Plain, function (_self: AnyUse) {
    return { conf: { dense: true }, n: LOOSE.arguments };
  });
  // Not reported: the same, destructured in the parameter; the owner named in a type, which never runs.
  v7 = this.use(Plain, ({ load, plain }: AnyUse) => ({ conf: { dense: true }, n: plain, run: load }));
  v8 = this.use(Plain, (self: AnyUse) => {
    const t: ReturnType<typeof self.load> = 0;
    return { conf: { dense: true }, n: t };
  });

  render() {
    return <li>{this.tick}</li>;
  }
}

bootstrap(<AnyUse id="x" page={1} />, null);

/** A base from an installed package: its `.d.ts` keeps no decorator, so `count` may be a `@state`. */
class FromInstalled extends InstalledBase {
  // REPORTED — an inherited member a declaration file declares is never taken for a plain field.
  x = this.use(Plain, (self: FromInstalled) => ({ conf: { dense: true }, n: self.count }));

  render() {
    return <li>{this.count}</li>;
  }
}

bootstrap(<FromInstalled />, null);

/** A method decorator taking an argument, evaluated as the class is built. */
function tagged(_: unknown) {
  return (_value: unknown, _context: ClassMethodDecoratorContext) => {};
}

/** A decorator of the app's own, which may put a signal behind an `accessor`'s getter. */
function reactive<T, V>(target: ClassAccessorDecoratorTarget<T, V>, _: ClassAccessorDecoratorContext<T, V>) {
  return target;
}

class Base extends Component {
  @state tick = 0;
}

class Redeclared extends Base {
  // REPORTED — the sixteenth review: a `declare` emits nothing, so `tick` is the base's `@state`; an
  // `accessor` with a decorator of the app's own may read a signal in its getter.
  declare tick: number;
  @reactive accessor theme = "dark";
  x = this.use(Plain, (self: Redeclared) => ({ conf: { dense: true }, n: self.tick }));
  y = this.use(Plain, (self: Redeclared) => ({ conf: { dense: true }, theme: self.theme }));
}
void Redeclared;

/**
 * TODO item 7: a plain field handed over as it is, `mode: self.mode`, on a class one of whose SUBCLASSES
 * redeclares it as a `@state`. On the subclass's instances, reading it reads a signal. (A method cannot
 * be redeclared as a getter: TypeScript refuses it, TS2423.)
 */
class Overridable extends Component {
  mode = "a";
  // REPORTED — `mode` is a signal on an `Overriding`.
  z = this.use(Plain, (self: Overridable) => ({ conf: { dense: true }, n: 0, mode: self.mode }));
}
class Overriding extends Overridable {
  @state override mode = "b";
}
void Overriding;

/** A subclass that only narrows the type, `declare`, emits nothing: still a plain field. */
class Narrowed extends Component {
  mode = "a";
  // Not reported — round 1 of fix/hook-props-followups.
  z = this.use(Plain, (self: Narrowed) => ({ conf: { dense: true }, n: 0, mode: self.mode }));
}
class Narrowing extends Narrowed {
  declare mode: "a";
}
void Narrowing;

/** `@persist` alone defines nothing: a subclass's `@persist` redeclaration is still a plain field. */
class Kept extends Component {
  mode = "a";
  // Not reported — round 2 of fix/hook-props-followups.
  z = this.use(Plain, (self: Kept) => ({ conf: { dense: true }, n: 0, mode: self.mode }));
}
class Keeping extends Kept {
  @persist override mode = "b";
}
void Keeping;

/** A subclass reached through a `const` holding a class is seen too (round 3 of fix/hook-props-followups). */
class Held extends Component {
  mode = "a";
  z = this.use(Plain, (self: Held) => ({ conf: { dense: true }, n: 0, mode: self.mode }));
}
const Between = class extends Held {};
class Holding extends Between {
  @state override mode = "b";
}
void Holding;

/** A subclass naming its base through a cast is seen too (round 4). */
class Cast extends Component {
  mode = "a";
  z = this.use(Plain, (self: Cast) => ({ conf: { dense: true }, n: 0, mode: self.mode }));
}
class Casting extends (Cast as typeof Cast) {
  @state override mode = "b";
}
void Casting;

/** A subclass naming its base through a `const` alias of a class (round 5). */
class Aliased extends Component {
  mode = "a";
  z = this.use(Plain, (self: Aliased) => ({ conf: { dense: true }, n: 0, mode: self.mode }));
}
const Alias = Aliased as typeof Aliased;
class Aliasing extends Alias {
  @state override mode = "b";
}
void Aliasing;
