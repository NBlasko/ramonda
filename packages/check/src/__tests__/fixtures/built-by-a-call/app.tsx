import { Component, Hook, bootstrap, compute, state } from "@ramonda/core";

/**
 * Values a CALL or a `new` builds during the render — each one reported by the runtime's RMD020 or
 * RMD022, and each one the checker was silent on until it was measured shape by shape.
 */
class Row extends Component<{ conf: unknown; on?: unknown }> {
  render() {
    return <li />;
  }
}

class Taker extends Hook<{ conf: unknown; n: number }> {}
class Fetcher extends Hook<{ fetch: () => unknown; n: number }> {}

class Reported extends Component {
  @state items = [1, 2, 3];
  @state tick = 0;
  conf = { dense: true };
  save() {}

  // REPORTED — through the parameter, as the docs write it.
  taker = this.use(Taker, (self: Reported) => ({ conf: self.items.filter((n) => n > 1), n: self.tick }));

  // REPORTED — a function built in the bag, an arrow and a method, in a callback that runs again.
  arrow = this.use(Fetcher, (self: Reported) => ({ fetch: () => self.save(), n: self.tick }));
  method = this.use(Fetcher, (self: Reported) => ({
    fetch() {
      return 1;
    },
    n: self.tick,
  }));

  // Not reported: a method handed over keeps one identity.
  handed = this.use(Fetcher, (self: Reported) => ({ fetch: self.save, n: self.tick }));

  // Not reported: a callback that reads nothing is called once, and its function never changes.
  once = this.use(Fetcher, () => ({ fetch: () => 1, n: 0 }));
  // REPORTED — the cost, accepted: any use of the owner counts, what the function is built of too. A
  // bound method reads nothing; the advice, hand `self.save` over, answers it (twenty-first review).
  bound = this.use(Fetcher, (self: Reported) => ({ fetch: self.save.bind(self), n: 0 }));
  // REPORTED — the twenty-first review: a read in a `.map` the function is built from, which runs it;
  // a call before a `.bind`.
  mapped = this.use(Fetcher, (self: Reported) => {
    const t = [0].map(() => self.tick)[0];
    return { fetch: () => t, n: 0 };
  });
  boundCall = this.use(Fetcher, (self: Reported) => ({ fetch: self.pickFor(self.tick).bind(self), n: 0 }));
  pickFor(_n: number) {
    return this.save;
  }
  // REPORTED — the twentieth review: what CHOOSES the function is read, and each run builds a new one.
  chosen = this.use(Fetcher, (self: Reported) => ({ fetch: self.tick > 0 ? () => 1 : () => 2, n: 0 }));

  // REPORTED — the twenty-seventh review: a bag held by a `const` is the bag too.
  held = this.use(Fetcher, (self: Reported) => {
    const bag = { fetch: () => 3, n: self.tick };
    return bag;
  });

  // REPORTED — the callback runs again because a method it calls reads `tick`.
  throughAMethod = this.use(Fetcher, () => ({ fetch: () => 1, n: this.currentTick() }));
  currentTick() {
    return this.tick;
  }

  // REPORTED — the owner destructured reads `tick` at the call, used or not.
  destructured = this.use(Fetcher, ({ tick: _unused }: Reported) => ({ fetch: () => 1, n: 0 }));

  render() {
    return (
      <ul>
        <Row conf={this.items.filter((n) => n > 1)} />
        <Row conf={this.items.map((n) => n * 2)} />
        <Row conf={this.items.slice()} />
        <Row conf={this.items.concat([4])} />
        <Row conf={Object.assign({}, this.conf)} />
        <Row conf={Object.keys(this.conf)} />
        <Row conf={Array.from(this.items)} />
        <Row conf={structuredClone(this.conf)} />
        <Row conf={new Date(0)} />
        <Row conf={new Map()} />
        <Row conf={this.conf} on={this.save.bind(this)} />
      </ul>
    );
  }
}

/** The same calls where nothing is rebuilt. */
class Silent extends Component {
  @state items = [1, 2, 3];
  @state label = "spring cup";
  conf = { dense: true };

  @compute get visible() {
    return this.items.filter((n) => n > 1);
  }

  render() {
    return (
      <ul>
        {/* A string's `.slice` and `.concat` build a string, which compares by value. */}
        <Row conf={this.label.slice(0, 3)} />
        <Row conf={this.label.concat("!")} />
        {/* A @compute hands back the same array until `items` changes. */}
        <Row conf={this.visible} />
        {/* `assign` into something held hands back what is held. */}
        <Row conf={Object.assign(this.conf, { dense: false })} />
        {/* Children built from the array are compared by content, not by identity. */}
        {this.items.map((n) => (
          <Row key={n} conf={this.conf} />
        ))}
      </ul>
    );
  }
}

bootstrap(
  <>
    <Reported />
    <Silent />
  </>,
  null,
);
