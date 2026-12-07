import { Component, Hook, compute, state } from "@ramonda/core";

/**
 * A props callback's owner, and a cached reader's `this`, matched by what each name resolves to: an inner
 * parameter of the same name is somebody else's, and a `function` written inside has a `this` of its own.
 * Each rule that reads a callback is here, with one read it reports beside the ones it must not.
 */

class Plain extends Hook<{ conf: unknown; n: number }> {}
class Takes extends Hook<{ value: unknown }> {}

/** `fresh-object-in-hook-props`: a literal rebuilt when the callback runs again. */
class Fresh extends Component {
  @state tick = 0;
  plain = 0;
  /* REPORTED — `tick`, the owner's, read through the destructured parameter. */
  read = this.use(Plain, ({ tick }: Fresh) => ({ conf: { dense: true }, n: tick }));
  /* Not reported: the inner `tick` is the arrow's own parameter. The outer one takes the PLAIN field
     under that name — destructuring the owner's `tick` would itself read it at the call (measured). */
  shadowed = this.use(Plain, ({ plain: tick }: Fresh) => ({
    conf: { dense: true },
    n: [1, 2].map((tick) => tick).length,
  }));
  /* Not reported: a `function`'s `this` is its own. */
  ownThis = this.use(Plain, () => ({
    conf: { dense: true },
    n: [1].map(function (this: { tick: number }) {
      return this.tick;
    }).length,
  }));
}

/** `field-read-before-it-is-declared`: a callback reading a field declared below its `use()`. */
class Early extends Component {
  /* REPORTED — `later` is undefined when this callback first runs. */
  first = this.use(Takes, () => ({ value: this.later }));
  /* Not reported: a `function`'s `this` is its own, not the component's. */
  second = this.use(Takes, () => ({
    value: [1].map(function (this: { later: number }) {
      return this.later;
    }),
  }));
  later = 1;
}

/** `cached-read-of-a-plain-field`: a `@compute` reading a field a method writes. */
class Cached extends Component {
  @state tick = 1;
  rate = 1;

  bump(): void {
    this.rate = 3;
  }

  /* REPORTED — an arrow keeps the component's `this`. */
  @compute get arrow(): number {
    return [this.tick].map((n) => n * this.rate).length;
  }

  /* Not reported: `m`'s body is followed, and the function it returns takes `o`, which is not the component. */
  m(): number {
    const make = (k: number) => (o: { rate: number }) => o.rate * k;
    return make(1)({ rate: 2 });
  }
  @compute get followed(): number {
    return this.tick + this.m();
  }

  /* REPORTED — the owner is the first parameter. */
  arrowProps = this.use(Takes, (self: Cached) => ({ value: self.rate }));
  /* REPORTED — a `this` parameter is a type, not an argument: the owner is still `self` (bug list #10). */
  functionProps = this.use(Takes, function (this: unknown, self: Cached) {
    return { value: self.rate };
  });
  /* REPORTED — the same, through a function declared outside the class. */
  declaredProps = this.use(Takes, makeProps);
  /* REPORTED — the owner read by an arrow the callback calls. */
  arrowInner = this.use(Takes, (self: Cached) => {
    const read = () => self.rate;
    return { value: read() };
  });
  /* REPORTED — the same in a `function` callback (bug list #12). */
  functionInner = this.use(Takes, function (self: Cached) {
    const read = () => self.rate;
    return { value: read() };
  });
  /* REPORTED — and through a `function` it declares. */
  functionHelper = this.use(Takes, function (self: Cached) {
    function read(): number {
      return self.rate;
    }
    return { value: read() };
  });
  /* Not reported: the helper is followed, and its `this` is its own, not the component. */
  helperThis = this.use(Takes, function (self: Cached) {
    function read(this: any): number {
      return this?.rate ?? 0;
    }
    return { value: read() + self.tick };
  });

  /* Not reported: a `function`'s `this` is its own. */
  @compute get own(): number {
    return [this.tick].map(function (this: { rate: number }, n: number) {
      return n * this.rate;
    }).length;
  }
}

function makeProps(this: void, self: Cached): { value: unknown } {
  return { value: self.rate };
}

export { Fresh, Early, Cached };
