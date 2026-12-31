import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resetDiagnostics } from "../debug/diagnostics";
import { Component, ErrorBoundary, bootstrap, catchError, mounted, state, unmount, updated } from "../index";
import { flushSync } from "../testing";

/**
 * A `@catchError` whose answer has the same component throw again: it hands the error down, and what threw is
 * rendered with it. It answers a thousand times in one update, and then the error goes to the next handler above, or out.
 */
const ANSWERS_AT_MOST = 1_000;

abstract class Caught extends Component {
  @state n = 0;
  @state failed: unknown[] = [];
  told = 0;
  @catchError whenItBreaks(e: unknown) {
    this.told++;
    this.failed = [...this.failed, e];
  }
}

class Breaks extends Component<{ n: number; failed?: unknown }> {
  render() {
    if (this.props.n === 1) throw new Error("broken");
    return <i>fine</i>;
  }
}

class BreaksOnceShown extends Component<{ n: number; failed?: unknown }> {
  @mounted shown() {
    this.check();
  }
  @updated changed() {
    this.check();
  }
  private check() {
    if (this.props.n === 1) throw new Error("broken");
  }
  render() {
    return <i>fine</i>;
  }
}

let held: Caught;
let said: string[];
const page = document.createElement("div");

/** Mounts what is given and moves `n` to 1; answers with what came out of the update. */
function run(App: new (...args: ConstructorParameters<typeof Component>) => Component): string {
  bootstrap(<App />, page);
  try {
    held.n = 1;
    flushSync();
    return "nothing";
  } catch (e) {
    return (e as Error).message;
  }
}

/** The same where one error leaves the update and the rest of it runs after, where another may be thrown with no caller. */
async function runToTheEnd(App: Parameters<typeof run>[0]): Promise<string> {
  const later = () => {};
  const others = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", later);
  try {
    const out = run(App);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return out;
  } finally {
    process.removeListener("uncaughtException", later);
    for (const one of others) process.on("uncaughtException", one);
  }
}

describe("a caught error that repeats", () => {
  beforeEach(() => {
    resetDiagnostics();
    said = [];
    const record = (...args: unknown[]) => void said.push(args.map(String).join(" "));
    vi.spyOn(console, "error").mockImplementation(record);
    vi.spyOn(console, "warn").mockImplementation(record);
    vi.spyOn(console, "log").mockImplementation(record);
    document.body.appendChild(page);
  });
  afterEach(() => {
    unmount(page);
    vi.restoreAllMocks();
  });

  class HandsItDown extends Caught {
    render() {
      held = this;
      return <Breaks n={this.n} failed={this.failed} />;
    }
  }

  test("is told a thousand times, and then thrown", () => {
    expect(run(HandsItDown)).toBe("broken");
    expect(held.told).toBe(ANSWERS_AT_MOST);
  });

  test("goes to a boundary above, which shows its fallback", () => {
    class App extends Component {
      render() {
        return (
          <ErrorBoundary fallback={() => <b>sorry</b>}>
            <HandsItDown />
          </ErrorBoundary>
        );
      }
    }
    expect(run(App)).toBe("nothing");
    expect(held.told).toBe(ANSWERS_AT_MOST);
    expect(page.textContent).toBe("sorry");
  });

  test("the same where what threw is made anew each time", () => {
    class MakesItAnew extends Caught {
      render() {
        held = this;
        return <div>{this.n === 1 ? <Breaks key={this.failed.length} n={1} /> : null}</div>;
      }
    }
    expect(run(MakesItAnew)).toBe("broken");
    expect(held.told).toBe(ANSWERS_AT_MOST);
  });

  test("the same where it throws once shown", () => {
    class Shows extends Caught {
      render() {
        held = this;
        return <BreaksOnceShown n={this.n} failed={this.failed} />;
      }
    }
    expect(run(Shows)).toBe("broken");
    expect(held.told).toBe(ANSWERS_AT_MOST);
  });

  test("a handler that tries again a few times is not in the way of it", () => {
    class TriesAgain extends Caught {
      render() {
        held = this;
        return <Breaks n={this.n === 1 && this.failed.length < 5 ? 1 : 2} failed={this.failed} />;
      }
    }
    expect(run(TriesAgain)).toBe("nothing");
    expect(held.told).toBe(5);
    expect(page.textContent).toBe("fine");
  });

  test("thirty that each throw once are each told of, one build after another", () => {
    class Logs extends Caught {
      render() {
        held = this;
        return (
          <div title={String(this.failed.length)}>
            {Array.from({ length: 30 }, (_, i) => (
              <Breaks key={i} n={this.n} />
            ))}
          </div>
        );
      }
    }
    expect(run(Logs)).toBe("nothing");
    expect(held.told).toBe(30);
  });

  test("a handler that takes out each new one that throws gets to the end of them", () => {
    class Named extends Component<{ id: number }> {
      render(): never {
        throw this.props.id;
      }
    }
    class TakesOut extends Caught {
      render() {
        held = this;
        const ids = this.n === 0 ? [] : Array.from({ length: 30 }, (_, i) => i);
        return (
          <div>{ids.map((id) => (this.failed.includes(id) ? <i key={id}>.</i> : <Named key={id} id={id} />))}</div>
        );
      }
    }
    expect(run(TakesOut)).toBe("nothing");
    expect(held.told).toBe(30);
    expect(page.textContent).toBe(".".repeat(30));
  });

  test("thirty components that each throw on a state of their own are each told of", () => {
    const them: Alone[] = [];
    class Alone extends Component {
      @state n = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        them.push(this);
      }
      render() {
        if (this.n === 1) throw new Error("alone");
        return <i>fine</i>;
      }
    }
    class Holds extends Caught {
      render() {
        held = this;
        return (
          <div title={String(this.failed.length)}>
            {Array.from({ length: 30 }, (_, i) => (
              <Alone key={i} />
            ))}
          </div>
        );
      }
    }
    bootstrap(<Holds />, page);
    for (const one of them) one.n = 1;
    flushSync();
    expect(held.told).toBe(30);
  });

  test("ends where two are handed the error, and what throws out leaves the other waiting", async () => {
    class Two extends Caught {
      render() {
        held = this;
        return (
          <div>
            <Breaks n={this.n} failed={this.failed} />
            <Breaks n={this.n} failed={this.failed} />
          </div>
        );
      }
    }
    expect(await runToTheEnd(Two)).toBe("broken");
    expect(held.told).toBeLessThanOrEqual(3 * ANSWERS_AT_MOST);
  });

  test("the same where a component around it is made anew, and where it throws once shown", () => {
    class Around extends Component<{ children: unknown }> {
      render() {
        return <p>{this.props.children as null}</p>;
      }
    }
    class Wraps extends Caught {
      render() {
        held = this;
        return (
          <div>
            {this.n === 1 ? (
              <Around key={this.failed.length}>
                <Breaks n={1} />
              </Around>
            ) : null}
          </div>
        );
      }
    }
    expect(run(Wraps)).toBe("broken");
    expect(held.told).toBe(ANSWERS_AT_MOST);
    unmount(page);

    class ShowsAnew extends Caught {
      render() {
        held = this;
        return <div>{this.n === 1 ? <BreaksOnceShown key={this.failed.length} n={1} /> : null}</div>;
      }
    }
    expect(run(ShowsAnew)).toBe("broken");
    expect(held.told).toBe(ANSWERS_AT_MOST);
  });

  /** Fifty that stay on the page and throw once each, in a rebuild of their own. */
  class Card extends Component {
    static all: Card[] = [];
    @state n = 0;
    hasThrown = false;
    @mounted shown() {
      Card.all.push(this);
      if (held.n === 1) this.n = 1;
    }
    render() {
      if (this.n === 1 && !this.hasThrown) {
        this.hasThrown = true;
        throw new Error("card");
      }
      return <i>.</i>;
    }
  }

  test("many made after an error, which each throw once and stay, are each told of", () => {
    class Page extends Caught {
      @catchError override whenItBreaks() {
        this.told++;
      }
      render() {
        held = this;
        return (
          <div>
            {this.n === 1 ? <Breaks n={1} /> : null}
            {this.n === 1 ? Array.from({ length: 50 }, (_, i) => <Card key={i} />) : null}
          </div>
        );
      }
    }
    expect(run(Page)).toBe("nothing");
    expect(held.told).toBe(51);
    expect(said.filter((line) => line.includes("RMD009"))).toEqual([]);
  });

  test("an error in the first render counts for nothing in a later update", () => {
    class Page extends Caught {
      @catchError override whenItBreaks() {
        this.told++;
      }
      render() {
        held = this;
        return (
          <div>
            <Breaks n={1} />
            {Array.from({ length: 50 }, (_, i) => (
              <Card key={i} />
            ))}
          </div>
        );
      }
    }
    Card.all = [];
    bootstrap(<Page />, page);
    const { told } = held;
    for (const card of Card.all) card.n = 1;
    flushSync();
    expect(held.told - told).toBe(50);
  });

  test("three that are made anew each time end as one does", async () => {
    class Three extends Caught {
      render() {
        held = this;
        const round = this.failed.length;
        return <div>{this.n === 1 ? [0, 1, 2].map((i) => <BreaksOnceShown key={`${round}-${i}`} n={1} />) : null}</div>;
      }
    }
    expect(await runToTheEnd(Three)).toBe("broken");
    expect(held.told).toBeLessThanOrEqual(3 * ANSWERS_AT_MOST);
  });

  test("an error of its own is told of, however many sources it went through", () => {
    let isOwnThrown = false;
    class Source extends Component<{ at: number }> {
      render() {
        if (this.props.at < 12) throw new Error("no such source");
        return <i>{this.props.at}</i>;
      }
    }
    class Player extends Caught {
      @updated play() {
        if (this.failed.length === 12 && !isOwnThrown) {
          isOwnThrown = true;
          throw new Error("cannot play");
        }
      }
      render() {
        held = this;
        const at = Math.min(this.failed.length, 12);
        return <div>{this.n === 1 ? <Source key={at} at={at} /> : null}</div>;
      }
    }
    expect(run(Player)).toBe("nothing");
    expect(isOwnThrown).toBe(true);
    expect(held.told).toBe(13);
  });

  test("a handler that goes on to the next source gets to the one that works", () => {
    class Source extends Component<{ at: number }> {
      render() {
        if (this.props.at < 12) throw new Error("no such source");
        return <i>{this.props.at}</i>;
      }
    }
    class Player extends Caught {
      render() {
        held = this;
        return <div>{this.n === 1 ? <Source key={this.failed.length} at={this.failed.length} /> : null}</div>;
      }
    }
    expect(run(Player)).toBe("nothing");
    expect(page.textContent).toBe("12");
  });

  test("and where the next source is handed to the one that is there", () => {
    class Source extends Component<{ at: number }> {
      render() {
        if (this.props.at < 12) throw new Error("no such source");
        return <i>{this.props.at}</i>;
      }
    }
    class Player extends Caught {
      render() {
        held = this;
        return <div>{this.n === 0 ? null : <Source at={this.failed.length} />}</div>;
      }
    }
    expect(run(Player)).toBe("nothing");
    expect(page.textContent).toBe("12");
  });

  test("a handler that takes out each card that fails gets through a hundred and fifty of them", () => {
    const out = new Set<number>();
    class Fails extends Component<{ id: number }> {
      @state n = 0;
      @mounted shown() {
        cards.push(this);
      }
      render() {
        if (this.n === 1) throw this.props.id;
        return <i>.</i>;
      }
    }
    const cards: Fails[] = [];
    class Page extends Component {
      @state failed = 0;
      @catchError whenItBreaks(e: unknown) {
        out.add(e as number);
        this.failed++;
      }
      render() {
        return (
          <div>{Array.from({ length: 150 }, (_, i) => (out.has(i) ? <b key={i}>x</b> : <Fails key={i} id={i} />))}</div>
        );
      }
    }
    bootstrap(<Page />, page);
    for (const card of cards) card.n = 1;
    flushSync();
    expect(page.textContent).toBe("x".repeat(150));
    expect(said.filter((line) => line.includes("RMD009"))).toEqual([]);
  });

  test("a handler above that only notes the error is never passed over", () => {
    let noted = 0;
    class Three extends Caught {
      render() {
        held = this;
        return (
          <div>
            {[0, 1, 2].map((i) => (
              <Breaks key={i} n={this.n} failed={this.failed} />
            ))}
          </div>
        );
      }
    }
    class Notes extends Component {
      @catchError note() {
        noted++;
      }
      render() {
        return <Three />;
      }
    }
    expect(run(Notes)).toBe("nothing");
    expect(noted).toBeGreaterThan(0);
  });

  test("two that both hand it down are each asked, and then it is thrown", () => {
    let above = 0;
    class Above extends Component {
      @state failed = 0;
      @catchError whenItBreaks() {
        above++;
        this.failed++;
      }
      render() {
        return <Below failed={this.failed} />;
      }
    }
    class Below extends Component<{ failed: number }> {
      @state n = 0;
      @state mine = 0;
      told = 0;
      @catchError whenItBreaks() {
        this.told++;
        this.mine++;
      }
      render() {
        held = this as unknown as Caught;
        return <div>{this.n === 1 ? <Breaks key={`${this.mine}-${this.props.failed}`} n={1} /> : null}</div>;
      }
    }
    expect(run(Above)).toBe("broken");
    expect([held.told, above]).toEqual([ANSWERS_AT_MOST, ANSWERS_AT_MOST]);
  });

  test("a loop of another kind is still named, where each round has a boundary of its own", () => {
    let rounds = 0;
    class Loops extends Component {
      @state n = 0;
      @updated again() {
        rounds++;
        if (rounds < 500) this.n++;
      }
      render() {
        held = this as unknown as Caught;
        return (
          <ErrorBoundary key={this.n} fallback={() => <b>sorry</b>}>
            <BreaksOnceShown n={this.n === 0 ? 0 : 1} />
          </ErrorBoundary>
        );
      }
    }
    expect(run(Loops)).toBe("nothing");
    expect(rounds).toBeLessThan(60);
    expect(said.filter((line) => line.includes("RMD009") && line.includes("<Loops />"))).toHaveLength(1);
  });

  test("and where the handler in each round tries a few times first", () => {
    let rounds = 0;
    class Failed extends Component<{ onFail: () => void }> {
      @mounted shown() {
        this.props.onFail();
      }
      render() {
        return <b>failed</b>;
      }
    }
    class Retry extends Component<{ onFail: () => void }> {
      @state tries = 0;
      @catchError again() {
        this.tries++;
      }
      render() {
        return (
          <p>{this.tries < 3 ? <BreaksOnceShown key={this.tries} n={1} /> : <Failed onFail={this.props.onFail} />}</p>
        );
      }
    }
    class Loops extends Component {
      @state n = 0;
      retry() {
        if (++rounds < 500) this.n++;
      }
      render() {
        held = this as unknown as Caught;
        return <div>{this.n > 0 ? <Retry key={this.n} onFail={this.retry} /> : null}</div>;
      }
    }
    expect(run(Loops)).toBe("nothing");
    expect(rounds).toBeLessThan(60);
    expect(said.filter((line) => line.includes("RMD009") && line.includes("<Loops />"))).toHaveLength(1);
  });

  test("a loop below a handler ends as well, once the handler is no longer asked", async () => {
    let rounds = 0;
    class Loops extends Caught {
      @updated again() {
        // The cap is for the test alone: nothing may get near it.
        if (++rounds < 20_000) this.n++;
      }
      render() {
        held = this;
        return <div>{this.n > 0 ? <Breaks n={1} failed={this.n} /> : null}</div>;
      }
    }
    expect(await runToTheEnd(Loops)).toBe("broken");
    expect(rounds).toBeLessThan(2 * ANSWERS_AT_MOST);
    // Named by the handler that was passed over; a code is said once for a component.
    expect(said.filter((line) => line.includes("RMD009") && line.includes("<Loops />"))).toHaveLength(1);
  });

  test("an answer counts where the handler's component waits for a render already", () => {
    class Tries extends Component<{ n: number; failed: unknown; onTry: () => void }> {
      @updated changed() {
        if (this.props.n !== 1) return;
        this.props.onTry();
        throw new Error("broken");
      }
      render() {
        return <i>fine</i>;
      }
    }
    class Asks extends Caught {
      @state tries = 0;
      tried() {
        this.tries++;
      }
      render() {
        held = this;
        return <Tries n={this.n} failed={this.failed} onTry={this.tried} />;
      }
    }
    class App extends Component {
      render() {
        return (
          <ErrorBoundary fallback={() => <b>sorry</b>}>
            <Asks />
          </ErrorBoundary>
        );
      }
    }
    expect(run(App)).toBe("nothing");
    expect(page.textContent).toBe("sorry");
    expect(held.told).toBe(ANSWERS_AT_MOST);
  });

  test("more than a thousand that throw in one render are each told of", () => {
    let noted = 0;
    class Many extends Component {
      @state n = 0;
      @state failed = 0;
      @catchError whenItBreaks() {
        noted++;
        this.failed++;
      }
      render() {
        held = this as unknown as Caught;
        return (
          <div>
            {this.n === 1 && this.failed === 0
              ? Array.from({ length: 1_200 }, (_, i) => <BreaksOnceShown key={i} n={1} />)
              : "calm"}
          </div>
        );
      }
    }
    expect(run(Many)).toBe("nothing");
    expect(noted).toBe(1_200);
    expect(page.textContent).toBe("calm");
  });

  test("the next update starts from nothing", () => {
    class Logs extends Caught {
      @catchError override whenItBreaks() {
        this.told++;
      }
      render() {
        held = this;
        return <Breaks n={this.n > 0 ? 1 : 0} failed={this.n} />;
      }
    }
    expect(run(Logs)).toBe("nothing");
    for (let n = 2; n <= 25; n++) {
      held.n = n;
      flushSync();
    }
    expect(held.told).toBe(25);
  });

  test("says which handler was passed over, and why", () => {
    run(HandsItDown);
    const report = said.filter((line) => line.includes("RMD009"));
    expect(report).toHaveLength(1);
    expect(report[0]).toContain("<HandsItDown />");
    expect(report[0]).toContain("<Breaks />");
  });
});
