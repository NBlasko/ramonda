import { Panel } from "./inherited";
import { Component, Hook, bootstrap, compute, list, memoized, mounted, state } from "@ramonda/core";
import { plainLabel, stampedLabel } from "./format";

declare const items: { id: string; label: string }[];
declare const when: number;

/**
 * Everything the render walk must find, beside everything it must not.
 *
 * The pairs are the point: a write in a helper the render CALLS beside a write in a handler the
 * render HANDS OVER, and a clock three names away beside a deterministic utility reached the same
 * way. A rule that gets one of each pair wrong is not stricter, it is broken.
 */
class Impure extends Component {
  @state n = 0;
  @state label = "";
  /** Not state — a write to it is not the fault this rule is about. */
  cache = 0;

  /** REPORTED via `render → stamp` — a write in a method the render calls. */
  stamp() {
    this.label = "now";
  }

  /** REPORTED via the compute entry point, not via render. */
  @compute get total() {
    this.n = 1;
    return this.n;
  }

  /** NOT reported: a handler factory. What it returns runs on a click. */
  @memoized
  pick(id: string) {
    return () => {
      this.n += 1;
      return id;
    };
  }

  /** NOT reported: never reached from a render. */
  @mounted
  start() {
    this.n = 0;
  }

  render() {
    // REPORTED — written in the body itself.
    this.n = 1;
    // NOT reported — `cache` is not state.
    this.cache = 2;
    this.stamp();
    return (
      <div>
        <div>
          {/* NOT reported: an arrow handed to an attribute runs on the event. */}
          <button type="button" onclick={() => (this.n += 1)}>
            up
          </button>
          {/* NOT reported: the factory is called now, but its RESULT runs on the click. */}
          <button type="button" onclick={this.pick("a")}>
            pick
          </button>
          {/* REPORTED — a callback passed to `list` runs during the render. */}
          <ul>
            {list(items, (item) => {
              this.n += 1;
              return <li key={item.id}>{item.label}</li>;
            })}
          </ul>
          <p>{this.total}</p>
        </div>
      </div>
    );
  }
}

class Untimed extends Component {
  @state label = "";

  /** REPORTED via `render → decorate → stampedLabel` — a clock in another file. */
  decorate(label: string) {
    return stampedLabel(label);
  }

  render() {
    return (
      <div>
        <div>
          {/* REPORTED — written in the body. */}
          <span>{Math.random()}</span>
          {/* REPORTED — the platform's own random id, and its random bytes: the runtime's RMD021
              names both, and the rule knew only `Math.random()`. */}
          <span>{crypto.randomUUID()}</span>
          <span>{crypto.getRandomValues(new Uint8Array(1))[0]}</span>
          {/* REPORTED — the argument-less form asks what time it is. */}
          <span>{new Date().toISOString()}</span>
          {/* NOT reported — parsing a timestamp is deterministic. */}
          <span>{new Date(when).toISOString()}</span>
          {/* NOT reported — deterministic, and reached the same way as the clock above. */}
          <span>{plainLabel(this.label)}</span>
          <span>{this.decorate(this.label)}</span>
        </div>
      </div>
    );
  }
}

bootstrap(<Impure />, null);
bootstrap(<Untimed />, null);

/**
 * REPORTED — the write is on the base, and so is the field.
 *
 * Written last so it cannot move any other case's line numbers, and separate from every other class
 * here because it is the one that needs a second file to be the fault at all.
 */
class InheritsIt extends Panel {
  render() {
    this.count();
    return (
      <div>
        <div>{this.hits}</div>
      </div>
    );
  }
}

bootstrap(<InheritsIt />, null);

/**
 * The shapes a render can reach that are NOT a `this.method()` call.
 *
 * Each one is a plant: the CLAIM is "reached from a render, by any path", so every one of these
 * either has to be reported or has to be a decision written down.
 */
class OtherPaths extends Component {
  @state n = 0;

  /** An arrow FIELD, which is a property rather than a method. */
  viaArrowField = () => {
    this.n = Date.now();
  };

  /** A plain getter, read rather than called. */
  get viaGetter(): number {
    return Date.now();
  }

  /** Reached through `super`, so the callee is not `this`. */
  viaSuper() {
    return 0;
  }

  /** A static, called on the class rather than on the instance. */
  static viaStatic(): number {
    return Date.now();
  }

  render() {
    this.viaArrowField();
    OtherPaths.viaStatic();
    return (
      <div>
        <div>
          {this.viaGetter}
          {this.viaSuper()}
        </div>
      </div>
    );
  }
}

/** `super.method()` needs a base with the method on it. */
class DeepBase extends Component {
  stampFromBase() {
    return Date.now();
  }
  render() {
    return <div />;
  }
}

class ThroughSuper extends DeepBase {
  render() {
    return (
      <div>
        <p>{super.stampFromBase()}</p>
      </div>
    );
  }
}

/**
 * NOT reported: a subclass OVERRIDING a base's method. Only the subclass's body runs, so the base's
 * clock read is never reached — and walking both bodies reported it until the lookup started taking
 * the nearest declaration, which is how JS resolves a method.
 */
class OverriddenBase extends Component {
  stamp() {
    return Date.now();
  }
  render() {
    return <span />;
  }
}

class OverridesIt extends OverriddenBase {
  stamp() {
    return 0;
  }
  render() {
    return (
      <div>
        <p>{this.stamp()}</p>
      </div>
    );
  }
}

/**
 * A hook's props callback is cached on the signals it reads, so a random number or a clock read there
 * is frozen into the props until something unrelated runs the callback again — and then it jumps. The
 * runtime reports the random half as RMD021, measured; this rule read only renders.
 */
class Seeded extends Hook<{ seed: unknown; at?: unknown; later?: unknown }> {}
/** One callback shared by two `use`s: one read, reported once (twenty-ninth review). */
const stamped = (self: InTheCallback) => ({ seed: 1, at: Date.now(), later: self.tick });
/** Written outside the callback, so `dynamic-shape-in-hook-props` cannot refuse its `this`. */
function modRun(this: { now(): number }): number {
  return this.now();
}
/** A tag that calls each value in its holes. */
function callEach(_parts: TemplateStringsArray, ...fns: Array<() => number>): number {
  return fns.reduce((sum, f) => sum + f(), 0);
}
const sharedBase = {
  run(this: { now(): number }): number {
    return this.now();
  },
};
class InTheCallback extends Component {
  @state tick = 0;
  // REPORTED, both — read while the callback builds the props, in a callback that runs again.
  seeded = this.use(Seeded, (self: InTheCallback) => ({ seed: Math.random(), at: Date.now(), later: self.tick }));
  // REPORTED — a random number differs between two calls in one tick, so the runtime reports it
  // (RMD021) even where nothing can run the callback again. Measured.
  random = this.use(Seeded, () => ({ seed: Math.random() }));
  // NOT reported — a clock read in a callback that reads nothing, in an app that renders only in the
  // browser, is taken once and kept. On a server-rendered page it is reported: see `fixtures/clock-ssr`.
  once = this.use(Seeded, () => ({ seed: 1, at: Date.now() }));
  // NOT reported — handed over, and run later by the hook rather than by the callback.
  later = this.use(Seeded, () => ({ seed: 1, later: () => Date.now() }));
  // REPORTED — runs again when `tick` moves, though `tick` is read one method away.
  throughAMethod = this.use(Seeded, () => ({ seed: 1, at: Date.now(), later: this.currentTick() }));
  currentTick() {
    return this.tick;
  }
  sharedOnce = this.use(Seeded, stamped);
  sharedTwice = this.use(Seeded, stamped);
  // A method that is the props callback and is called from the render: one read, reported once
  // (thirty-first review).
  bothWays = this.use(Seeded, this.stampNow);
  // REPORTED — one run model (TODO item 5): a function held in a local object and called runs.
  heldAndCalled = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now() };
    return { seed: 1, at: o.now(), later: self.tick };
  });
  // NOT reported — a function in an array in the props is handed to the hook, not run.
  inAnArray = this.use(Seeded, (self: InTheCallback) => ({ seed: 1, at: [() => Date.now()], later: self.tick }));
  // NOT reported — a member of a local object handed over, and a frozen bag (round 2 of
  // fix/hook-props-followups). The getter IS: it runs inside `use()`, and its value is kept (round 3).
  memberHanded = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now() };
    return { seed: 1, at: o.now, later: self.tick };
  });
  // A getter or setter in an object written in the callback, and `this` in a method of one, are refused
  // by `dynamic-shape-in-hook-props` now: their cases are in its fixture.
  // REPORTED — rounds 1–2 of fix/router-lock-and-shapes: a function written elsewhere whose `this`
  // reaches the others, taken by a name, a spread, a branch, or attached after the object is built. A
  // call of any member of a local object counts them all as run.
  namedThis = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now(), run: modRun };
    return { seed: o.run(), later: self.tick };
  });
  spreadThis = this.use(Seeded, (self: InTheCallback) => {
    const o = { ...sharedBase, now: () => Date.now() };
    return { seed: o.run(), later: self.tick };
  });
  branchThis = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now(), run: self.tick > 0 ? modRun : modRun };
    return { seed: o.run(), later: self.tick };
  });
  attachedLater = this.use(Seeded, (self: InTheCallback) => {
    const o: { now(): number; run?: (this: { now(): number }) => number } = { now: () => Date.now() };
    o.run = modRun;
    return { seed: o.run(), later: self.tick };
  });
  // REPORTED — a member taken into a local and called there runs (round 5 of fix/router-lock-and-shapes).
  memberHeldCalled = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now() };
    const f = o.now;
    return { seed: f(), later: self.tick };
  });
  // NOT reported — a member only TESTED, in a condition, `!` or `typeof`: it runs nothing (round 5 of
  // fix/router-lock-and-shapes).
  dataRead = this.use(Seeded, (self: InTheCallback) => {
    const o = { size: 2, now: () => Date.now() };
    const label = o.size ? "many" : "one";
    if (!o.size || typeof o.size === "string") void label;
    return { seed: 1, at: o.now, later: self.tick, label };
  });
  // NOT reported — the local itself only tested, `if (!o)`, and a member against `null` (round 8).
  localTested = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now() };
    if (!o || o.now == null) return { seed: 0, later: self.tick };
    return { seed: 1, at: o.now, later: self.tick };
  });
  // NOT reported — tests that run nothing: `in`, a `for` condition, a `switch` value, `instanceof`
  // (round 9 of fix/router-lock-and-shapes).
  moreTests = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now() };
    const has = "now" in o;
    for (; o.now === undefined; ) break;
    switch (o.now) {
      default:
    }
    const isObj = o instanceof Object;
    return { seed: has && isObj ? 1 : 0, at: o.now, later: self.tick };
  });
  // REPORTED — an iterator a spread runs, however its key is spelled; NOT an array spread, nor an
  // iterator in a handler that runs later (round 1 of fix/spread-runs-and-playground-slash).
  iteratorSpread = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      *[Symbol.iterator]() {
        yield Date.now();
      },
    };
    return { seed: [...o], later: self.tick };
  });
  iteratorBracketed = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      *[Symbol["iterator"]]() {
        yield Date.now();
      },
    };
    return { seed: Math.max(...o), later: self.tick };
  });
  iteratorAliased = this.use(Seeded, (self: InTheCallback) => {
    const it: typeof Symbol.iterator = Symbol.iterator;
    const o = {
      *[it]() {
        yield Date.now();
      },
    };
    return { seed: [...o], later: self.tick };
  });
  // REPORTED — a cast cannot make an object an array: what it is written as decides (round 2).
  iteratorCast = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      *[Symbol.iterator]() {
        yield Date.now();
      },
    } as unknown as number[];
    return { seed: [...(o as unknown as number[])], later: self.tick };
  });
  // REPORTED — round 3: the iterable written in the spread itself, a cast on a second local, a cast on
  // the object a member is read from, and a `let` given an iterable after an array.
  iteratorInline = this.use(Seeded, (self: InTheCallback) => ({
    seed: [
      ...{
        *[Symbol.iterator]() {
          yield Date.now();
        },
      },
    ],
    later: self.tick,
  }));
  iteratorTwoLocals = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      *[Symbol.iterator]() {
        yield Date.now();
      },
    };
    const p = o as unknown as number[];
    return { seed: [...p], later: self.tick };
  });
  iteratorMember = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      items: {
        *[Symbol.iterator]() {
          yield Date.now();
        },
      },
    } as unknown as { items: number[] };
    return { seed: [...o.items], later: self.tick };
  });
  iteratorLet = this.use(Seeded, (self: InTheCallback) => {
    let o: Iterable<number> = [];
    o = {
      *[Symbol.iterator]() {
        yield Date.now();
      },
    };
    return { seed: [...o], later: self.tick };
  });
  // NOT reported — round 6: an array that may be missing, a `let` array, and an object only tested by
  // `&&` before an array is spread.
  arrayMaybe = this.use(Seeded, (self: InTheCallback) => {
    const fns = self.tick > 0 ? [() => Date.now()] : undefined;
    let more = [() => Date.now()];
    const o = {
      *[Symbol.iterator]() {
        yield Date.now();
      },
    };
    const list: (() => number)[] = [];
    return { seed: 1, at: [...(fns ?? []), ...more, ...(o && list)], later: self.tick };
  });
  // REPORTED — round 7: a local frozen, or chosen by a branch, that is an iterable object.
  iteratorFrozenLocal = this.use(Seeded, (self: InTheCallback) => {
    const o = Object.freeze({
      *[Symbol.iterator]() {
        yield Date.now();
      },
    });
    return { seed: [...o], later: self.tick };
  });
  iteratorBranchLocal = this.use(Seeded, (self: InTheCallback) => {
    const o =
      self.tick > 0
        ? {
            *[Symbol.iterator]() {
              yield Date.now();
            },
          }
        : [];
    return { seed: [...o], later: self.tick };
  });
  // NOT reported — round 7: a function only tested on the left of `&&`, and a handler nested a level
  // inside an iterable spread.
  notTheIterator = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now() };
    const it = {
      *[Symbol.iterator]() {
        yield 1;
      },
    };
    return {
      seed: [...(o && it)],
      nested: [
        ...{
          *[Symbol.iterator]() {
            yield 1;
          },
          cfg: { onclick: () => Date.now() },
        },
      ],
      later: self.tick,
    };
  });
  // REPORTED — a KNOWN BOUNDARY: a write over a local counts as a use of it, so the iterator it held
  // is reported though `src` is an array by the spread. Treating the write as running nothing silenced
  // a write on one path only, `if (c) src = [1, 2]`, where the iterator does run; telling the two apart
  // needs every path through the callback (round 2 of fix/assignment-target-and-playground-url).
  writtenOver = this.use(Seeded, (self: InTheCallback) => {
    let src: Iterable<number> = {
      *[Symbol.iterator]() {
        yield Date.now();
      },
    };
    src = [1, 2];
    return { seed: [...src], later: self.tick };
  });
  // REPORTED — and must stay so if a plain write is ever exempted: `+=` reads what it held first.
  writtenCompound = this.use(Seeded, (self: InTheCallback) => {
    let label: unknown = { toString: () => String(Date.now()) };
    label += "!";
    return { seed: 1, later: self.tick };
  });
  // REPORTED — and must stay so if a plain write is ever exempted: a write to a MEMBER may run a setter.
  writtenMember = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      set x(_v: number) {
        Date.now();
      },
    };
    o.x = 1;
    return { seed: 1, later: self.tick };
  });
  // REPORTED — round 4: an inline iterable frozen before it is spread.
  iteratorFrozen = this.use(Seeded, (self: InTheCallback) => ({
    seed: [
      ...Object.freeze({
        *[Symbol.iterator]() {
          yield Date.now();
        },
      }),
    ],
    later: self.tick,
  }));
  // NOT reported — round 4: arrays chosen by a branch, by `??`, and frozen.
  arrayBranches = this.use(Seeded, (self: InTheCallback) => {
    const fns = self.tick > 0 ? [() => Date.now()] : [];
    const more: (() => number)[] | undefined = undefined;
    const list = (self as unknown as { list: (() => number)[] }).list;
    return {
      seed: 1,
      at: [
        ...(self.tick > 0 ? [() => Date.now()] : []),
        ...fns,
        ...(more ?? fns),
        ...Object.freeze([() => Date.now()]),
      ],
      // The arm the function is in decides, not the other one (round 5).
      also: [...(self.tick > 0 ? [() => Date.now()] : list)],
      later: self.tick,
    };
  });
  // REPORTED — a spread child in markup runs the iterator too (round 5).
  iteratorJsxChild = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      *[Symbol.iterator]() {
        yield Date.now();
      },
    };
    return { seed: 1, view: <div>{...(o as unknown as number[])}</div>, later: self.tick };
  });
  // NOT reported — an array literal annotated wider than an array, and the plain array.
  iterableArray = this.use(Seeded, (self: InTheCallback) => {
    const fns: Iterable<() => number> = [() => Date.now()];
    return { seed: 1, at: [...fns], later: self.tick };
  });
  arraySpread = this.use(Seeded, (self: InTheCallback) => {
    const fns = [() => Date.now()];
    return { seed: 1, at: [...fns], later: self.tick };
  });
  iteratorLater = this.use(Seeded, (self: InTheCallback) => ({
    seed: 1,
    at: () => {
      const o = {
        *[Symbol.iterator]() {
          yield Date.now();
        },
      };
      return [...o];
    },
    later: self.tick,
  }));
  // REPORTED — loose equality with a string converts the object, and calls its `toString` (round 8).
  memberLooseEqual = this.use(Seeded, (self: InTheCallback) => {
    const o = { label: { toString: () => String(Date.now()) } };
    return { seed: (o.label as unknown) == "x" ? 1 : 0, later: self.tick };
  });
  // REPORTED — a member converted or handed on, where an object's `toString` or a tag may run: a
  // template, a tagged template, `??=` (round 7 of fix/router-lock-and-shapes).
  memberInTemplate = this.use(Seeded, (self: InTheCallback) => {
    const o = { label: { toString: () => String(Date.now()) } };
    return { seed: `${o.label}`.length, later: self.tick };
  });
  memberTagged = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now() };
    return { seed: callEach`${o.now}`, later: self.tick };
  });
  memberLogicalAssign = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now() };
    let f: (() => number) | undefined;
    f ??= o.now;
    return { seed: f(), later: self.tick };
  });
  // REPORTED — a member read, then run where no read is only a read (round 6 of
  // fix/router-lock-and-shapes): an element called, a loop, a local holding it, a nested arrow.
  memberIndexed = this.use(Seeded, (self: InTheCallback) => {
    const o = { fns: [() => Date.now()] };
    return { seed: o.fns[0](), later: self.tick };
  });
  memberLooped = this.use(Seeded, (self: InTheCallback) => {
    const o = { fns: [() => Date.now()] };
    let s = 0;
    for (const f of o.fns) s += f();
    return { seed: s, later: self.tick };
  });
  memberLocalIndexed = this.use(Seeded, (self: InTheCallback) => {
    const o = { fns: [() => Date.now()] };
    const m = o.fns;
    return { seed: m[0](), later: self.tick };
  });
  memberThroughArrow = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now() };
    const get = () => o.now;
    return { seed: get()(), later: self.tick };
  });
  // REPORTED — a KNOWN BOUNDARY: `o.now` is only handed over, but `o.id()` is called, and a call of any
  // member counts them all as run (round 3 of fix/router-lock-and-shapes: following each by its key
  // missed a sibling run unseen in every round).
  besideCalled = this.use(Seeded, (self: InTheCallback) => {
    const o = { now: () => Date.now(), id: () => 1 };
    return { seed: o.id(), at: o.now, later: self.tick };
  });
  frozen = this.use(Seeded, (self: InTheCallback) =>
    Object.freeze({ seed: 1, at: () => Date.now(), later: self.tick }),
  );
  getter = this.use(Seeded, (self: InTheCallback) => ({
    seed: 1,
    get at() {
      return Date.now();
    },
    later: self.tick,
  }));
  stampNow(self: InTheCallback) {
    return { seed: 1, at: Date.now(), later: self.tick };
  }
  render() {
    void this.stampNow(this);
    return <i />;
  }
}

bootstrap(<OverridesIt />, null);
bootstrap(<InTheCallback />, null);
bootstrap(<OtherPaths />, null);
bootstrap(<ThroughSuper />, null);
