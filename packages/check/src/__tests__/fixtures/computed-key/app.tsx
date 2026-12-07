import { Component, Hook, compute, state } from "@ramonda/core";

/**
 * A method or accessor of an object literal is HANDED OVER: its body runs later, when somebody calls it,
 * and what it reads is not the code around it's read. Its computed KEY is another matter — `{ [this.k]()
 * {…} }` evaluates `this.k` while the object is built, right where it is written (bug list #14). Each rule
 * that skips a handed-over method is here with a read in the key, beside the same read in something handed
 * over — a method's body, or an arrow the object holds.
 */

class Plain extends Hook<{ conf: unknown; n: number }> {}
class Takes extends Hook<{ value: unknown }> {}

/** `cached-read-of-a-plain-field`. */
class Cached extends Component {
  @state tick = 1;
  /* REPORTED — read by a method's key. */
  laterKey = "a";
  /* REPORTED — read by an accessor's key. */
  getterKey = "b";
  /* Not reported: read in a function handed over in the object, which runs when it is called. */
  inBody = 1;

  bump(): void {
    this.laterKey = "c";
    this.getterKey = "d";
    this.inBody = 2;
  }

  @compute get obj(): object {
    return {
      tick: this.tick,
      [this.laterKey]() {
        return 1;
      },
      get [this.getterKey]() {
        return 1;
      },
    };
  }

  @compute get body(): object {
    return {
      tick: this.tick,
      m: () => this.inBody,
    };
  }
}

/** `fresh-object-in-hook-props`: a literal rebuilt each time the callback runs again. */
class Fresh extends Component {
  @state tick = 0;
  /* REPORTED — `tick`, read by the key. */
  inKey = this.use(Plain, (self: Fresh) => ({
    conf: { dense: true },
    n: Object.keys({
      [self.tick]() {
        return 1;
      },
    }).length,
  }));
  /* Not reported: `tick` read in the body. */
  inBody = this.use(Plain, (self: Fresh) => ({
    conf: { dense: true },
    n: Object.keys({
      m() {
        return self.tick;
      },
    }).length,
  }));
}

/** `field-read-before-it-is-declared`: a callback reading a field declared below its `use()`. */
class Early extends Component {
  /* REPORTED — `later` is read by the key, while the callback first runs. */
  first = this.use(Takes, () => ({
    value: {
      [this.later]() {
        return 1;
      },
    },
  }));
  /* Not reported: read in a function handed over in the bag. */
  second = this.use(Takes, () => ({
    value: {
      m: () => this.later,
    },
  }));
  later = "k";
}

/** `clock-read-while-rendering`: a random read in a props callback. */
class Clock extends Component {
  /* REPORTED — the key. */
  inKey = this.use(Takes, () => ({
    value: {
      [String(Math.random())]() {
        return 1;
      },
    },
  }));
  /* Not reported: the body. */
  inBody = this.use(Takes, () => ({
    value: {
      m() {
        return Math.random();
      },
    },
  }));
}

export { Cached, Fresh, Early, Clock };
