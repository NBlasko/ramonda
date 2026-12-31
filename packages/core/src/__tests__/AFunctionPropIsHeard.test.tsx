import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  Component,
  ErrorBoundary,
  Hook,
  catchError,
  compute,
  createContext,
  list,
  memoized,
  mounted,
  state,
  updated as onUpdated,
  type RamondaNode,
} from "../index";
import { attach, detach } from "../helpers/constants";
import { State } from "../reactivity/State";
import { renderToString } from "../hydration/ssr";
import { getDOM } from "../test/setup";

/**
 * A component that calls a function it was given reads what that function reads. A method handed as a prop is the
 * same function on every render, so nothing but those reads can say that the page has to change.
 */
type Row = (id: number) => RamondaNode;

let renders = 0;
beforeEach(() => {
  renders = 0;
});

class Table extends Component<{ row: Row; other?: number }> {
  render() {
    renders++;
    return <div>{this.props.row(1)}</div>;
  }
}

describe("what a function prop reads is heard by the component that calls it", () => {
  test("the parent's state, each time it changes", async () => {
    class App extends Component {
      @state n = 0;
      row() {
        return <p>{this.n}</p>;
      }
      render() {
        return <Table row={this.row} />;
      }
    }
    const { instance, container, settle } = await getDOM<App>(<App />);
    expect(container.textContent).toBe("0");
    for (const n of [7, 8, 9]) {
      instance.n = n;
      await settle();
      expect(container.textContent).toBe(String(n));
    }
    expect(renders).toBe(4);
  });

  test("the parent's props", async () => {
    class Middle extends Component<{ label: string }> {
      row() {
        return <p>{this.props.label}</p>;
      }
      render() {
        return <Table row={this.row} />;
      }
    }
    class App extends Component {
      @state label = "a";
      render() {
        return <Middle label={this.label} />;
      }
    }
    const { instance, container, settle } = await getDOM<App>(<App />);
    instance.label = "b";
    await settle();
    expect(container.textContent).toBe("b");
  });

  test("a @compute of the parent's, and a method built by @memoized", async () => {
    class App extends Component {
      @state n = 1;
      @compute get twice() {
        return this.n * 2;
      }
      @memoized word(end: string) {
        const n = this.n;
        return () => `${n}${end}`;
      }
      row() {
        return (
          <p>
            {this.twice} {this.word("!")()}
          </p>
        );
      }
      render() {
        return <Table row={this.row} />;
      }
    }
    const { instance, container, settle } = await getDOM<App>(<App />);
    instance.n = 4;
    await settle();
    expect(container.textContent).toBe("8 4!");
    instance.n = 5;
    await settle();
    expect(container.textContent).toBe("10 5!");
  });

  test("a context and a hook the parent uses", async () => {
    const [Provider, Consumer] = createContext({ theme: "light" });
    class Count extends Hook {
      @state n = 0;
    }
    let count: Count | undefined;
    class Middle extends Component {
      where = this.use(Consumer);
      count = this.use(Count);
      row() {
        count = this.count;
        return (
          <p>
            {this.where.theme} {this.count.n}
          </p>
        );
      }
      render() {
        return <Table row={this.row} />;
      }
    }
    class App extends Component {
      @state theme = "light";
      given = this.use(Provider, () => ({ theme: this.theme }));
      render() {
        return <Middle />;
      }
    }
    const { instance, container, settle } = await getDOM<App>(<App />);
    instance.theme = "dark";
    await settle();
    expect(container.textContent).toBe("dark 0");
    (count as Count).n = 3;
    await settle();
    expect(container.textContent).toBe("dark 3");
  });

  test("through two components that hand it on", async () => {
    class Outer extends Component<{ row: Row }> {
      render() {
        return <Table row={this.props.row} />;
      }
    }
    class App extends Component {
      @state n = 0;
      row() {
        return <p>{this.n}</p>;
      }
      render() {
        return <Outer row={this.row} />;
      }
    }
    const { instance, container, settle } = await getDOM<App>(<App />);
    instance.n = 2;
    await settle();
    expect(container.textContent).toBe("2");
  });

  test("the fallback of an ErrorBoundary", async () => {
    class Broken extends Component {
      render(): RamondaNode {
        throw new Error("no");
      }
    }
    class App extends Component {
      @state n = 0;
      broke() {
        return <p>{this.n}</p>;
      }
      render() {
        return (
          <ErrorBoundary fallback={this.broke}>
            <Broken />
          </ErrorBoundary>
        );
      }
    }
    const { instance, container, settle } = await getDOM<App>(<App />);
    instance.n = 2;
    await settle();
    expect(container.textContent).toBe("2");
  });
});

describe("where it is not the render that calls it", () => {
  class App extends Component<{ Tag: any }> {
    @state n = 0;
    count() {
      return this.n;
    }
    render() {
      const { Tag } = this.props;
      return <Tag count={this.count} />;
    }
  }

  test("the props of a hook", async () => {
    class Twice extends Hook<{ n: number }> {
      get value() {
        return this.props.n * 2;
      }
    }
    class Total extends Component<{ count: () => number }> {
      twice = this.use(Twice, () => ({ n: this.props.count() }));
      render() {
        return <p>{this.twice.value}</p>;
      }
    }
    const { instance, container, settle } = await getDOM<App>(<App Tag={Total} />);
    instance.n = 4;
    await settle();
    expect(container.textContent).toBe("8");
  });

  test("the props of a hook, which threw and then could be read again", async () => {
    class Show extends Hook<{ n: number }> {
      get value() {
        return this.props.n;
      }
    }
    let total: Total | undefined;
    class Total extends Component<{ count: () => number }> {
      @state own = "a";
      shown = this.use(Show, () => ({ n: this.props.count() }));
      render() {
        total = this;
        return (
          <p>
            {this.shown.value}
            {this.own}
          </p>
        );
      }
    }
    class Throwing extends Component {
      @state n = 0;
      count() {
        if (this.n === 1) throw new Error("one");
        return this.n;
      }
      render() {
        return <Total count={this.count} />;
      }
    }
    const { instance, container, settle } = await getDOM<Throwing>(<Throwing />);
    instance.n = 1;
    expect(() => settle()).toThrow("one");
    instance.n = 2;
    await settle();
    expect(container.textContent).toBe("2a");
    (total as Total).own = "b";
    await settle();
    expect(container.textContent).toBe("2b");
  });
});

test("on a server, where what the parent waited for came after the first render", async () => {
  class App extends Component {
    @state n = 0;
    @mounted async load() {
      await Promise.resolve();
      this.n = 7;
    }
    row() {
      return <p>{this.n}</p>;
    }
    render() {
      return <Table row={this.row} />;
    }
  }
  expect(await renderToString(<App />)).toContain("<p>7</p>");
});

describe("only what the last render read is heard", () => {
  test("a read not made again wakes nobody, and one made again does", async () => {
    class App extends Component {
      @state isOn = true;
      @state n = 0;
      row() {
        return <p>{this.isOn ? this.n : "off"}</p>;
      }
      render() {
        return <Table row={this.row} />;
      }
    }
    const { instance, container, settle } = await getDOM<App>(<App />);
    instance.isOn = false;
    await settle();
    expect(renders).toBe(2);
    instance.n = 1;
    await settle();
    expect(renders).toBe(2);
    instance.isOn = true;
    await settle();
    expect(container.textContent).toBe("1");
    instance.n = 2;
    await settle();
    expect(container.textContent).toBe("2");
  });

  test("one write renders the component once, also where the parent hands it new props", async () => {
    class App extends Component {
      @state n = 0;
      row() {
        return <p>{this.n}</p>;
      }
      render() {
        return <Table row={this.row} other={this.n} />;
      }
    }
    const { instance, container, settle } = await getDOM<App>(<App />);
    instance.n = 1;
    await settle();
    expect(container.textContent).toBe("1");
    expect(renders).toBe(2);
  });

  describe("a function that writes while something renders does not have it render without end", () => {
    class App extends Component<{ show: (app: App) => RamondaNode }> {
      @state calls = 0;
      row() {
        this.calls++;
        return <p>{this.calls}</p>;
      }
      read() {
        return this.calls;
      }
      render() {
        return this.props.show(this);
      }
    }
    class Doubled extends Hook<{ n: number }> {}
    class ByAHook extends Component<{ row: Row; read: () => number }> {
      doubled = this.use(Doubled, () => ({ n: this.props.read() }));
      render() {
        renders++;
        return this.props.row(1);
      }
    }

    test.each<[string, (app: App) => RamondaNode, number]>([
      ["in one component", (app) => <Table row={app.row} />, 1],
      ["in two that share it", (app) => [<Table row={app.row} />, <Table row={app.row} />], 2],
      ["beside a hook's props that read it", (app) => <ByAHook row={app.row} read={app.read} />, 1],
    ])("%s", async (_, show, tags) => {
      const { instance, settle } = await getDOM<App>(<App show={show} />);
      await settle();
      expect(renders).toBe(tags);
      instance.calls = 10;
      await settle();
      expect(renders).toBe(tags * 2);
    });
  });

  describe("a function that writes what it reads, where two call it, does not have each render the other", () => {
    class Id extends Hook<{ id: unknown }> {
      get id() {
        return this.props.id;
      }
    }
    let built = 0;
    class InHookProps extends Component<{ row: Row }> {
      hook = this.use(Id, () => ({ id: this.props.row(1) }));
      render() {
        built++;
        return <b>{this.hook.id as string}</b>;
      }
    }
    class InARow extends Component<{ row: Row }> {
      render() {
        built++;
        return (
          <ul>
            {list([{ id: 1 }], (one) => (
              <li key={one.id}>{this.props.row(one.id)}</li>
            ))}
          </ul>
        );
      }
    }
    class InRender extends Component<{ row: Row }> {
      render() {
        built++;
        return <b>{this.props.row(1)}</b>;
      }
    }

    test.each<[string, any, any]>([
      ["both in a hook's props", InHookProps, InHookProps],
      ["in a render and in a row", InRender, InARow],
      ["in a hook's props and in a row", InHookProps, InARow],
    ])("%s", async (_, First, Second) => {
      built = 0;
      class App extends Component {
        @state n = 0;
        next() {
          return built > 30 ? 0 : ++this.n;
        }
        render() {
          return [<First row={this.next} />, <Second row={this.next} />];
        }
      }
      const { settle } = await getDOM<App>(<App />);
      for (let again = 0; again < 5; again++) await settle();
      expect(built).toBeLessThanOrEqual(6);
    });
  });

  describe("a parent that catches an error, and writes what its function reads", () => {
    let told = 0;
    let updated: (() => void) | undefined;
    beforeEach(() => {
      told = 0;
      updated = undefined;
    });
    class Broken extends Component {
      render(): RamondaNode {
        throw new Error("broken");
      }
    }
    class Watched extends Component<{ row: Row }> {
      @onUpdated after() {
        updated?.();
      }
      render() {
        return <div>{this.props.row(1)}</div>;
      }
    }
    abstract class Catches extends Component<{ Tag?: any }> {
      @state n = 0;
      @state error: unknown = undefined;
      @catchError caught(error: unknown) {
        told++;
        this.error = error;
      }
      abstract row(): RamondaNode;
      render(): RamondaNode {
        const Tag = this.props.Tag ?? Table;
        return <Tag row={this.row} />;
      }
    }

    test.each<[string, boolean]>([
      ["at once", false],
      ["later", true],
    ])("is told once of one that throws, where it writes %s", async (_, isLater) => {
      class App extends Component {
        @state n = 0;
        @state error: unknown = undefined;
        @catchError async caught(error: unknown) {
          told++;
          if (isLater) await Promise.resolve();
          // Stops what would go on without end, which the count then shows.
          if (told < 20) this.error = error;
        }
        row() {
          if (this.n === 1) throw new Error(`one ${typeof this.error}`);
          return <p>{this.n}</p>;
        }
        render() {
          return <Table row={this.row} />;
        }
      }
      const { instance, settle } = await getDOM<App>(<App />);
      instance.n = 1;
      for (let again = 0; again < 30; again++) await settle();
      expect(told).toBe(1);
      expect(instance.error).toBeInstanceOf(Error);
    });

    test("is told once of one whose child cannot be built, and of one whose @updated throws", async () => {
      class App extends Catches {
        @state isBroken = false;
        row() {
          return (
            <p title={String(this.error)}>
              {this.n}
              {this.isBroken ? <Broken /> : null}
            </p>
          );
        }
      }
      const first = await getDOM<App>(<App Tag={Watched} />);
      first.instance.isBroken = true;
      await first.settle();
      expect(told).toBe(1);

      told = 0;
      const second = await getDOM<App>(<App Tag={Watched} />);
      updated = () => {
        throw new Error("after");
      };
      second.instance.n = 2;
      await second.settle();
      expect(told).toBe(1);
      expect(second.container.textContent).toBe("2");
    });

    test("one that threw hears again once it has rendered for a reason of its own", async () => {
      class App extends Catches {
        @state other = 0;
        row() {
          if (this.n === 1) throw new Error("one");
          return `${this.n} ${this.error === undefined ? "" : "failed"}`;
        }
        override render() {
          return <Named row={this.row} name={this.other} />;
        }
      }
      class Named extends Component<{ row: Row; name: number }> {
        render() {
          return (
            <p>
              {this.props.name} {this.props.row(1)}
            </p>
          );
        }
      }
      const { instance, container, settle } = await getDOM<App>(<App />);
      instance.n = 1;
      await settle();
      instance.n = 2;
      instance.other = 1;
      await settle();
      expect(container.textContent).toBe("1 2 failed");
      instance.n = 3;
      await settle();
      expect(container.textContent).toBe("1 3 failed");
    });

    test("two that share a function that throws do not have each other try without end, and a third is right", async () => {
      class Third extends Component<{ row: Row }> {
        render() {
          return <u>{this.props.row(1)}</u>;
        }
      }
      let thrown = 0;
      class App extends Catches {
        row() {
          const said = String(this.error);
          if (this.n === 1) throw new Error(`${said.length} ${++thrown}`);
          return said;
        }
        said() {
          return (this.error as Error | undefined)?.message;
        }
        override render() {
          return [<Table row={this.row} />, <Table row={this.row} />, <Third row={this.said} />];
        }
      }
      const { instance, container, settle } = await getDOM<App>(<App />);
      instance.n = 1;
      await settle();
      expect(told).toBe(2);
      expect(container.querySelector("u")?.textContent).toBe((instance.error as Error).message);
    });

    test("one whose error is noted and passed on to nobody is not tried for ever", async () => {
      class App extends Component {
        @state n = 0;
        @state error: unknown = undefined;
        @catchError caught(error: unknown) {
          told++;
          if (told > 20) return true;
          this.error = error;
          return false;
        }
        row() {
          if (this.n === 1) throw new Error(`one ${typeof this.error}`);
          return <p>{this.n}</p>;
        }
        render() {
          return [<Table row={this.row} />, <Table row={this.row} />];
        }
      }
      const { instance, settle } = await getDOM<App>(<App />);
      instance.n = 1;
      for (let again = 0; again < 30; again++) {
        try {
          await settle();
        } catch {
          // Nobody took it: it is thrown to whoever drains.
        }
      }
      expect(told).toBe(2);
    });
  });

  test("a component that catches what its own hook's props threw is told once, and goes on", async () => {
    const told: string[] = [];
    class Show extends Hook<{ n: number }> {}
    class Own extends Component {
      @state n = 0;
      @state error = "";
      shown = this.use(Show, () => {
        if (this.n === 1) throw new Error("one");
        return { n: this.n };
      });
      @catchError caught(error: unknown) {
        told.push((error as Error).message);
        this.error = (error as Error).message;
      }
      render() {
        return (
          <p>
            {this.n}
            {this.error}
          </p>
        );
      }
    }
    const { instance, container, settle } = await getDOM<Own>(<Own />);
    instance.n = 1;
    await settle();
    expect(told).toEqual(["one"]);
    instance.n = 2;
    await settle();
    expect(container.textContent).toBe("2one");
  });

  test("a render that threw is tried again when what it read changes", async () => {
    class App extends Component {
      @state n = 0;
      row() {
        if (this.n === 1) throw new Error("one");
        return <p>{this.n}</p>;
      }
      render() {
        return <Table row={this.row} />;
      }
    }
    const { instance, container, settle } = await getDOM<App>(<App />);
    instance.n = 1;
    expect(() => settle()).toThrow("one");
    instance.n = 2;
    await settle();
    expect(container.textContent).toBe("2");
  });

  /** Who a signal has to tell, counted as they come and go. */
  let heard: Set<unknown>;
  const [on, off] = [State.prototype[attach], State.prototype[detach]];
  beforeEach(() => {
    heard = new Set();
    State.prototype[attach] = function (listener) {
      heard.add(listener.id);
      on.call(this, listener);
    };
    State.prototype[detach] = function (id) {
      heard.delete(id);
      off.call(this, id);
    };
  });
  afterEach(() => {
    State.prototype[attach] = on;
    State.prototype[detach] = off;
  });

  test("a component that is gone is let go of", async () => {
    class App extends Component {
      @state isThere = true;
      @state n = 0;
      row() {
        return <p>{this.n}</p>;
      }
      render() {
        return this.isThere ? <Table row={this.row} /> : null;
      }
    }
    const { instance, settle } = await getDOM<App>(<App />);
    expect(heard.size).toBe(1);
    instance.isThere = false;
    await settle();
    expect(heard.size).toBe(0);
  });

  test("a component that reads its own, or its context, listens to nothing more", async () => {
    const [Provider, Consumer] = createContext({ theme: "light" });
    class Own extends Component<{ given: number }> {
      where = this.use(Consumer);
      @state n = 0;
      @compute get twice() {
        return this.n * 2;
      }
      render() {
        return (
          <p>
            {this.n} {this.props.given} {this.where.theme}
          </p>
        );
      }
    }
    class App extends Component {
      given = this.use(Provider, () => ({ theme: "dark" }));
      rows = [{ id: 1 }];
      row(row: { id: number }) {
        return <Own key={row.id} given={1} />;
      }
      render() {
        return <div>{list(this.rows, this.row)}</div>;
      }
    }
    await getDOM<App>(<App />);
    // The context's own subscription, which was there before.
    expect(heard.size).toBe(1);
  });
});
