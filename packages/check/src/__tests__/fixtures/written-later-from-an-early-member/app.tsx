import { Component, compute, created, list, state } from "@ramonda/core";

/**
 * Fields written from the constructor, `@created` and `render()`. Each member's own writes are its time,
 * before or at the first render; a function written inside it — a handler, a timer's callback, a
 * listener — runs later, and its writes leave the `@compute` below stale.
 */
class Rated extends Component {
  @state tick = 1;
  /* REPORTED — written by a handler `render()` writes. */
  rate = 1;
  /* REPORTED — written by a timer `@created` starts. */
  speed = 1;
  /* REPORTED — written by a listener the constructor adds. */
  width = 0;
  /* Not reported: written by `render()` itself, the memo pattern. */
  seen = 0;
  /* Not reported: written by the constructor and `@created` themselves. */
  first = 0;

  constructor() {
    super();
    this.first = 1;
    window.addEventListener("resize", () => {
      this.width = window.innerWidth;
    });
  }

  @created start(): void {
    this.first = 2;
    setInterval(() => {
      this.speed++;
    }, 1000);
  }

  @compute get total(): number {
    return this.tick * this.rate * this.speed * this.width * this.seen * this.first;
  }

  render() {
    this.seen = 1;
    return (
      <button
        onclick={() => {
          this.rate = 3;
        }}
      >
        {this.total}
      </button>
    );
  }
}

/** `render` written as an arrow field: its own write is still the memo pattern. Nothing reported. */
class ArrowRender extends Component {
  @state tick = 1;
  memo = 0;
  @compute get total(): number {
    return this.tick * this.memo;
  }
  render = () => {
    this.memo = 1;
    return <p>{this.total}</p>;
  };
}

declare function loadLater(): Promise<number>;

/**
 * An `async @created` returns at its first `await`, and the first render does not wait for it: what it
 * writes after that `await` lands later, like a handler's write.
 */
class Loaded extends Component {
  @state tick = 1;
  /* REPORTED — written once the `await` has resolved. */
  later = 1;
  /* REPORTED — written by the callback a promise calls later. */
  other = 1;
  /* REPORTED — written again on the loop's next turn, after the `await`. */
  looped = 0;
  /* Not reported: written before the first `await`. */
  before = 0;
  /* Not reported: the `await` before it is a nested function's own. */
  quiet = 0;
  /* Not reported: written in a condition, before the `await` the condition guards. */
  guard = 0;

  @created async load(): Promise<void> {
    this.before = 1;
    this.later = await loadLater();
    void loadLater().then((value) => {
      this.other = value;
    });
  }

  @created async poll(): Promise<void> {
    const wait = async (): Promise<void> => {
      await loadLater();
    };
    this.quiet = 1;
    for (const one of [1, 2]) {
      this.looped = one;
      await wait();
    }
  }

  @created async check(): Promise<void> {
    if ((this.guard = 1) > 0) await loadLater();
  }

  @compute get sum(): number {
    return this.tick * this.later * this.other * this.looped * this.before * this.quiet * this.guard;
  }

  render() {
    return <p>{this.sum}</p>;
  }
}

/** The same question asked by a row: `label` is written after the `await`, `early` before it. */
class LoadedRows extends Component {
  @state items = [{ id: "a" }];
  /* REPORTED, by `row-reads-a-plain-field`. */
  label = "old";
  /* Not reported. */
  early = "x";

  @created async load(): Promise<void> {
    this.early = "y";
    this.label = String(await loadLater());
  }

  row = (item: { id: string }) => (
    <li>
      {item.id}
      {this.label}
      {this.early}
    </li>
  );

  render() {
    return <ul>{list(this.items, this.row)}</ul>;
  }
}

export { Rated, ArrowRender, Loaded, LoadedRows };
