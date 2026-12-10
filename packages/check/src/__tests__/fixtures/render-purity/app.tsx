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
  // REPORTED — round 5: a member reached through `this` from one that runs; a getter at the top of a
  // bag returned through a local used twice; a getter under a compound write.
  thisReach = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      now: () => Date.now(),
      at() {
        return this.now();
      },
    };
    return { seed: 1, at: o.at(), later: self.tick };
  });
  returnedTwice = this.use(Seeded, (self: InTheCallback) => {
    const bag = {
      seed: 1,
      get at() {
        return Date.now();
      },
      later: self.tick,
    };
    void bag.seed;
    return bag;
  });
  compound = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      get at() {
        return Date.now();
      },
      set at(_x: number) {},
    };
    o.at += 1;
    return { seed: 1, later: self.tick };
  });
  // REPORTED — round 6: a getter using `this` in a local spread into the props; a shorthand member
  // holding a `function` that uses `this`.
  spreadThis = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      base: 1,
      get at() {
        return this.base + Date.now();
      },
    };
    return { seed: 1, ...o, later: self.tick };
  });
  shorthandThis = this.use(Seeded, (self: InTheCallback) => {
    function run(this: { now(): number }) {
      return this.now();
    }
    const o = { now: () => Date.now(), run };
    return { seed: o.run(), later: self.tick };
  });
  // REPORTED — round 7: a getter in a literal spread where it is written, and a local spread into markup.
  inlineSpread = this.use(Seeded, (self: InTheCallback) => ({
    seed: 1,
    ...{
      get at() {
        return Date.now();
      },
    },
    later: self.tick,
  }));
  markupSpread = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      get title() {
        return String(Date.now());
      },
    };
    return { seed: <i {...o} />, later: self.tick };
  });
  // NOT reported — KNOWN BOUNDARIES (round 7 of fix/hook-props-followups): a setter written by a
  // destructuring assignment, and a `this` method copied in by a spread. Each runs the clock.
  destructuredSetter = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      set at(_x: number) {
        void Date.now();
      },
    };
    ({ v: o.at } = { v: 1 });
    return { seed: 1, later: self.tick };
  });
  spreadMethod = this.use(Seeded, (self: InTheCallback) => {
    const base = {
      run(this: { now(): number }) {
        return this.now();
      },
    };
    const o = { ...base, now: () => Date.now() };
    return { seed: o.run(), later: self.tick };
  });
  // NOT reported — round 5: an object put in another local, and that local's member read, not the
  // getter's own key.
  nestedUnread = this.use(Seeded, (self: InTheCallback) => {
    const o = {
      get at() {
        return Date.now();
      },
    };
    const w = { o };
    void w.o;
    return { seed: 1, later: self.tick };
  });
  // NOT reported — round 4: a member handed over beside another that is called.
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
