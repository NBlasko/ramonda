import { Component, Hook, compute, createRef, memoized, mounted, state, watchProp } from "@ramonda/core";

/**
 * A TypeScript `this` parameter is a type and takes no argument: `function (this: void, node)` is
 * called with `node` first. Every rule that reads "the first parameter" reads the first ARGUMENT, so
 * each shape below is written twice — without a `this` parameter and with one — and is judged the same.
 */

class Takes extends Hook<{ value: unknown }> {}

/** `compute-takes-no-arguments`: a `this` parameter is not an argument. */
class Computes extends Component {
  @state factor = 2;
  /* Not reported. */
  @compute plain(): number {
    return this.factor;
  }
  /* Not reported. */
  @compute typed(this: Computes): number {
    return this.factor;
  }
  /* REPORTED, both — `n` is the argument either way. */
  @compute times(n: number): number {
    return n * this.factor;
  }
  @compute timesTyped(this: Computes, n: number): number {
    return n * this.factor;
  }
}

/** `field-read-before-it-is-declared`: a destructured owner reads its members when the callback runs. */
class Early extends Component {
  /* REPORTED, both. */
  first = this.use(Takes, ({ later }: Early) => ({ value: later }));
  second = this.use(Takes, function (this: void, { later }: Early) {
    return { value: later };
  });
  /* REPORTED — read when the callback is called, though only a function handed over uses it. */
  third = this.use(Takes, function (this: void, { later }: Early) {
    return { value: () => later };
  });
  later = 1;
}

/** `field-set-by-an-event`: a ref's callback is handed the element. */
class Refs extends Component {
  @state on = false;
  /* REPORTED, both. */
  box = createRef<HTMLInputElement>((node) => {
    node?.click();
  });
  typed = createRef<HTMLInputElement>(function (this: void, node: HTMLInputElement | null) {
    node?.click();
  });
  render() {
    return (
      <div>
        <input type="checkbox" aria-label="a" ref={this.box} checked={this.on} onchange={this.picked} />
        <input type="checkbox" aria-label="b" ref={this.typed} checked={this.on} onchange={this.picked} />
      </div>
    );
  }
  picked() {}
}

/** `field-set-by-an-event`: each element of a query, handed to `forEach`. */
class Query extends Component {
  root = createRef<HTMLDivElement>();
  @mounted
  start() {
    /* REPORTED, both. */
    this.root.current!.querySelectorAll("input").forEach((el) => {
      el.dispatchEvent(new Event("input"));
    });
    this.root.current!.querySelectorAll("input").forEach(function (this: void, el) {
      el.dispatchEvent(new Event("input"));
    });
  }
  render() {
    return <div ref={this.root} />;
  }
}

/** `watch-of-a-prop-that-is-not-there`: the selector's argument is the props. */
class Watches extends Component<{ userId: string }> {
  /* REPORTED, both. */
  @watchProp((p) => p.usrId)
  onArrow() {}
  @watchProp(function (this: void, p: { userId: string; usrId?: never }) {
    return p.usrId;
  })
  onFunction() {}
  render() {
    return <div />;
  }
}

/** `index-as-key`: the index is the row callback's SECOND argument. */
class Keys extends Component {
  @state rows = [{ id: "a" }];
  render() {
    return (
      <div>
        {/* REPORTED, both. */}
        <ul>
          {this.rows.map((row, i) => (
            <li key={i}>{row.id}</li>
          ))}
        </ul>
        <ul>
          {this.rows.map(function (this: void, row, i) {
            return <li key={i}>{row.id}</li>;
          })}
        </ul>
        {/* Not reported: the row's own id. */}
        <ul>
          {this.rows.map(function (this: void, row, i) {
            return <li key={row.id}>{i}</li>;
          })}
        </ul>
      </div>
    );
  }
}

/** `unkeyable-memoized-argument`: a `this` parameter's type is not an argument's. */
class Memo extends Component {
  @state factor = 2;
  /* Not reported. */
  @memoized times(this: { factor: number }, n: number): number {
    return n * this.factor;
  }
  /* REPORTED — `pair` is an object, with or without a `this` parameter before it. */
  @memoized both(this: { factor: number }, pair: { a: number }): number {
    return pair.a * this.factor;
  }
  render() {
    return <p>{this.times(1)}</p>;
  }
}

export { Computes, Early, Refs, Query, Watches, Keys, Memo };
