import { Component, Hook, compute, state } from "@ramonda/core";

/**
 * A `function` has a `this` of its own — unless the code around it hands it the one it has. An array
 * method's `thisArg`, `.call(this)`, `.apply(this)` and `.bind(this)` all run the function with the
 * component as its `this`, and what it reads or writes through `this` is the component's (bug list
 * #11, #15). Each shape is beside one where the `this` is somebody else's.
 */

class Counter extends Hook {}

/** `cached-read-of-a-plain-field`: a `@compute` reading a field a method writes. */
class Cached extends Component {
  @state tick = 1;
  rate = 1;
  later = 1;
  applied = 1;
  bound = 1;
  from = 1;
  /* Not reported, both: the `this` the function gets is not the component. */
  other = 1;
  none = 1;
  calledOn = 1;

  bump(): void {
    this.rate = 2;
    this.later = 2;
    this.applied = 2;
    this.bound = 2;
    this.from = 2;
    this.other = 2;
    this.none = 2;
    this.calledOn = 2;
  }

  /* REPORTED — an array method's `thisArg`. */
  @compute get viaThisArg(): number {
    return [this.tick].map(function (this: Cached, n: number) {
      return n * this.rate;
    }, this)[0];
  }
  /* REPORTED — `.call(this)`. */
  @compute get viaCall(): number {
    return function (this: Cached) {
      return this.later;
    }.call(this);
  }
  /* REPORTED — `.apply(this)`. */
  @compute get viaApply(): number {
    return function (this: Cached) {
      return this.applied;
    }.apply(this, []);
  }
  /* REPORTED — `.bind(this)`. */
  @compute get viaBind(): number {
    const read = function (this: Cached) {
      return this.bound;
    }.bind(this);
    return read();
  }
  /* REPORTED — the same through an arrow, which `.bind(this)` matches. */
  @compute get viaArrowLocal(): number {
    const read = () => this.bound;
    return read();
  }
  /* REPORTED — `Array.from`'s `thisArg`, its third argument. */
  @compute get viaFrom(): number {
    return Array.from(
      [this.tick],
      function (this: Cached) {
        return this.from;
      },
      this,
    )[0];
  }
  /* Not reported: handed another object. */
  @compute get viaOther(): number {
    return [this.tick].map(
      function (this: { other: number }) {
        return this.other;
      },
      { other: 0 },
    )[0];
  }
  /* Not reported: called on another object. */
  @compute get viaCallOther(): number {
    return function (this: { calledOn: number }) {
      return this.calledOn;
    }.call({ calledOn: 0 });
  }
  /* Not reported: handed nothing. */
  @compute get viaNothing(): number {
    return [this.tick].map(function (this: { none: number } | undefined) {
      return this?.none ?? 0;
    })[0];
  }
}

/** `hook-used-outside-a-field`: `this.use()` outside a field initializer throws at runtime. */
class Uses extends Component {
  /* REPORTED — the shape the rule was written for. */
  direct(): void {
    this.use(Counter);
  }
  start(): void {
    /* REPORTED — the `function` is handed the component. */
    [1].forEach(function (this: Uses) {
      this.use(Counter);
    }, this);
    /* Not reported: its `this` is another object's. */
    [1].forEach(
      function (this: { use(hook: unknown): void }) {
        this.use(Counter);
      },
      { use() {} },
    );
  }
}

/** The write side: a `function` handed the component writes the component's fields. */
class Writes extends Component {
  @state tick = 1;
  /* REPORTED, by `cached-read-of-a-plain-field` — written through a `function` handed the component. */
  rate = 1;

  /* REPORTED — written through element access. */
  keyed = 1;

  bumpKeyed(): void {
    this["keyed"] = 2;
  }

  bump(): void {
    [1].forEach(function (this: Writes) {
      this.rate = 2;
    }, this);
  }

  /* REPORTED, by `method-written-over` — a method replaced through a `function` handed the component. */
  redo(): void {
    [1].forEach(function (this: Writes) {
      this.submit = () => {};
    }, this);
  }

  submit(): void {}

  @compute get total(): number {
    return this.tick * this.rate * this.keyed;
  }
}

export { Cached, Uses, Writes };
