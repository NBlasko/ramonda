import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { getDOM, getDOMOnServer, servedMarkup } from "../test/setup";
import { State } from "../reactivity/State";
import { Component, state, createRef, destroyed, catchError, mounted, bootstrap, unmount, Select } from "../index";
import { flushSync } from "../testing";
import { list } from "../base/list";
import { deferHydration, updated } from "../base/decorators";
import { COMPILED } from "../test/compiled";
import type { RefTarget } from "../base/Ref";
import { REF_SYM } from "../helpers/constants";
import { renderToString } from "../hydration/ssr";
import { hydrateRoot } from "../hydration/hydrate";
import { Portal } from "../base/Portal";
import { currentCommit, queueAfterCommit } from "../core/commit";
import { rerenderRoot } from "../testing";

/**
 * An element whose `ref` prop goes away.
 *
 * `ref` is not a DOM attribute, so it is never among the PREVIOUS attributes the
 * diff reads back off the node — and the attach loop only walks the keys present
 * in the NEXT ones. A disappearing `ref` is therefore invisible to both loops, and
 * the element kept holding the handle: a stale strong reference from the node to a
 * ref nothing points at, and a `current` still aimed at an element the JSX no
 * longer connects it to.
 *
 * A component's ref has behaved correctly since it was unified across create,
 * update and adopt. This is the same rule on the element side.
 *
 * The thing NOT to break while fixing it: two elements sharing one ref, when the
 * one holding it goes away, hand it to the other. Releasing is about the ref
 * DISAPPEARING from the JSX, not about the handle being unchanged.
 */
describe("an element's ref, when the JSX stops giving it one", () => {
  beforeEach(() => vi.spyOn(console, "log").mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  const holds = (node: Element | null) => (node as unknown as { [REF_SYM]?: unknown })?.[REF_SYM] !== undefined;

  test("moving it to another element releases the first", async () => {
    const ref = createRef<HTMLElement>();

    class App extends Component {
      @state onFirst = true;

      render() {
        return (
          <div>
            <div>
              <p id="a" ref={this.onFirst ? ref : undefined} />
              <span id="b" ref={this.onFirst ? undefined : ref} />
            </div>
          </div>
        );
      }
    }

    const app = await getDOM<App>(<App />);
    await app.settle();

    const a = app.container.querySelector("#a");
    const b = app.container.querySelector("#b");
    expect(ref.current).toBe(a);
    expect(holds(a)).toBe(true);
    expect(holds(b)).toBe(false);

    app.instance.onFirst = false;
    await app.settle();

    expect(ref.current).toBe(b);
    expect(holds(b)).toBe(true);
    // The one that lost it must not still be holding the handle.
    expect(holds(a)).toBe(false);
  });

  test("removing it with nobody to take it clears the ref", async () => {
    const ref = createRef<HTMLElement>();

    class App extends Component {
      @state keep = true;

      render() {
        return (
          <div>
            <p id="a" ref={this.keep ? ref : undefined} />
          </div>
        );
      }
    }

    const app = await getDOM<App>(<App />);
    await app.settle();

    const a = app.container.querySelector("#a");
    expect(ref.current).toBe(a);

    app.instance.keep = false;
    await app.settle();

    // The element is still on the page; the JSX simply stopped connecting it.
    expect(app.container.querySelector("#a")).toBe(a);
    expect(holds(a)).toBe(false);
    expect(ref.current).toBe(null);
  });

  test("swapping one ref for another releases the old handle", async () => {
    const first = createRef<HTMLElement>();
    const second = createRef<HTMLElement>();

    class App extends Component {
      @state useFirst = true;

      render() {
        return (
          <div>
            <p id="a" ref={this.useFirst ? first : second} />
          </div>
        );
      }
    }

    const app = await getDOM<App>(<App />);
    await app.settle();
    const a = app.container.querySelector("#a");
    expect(first.current).toBe(a);

    app.instance.useFirst = false;
    await app.settle();

    expect(second.current).toBe(a);
    expect(first.current).toBe(null);
    expect(holds(a)).toBe(true);
  });

  test("two elements sharing one ref still fall back to the survivor", async () => {
    /**
     * The behaviour the fix must not cost. Both claim it; the last one written
     * wins. When the second goes away, the first gets it back.
     */
    const ref = createRef<HTMLElement>();

    class App extends Component {
      @state both = true;

      render() {
        return (
          <div>
            <div>
              <p id="a" ref={ref} />
              {this.both ? <span id="b" ref={ref} /> : null}
            </div>
          </div>
        );
      }
    }

    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(ref.current).toBe(app.container.querySelector("#b"));

    app.instance.both = false;
    await app.settle();

    expect(ref.current).toBe(app.container.querySelector("#a"));
  });
});

/**
 * One ref on several elements: `current` holds the one that took it last, and when that one lets go of it —
 * taken out, or given another ref — the ref goes at once to the one that took it last of those still holding
 * it, wherever that is, and its callback is told. An update that leaves each element holding what it held
 * hands the ref nothing.
 */
describe("one ref on several elements", () => {
  /** A ref whose callback writes down what it is handed: an element's text, or `null`. */
  function watched() {
    const told: (string | null)[] = [];
    const ref = createRef<HTMLElement>((node) => {
      told.push(node === null ? null : (node.textContent ?? ""));
    });
    return { ref, told };
  }

  test("goes to an element in another component when the one holding it is taken out", async () => {
    const { ref, told } = watched();
    let toggle: () => void = () => {};
    class Other extends Component {
      @state shown = true;
      self = (toggle = () => (this.shown = !this.shown));
      render() {
        return this.shown ? <b ref={ref}>other</b> : <i />;
      }
    }
    class App extends Component {
      render() {
        return (
          <div>
            <p ref={ref}>kept</p>
            <Other />
          </div>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(ref.current?.textContent).toBe("other");

    // `App` does not render: only the component that took the `<b>` out does.
    toggle();
    await app.settle();
    expect(ref.current).toBe(app.container.querySelector("p"));
    expect(told).toEqual(["kept", "other", "kept"]);

    // Taken again, and let go of again.
    toggle();
    await app.settle();
    toggle();
    await app.settle();
    expect(told).toEqual(["kept", "other", "kept", "other", "kept"]);
  });

  test("goes to an element in another component on a page adopted from the server", async () => {
    const { ref, told } = watched();
    let toggle: () => void = () => {};
    class Other extends Component {
      @state shown = true;
      self = (toggle = () => (this.shown = !this.shown));
      render() {
        return this.shown ? <b ref={ref}>other</b> : <i />;
      }
    }
    class App extends Component {
      render() {
        return (
          <div>
            <p ref={ref}>kept</p>
            <Other />
          </div>
        );
      }
    }
    const html = await renderToString(<App />);
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    told.length = 0;
    hydrateRoot(<App />, container);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ref.current).toBe(container.querySelector("b"));
    toggle();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ref.current).toBe(container.querySelector("p"));
    expect(told).toEqual(["kept", "other", "kept"]);
    container.remove();
  });

  test("goes to the one that took it last of those left", async () => {
    const { ref, told } = watched();
    class App extends Component {
      @state shown = 3;
      render() {
        return (
          <div>
            <p ref={ref}>a</p>
            {this.shown > 1 ? <p ref={ref}>b</p> : null}
            {this.shown > 2 ? <p ref={ref}>c</p> : null}
          </div>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(told).toEqual(["a", "b", "c"]);
    app.instance.shown = 2;
    await app.settle();
    expect(told).toEqual(["a", "b", "c", "b"]);
    app.instance.shown = 1;
    await app.settle();
    expect(told).toEqual(["a", "b", "c", "b", "a"]);
    expect(ref.current?.textContent).toBe("a");
  });

  test("is handed nothing by an update that leaves each element holding it", async () => {
    const { ref, told } = watched();
    class App extends Component {
      @state n = 0;
      render() {
        return (
          <ul data-n={String(this.n)}>
            <li ref={ref}>a</li>
            <li ref={ref}>b{String(this.n)}</li>
          </ul>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(told).toEqual(["a", "b0"]);
    app.instance.n = 1;
    await app.settle();
    app.instance.n = 2;
    await app.settle();
    expect(told).toEqual(["a", "b0"]);
    expect(ref.current?.textContent).toBe("b2");
  });

  test("taken out with the element around it that holds it too, goes past both", async () => {
    const { ref, told } = watched();
    class App extends Component {
      @state shown = true;
      render() {
        return (
          <main>
            <p ref={ref}>kept</p>
            {this.shown ? (
              <section ref={ref}>
                <b ref={ref}>inner</b>
              </section>
            ) : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(ref.current?.textContent).toBe("inner");
    const before = told.length;
    app.instance.shown = false;
    await app.settle();
    // Handed once, to the element that stays — never to the `<section>` on its way out.
    expect(told.slice(before)).toEqual(["kept"]);
    expect(ref.current).toBe(app.container.querySelector("p"));
  });

  test("given another ref by the element holding it, goes to the element left holding it", async () => {
    const { ref, told } = watched();
    const other = createRef<HTMLElement>();
    class App extends Component {
      @state moved = false;
      render() {
        return (
          <div>
            <p ref={ref}>a</p>
            <p ref={this.moved ? other : ref}>b</p>
          </div>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.moved = true;
    await app.settle();
    expect(told).toEqual(["a", "b", "a"]);
    expect(other.current?.textContent).toBe("b");
    expect(ref.current?.textContent).toBe("a");
  });

  test("ends `null` once no element holds it", async () => {
    const { ref, told } = watched();
    class App extends Component {
      @state shown = true;
      render() {
        return (
          <div>
            {this.shown ? <p ref={ref}>a</p> : null}
            {this.shown ? <p ref={ref}>b</p> : null}
          </div>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = false;
    await app.settle();
    expect(ref.current).toBe(null);
    expect(told[told.length - 1]).toBe(null);
    expect(told.filter((name) => name === null)).toHaveLength(1);
  });
});

describe("a ref let go of in a commit that takes out several elements", () => {
  test("is never handed an element taken out with the one that held it", async () => {
    const told: (string | null)[] = [];
    const ref = createRef<HTMLElement>((node) => {
      told.push(node === null ? null : node.nodeName);
    });
    // The two elements stand side by side in one component's own run of nodes, with no element around them.
    class Pass extends Component<{ children?: unknown }> {
      render() {
        return this.props.children as never;
      }
    }
    let late: () => void = () => {};
    class App extends Component {
      @state shown = true;
      @state late = false;
      self = (late = () => (this.late = true));
      render() {
        return (
          <main>
            {this.shown ? (
              <Pass>
                {this.late ? <p ref={ref} /> : null}
                <div ref={ref} />
              </Pass>
            ) : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    // The `<p>` comes later, so it took the ref last.
    late();
    await app.settle();
    expect(told).toEqual(["DIV", "P"]);
    app.instance.shown = false;
    await app.settle();
    expect(told).toEqual(["DIV", "P", null]);
    expect(ref.current).toBe(null);
  });

  for (const how of ["its own region dropped", "the element around it taken out"] as const) {
    test(`finds its own element's ref cleared in its @destroyed, ${how}`, async () => {
      const seen: unknown[] = [];
      class Chart extends Component {
        host = createRef<HTMLDivElement>();
        @destroyed
        stop() {
          seen.push(this.host.current);
        }
        render() {
          return <div ref={this.host} />;
        }
      }
      class App extends Component {
        @state shown = true;
        render() {
          if (how === "its own region dropped") return <main>{this.shown ? <Chart /> : null}</main>;
          return (
            <main>
              {this.shown ? (
                <section>
                  <Chart />
                </section>
              ) : null}
            </main>
          );
        }
      }
      const app = await getDOM<App>(<App />);
      await app.settle();
      app.instance.shown = false;
      await app.settle();
      expect(seen).toEqual([null]);
    });
  }

  test("hands a ref with no `current` `null` when its element takes another or none", async () => {
    const handed: unknown[] = [];
    const target: RefTarget<HTMLElement> = { setCurrent: (node) => handed.push(node) };
    const other = createRef<HTMLElement>();
    class App extends Component {
      @state which = 0;
      render() {
        return <p ref={this.which === 0 ? target : this.which === 1 ? other : undefined} />;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.which = 1;
    await app.settle();
    expect(handed).toEqual([app.container.querySelector("p"), null]);
    expect(other.current).toBe(app.container.querySelector("p"));
  });

  test("whose callback throws as it goes to the element still holding it reaches the nearest @catchError", async () => {
    let armed = false;
    const ref = createRef<HTMLElement>((node) => {
      if (armed && node?.id === "kept") throw new Error("the library failed to start");
    });
    let caught: unknown;
    class Rows extends Component {
      @state shown = true;
      render() {
        return (
          <div>
            <p id="kept" ref={ref} />
            {this.shown ? <b ref={ref} /> : null}
          </div>
        );
      }
    }
    let rows: Rows | undefined;
    class Watched extends Rows {
      self = (rows = this);
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(error: unknown): boolean {
        caught = error;
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Watched />;
      }
    }
    const app = await getDOM(<Guard />);
    await app.settle();
    armed = true;
    (rows as Rows).shown = false;
    await app.settle();
    expect((caught as Error | undefined)?.message).toBe("the library failed to start");
  });
});

describe("a ref let go of, handed over at once", () => {
  test("is read by a @mounted of the same render as the element still holding it", async () => {
    const ref = createRef<HTMLElement>();
    const read: unknown[] = [];
    class Child extends Component {
      @mounted
      start() {
        read.push(ref.current?.textContent ?? null);
      }
      render() {
        return <i />;
      }
    }
    class App extends Component {
      @state shown = true;
      render() {
        return (
          <ul>
            <li ref={ref}>a</li>
            {this.shown ? <li ref={ref}>b</li> : <Child />}
          </ul>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = false;
    await app.settle();
    expect(read).toEqual(["a"]);
  });

  test("goes to the element still holding it on a page not in the document", async () => {
    const ref = createRef<HTMLElement>();
    let app: { shown: boolean } | undefined;
    class App extends Component {
      @state shown = true;
      self = (app = this);
      render() {
        return (
          <ul>
            <li ref={ref}>a</li>
            {this.shown ? <li ref={ref}>b</li> : null}
          </ul>
        );
      }
    }
    const container = document.createElement("div");
    bootstrap(<App />, container);
    flushSync();
    (app as { shown: boolean }).shown = false;
    flushSync();
    expect(ref.current?.textContent).toBe("a");
    unmount(container);
  });

  test("with no `current`, is not handed `null` when a new element took it first", async () => {
    const handed: (string | null)[] = [];
    const target: RefTarget<HTMLElement> = { setCurrent: (node) => handed.push(node === null ? null : node.nodeName) };
    class App extends Component {
      @state input = true;
      render() {
        return <form>{this.input ? <input ref={target} /> : <button ref={target} />}</form>;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.input = false;
    await app.settle();
    expect(handed[handed.length - 1]).toBe("BUTTON");
  });
});

/**
 * A ref several elements share, let go of as the page is taken out: handed over once all of it is gone, to an
 * element still holding it or to `null` — its callback told once, never of an element on its way out.
 */
describe("a shared ref let go of in a teardown", () => {
  test("cleared with every row holding it, is told `null` once", async () => {
    const told: (string | null)[] = [];
    const ref = createRef<HTMLElement>((node) => told.push(node === null ? null : (node.textContent as string)));
    class Rows extends Component {
      @state rows = ["a"];
      row(name: string) {
        return (
          <li key={name} ref={ref}>
            {name}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const app = await getDOM<Rows>(<Rows />);
    await app.settle();
    // Each new row goes first, and takes the ref.
    app.instance.rows = ["b", "a"];
    await app.settle();
    app.instance.rows = ["c", "b", "a"];
    await app.settle();
    expect(told).toEqual(["a", "b", "c"]);
    app.instance.rows = [];
    await app.settle();
    expect(told).toEqual(["a", "b", "c", null]);
  });

  test("is never handed an element going with it when a @destroyed ends a teardown of its own", async () => {
    const told: (string | null)[] = [];
    const ref = createRef<HTMLElement>((node) => told.push(node === null ? null : node.nodeName));
    class Widget extends Component {
      tip = document.createElement("div");
      @mounted
      open() {
        bootstrap(<i>tip</i>, this.tip);
      }
      @destroyed
      close() {
        unmount(this.tip);
      }
      render() {
        return <b />;
      }
    }
    class App extends Component {
      @state shown = true;
      render() {
        return (
          <main>
            {this.shown ? (
              <div ref={ref}>
                <Widget />
                <span ref={ref} />
              </div>
            ) : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(told).toEqual(["SPAN"]);
    app.instance.shown = false;
    await app.settle();
    expect(told).toEqual(["SPAN", null]);
  });

  test("whose callback throws, lets the rest of the page go before the error goes on", async () => {
    let armed = false;
    const ref = createRef<HTMLElement>((node) => {
      if (armed && node?.id === "kept") throw new Error("the library failed to start");
    });
    const destroyedAfter: string[] = [];
    class Leaf extends Component {
      @destroyed
      gone() {
        destroyedAfter.push("leaf");
      }
      render() {
        return <em />;
      }
    }
    let caught: unknown;
    class Rows extends Component {
      @state shown = true;
      render() {
        return (
          <div>
            <p id="kept" ref={ref} />
            {this.shown ? <b ref={ref} /> : null}
            {this.shown ? <Leaf /> : null}
          </div>
        );
      }
    }
    let rows: Rows | undefined;
    class Watched extends Rows {
      self = (rows = this);
    }
    class Guard extends Component {
      @catchError
      caught(error: unknown): boolean {
        caught ??= { error, leafGone: destroyedAfter.length, bGone: document.querySelector("b") === null };
        return true;
      }
      render() {
        return <Watched />;
      }
    }
    const app = await getDOM(<Guard />);
    await app.settle();
    armed = true;
    (rows as Rows).shown = false;
    await app.settle();
    expect(caught).toEqual({ error: new Error("the library failed to start"), leafGone: 1, bGone: true });
  });
});

describe("a ref on one element, let go of in a teardown", () => {
  test("whose callback throws, lets the rest of the page go before the error goes on", async () => {
    let armed = false;
    const ref = createRef<HTMLElement>((node) => {
      if (armed && node === null) throw new Error("the library failed to stop");
    });
    const gone: string[] = [];
    class Leaf extends Component {
      @destroyed
      done() {
        gone.push("leaf");
      }
      render() {
        return <em />;
      }
    }
    let caught: unknown;
    class Rows extends Component {
      @state shown = true;
      render() {
        return <div>{this.shown ? [<b key="b" ref={ref} />, <Leaf key="leaf" />] : null}</div>;
      }
    }
    let rows: Rows | undefined;
    class Watched extends Rows {
      self = (rows = this);
    }
    class Guard extends Component {
      @catchError
      caught(error: unknown): boolean {
        caught ??= { error, leafGone: gone.length, emGone: document.querySelector("em") === null };
        return true;
      }
      render() {
        return <Watched />;
      }
    }
    const app = await getDOM(<Guard />);
    await app.settle();
    armed = true;
    (rows as Rows).shown = false;
    await app.settle();
    expect(caught).toEqual({ error: new Error("the library failed to stop"), leafGone: 1, emGone: true });
  });

  test("whose callback throws as a root is unmounted, reports the error as uncaught once the root is gone", async () => {
    const ref = createRef<HTMLElement>((node) => {
      if (node === null) throw new Error("the library failed to stop");
    });
    const reported: string[] = [];
    const listener = (event: ErrorEvent) => {
      event.preventDefault();
      reported.push((event.error as Error).message);
    };
    const container = document.createElement("div");
    bootstrap(
      <p>
        <b ref={ref} />
        <i />
      </p>,
      container,
    );
    flushSync();
    window.addEventListener("error", listener);
    try {
      unmount(container);
    } finally {
      window.removeEventListener("error", listener);
    }
    expect({ reported, empty: container.childNodes.length }).toEqual({
      reported: ["the library failed to stop"],
      empty: 0,
    });
  });
});

describe("a ref whose element a pass that threw built", () => {
  test("handed to the element still holding it, never loses an error its callback throws", async () => {
    let armed = false;
    const ref = createRef<HTMLElement>((node) => {
      if (armed && node?.nodeName === "B") throw new Error("the library failed to start");
    });
    const reported: [string, string][] = [];
    const listener = (event: ErrorEvent) => {
      event.preventDefault();
      reported.push(["uncaught", (event.error as Error).message]);
    };
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <i ref={ref} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(error: unknown): boolean {
        reported.push(["caught", (error as Error).message]);
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    class App extends Component {
      @state shown = false;
      render() {
        return (
          <section>
            <b ref={ref} />
            {this.shown ? <Guard /> : null}
          </section>
        );
      }
    }
    window.addEventListener("error", listener);
    try {
      const app = await getDOM<App>(<App />);
      await app.settle();
      armed = true;
      app.instance.shown = true;
      await app.settle();
    } finally {
      window.removeEventListener("error", listener);
    }
    // Not lost: caught where the commit can hand it to a component, and reported as uncaught where it cannot.
    expect(reported.map(([, message]) => message)).toContain("the library failed to start");
  });

  test("with no `current`, whose own `setCurrent` threw, is let go of with it", async () => {
    const handed: (string | null)[] = [];
    const target: RefTarget<HTMLElement> = {
      setCurrent(node) {
        handed.push(node === null ? null : node.nodeName);
        if (node?.nodeName === "I") throw new Error("the library failed to start");
      },
    };
    class Fails extends Component {
      render() {
        return <i ref={target} />;
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    class App extends Component {
      @state shown = true;
      render() {
        return (
          <section>
            {this.shown ? <b ref={target} /> : null}
            <Guard />
          </section>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(app.container.textContent).toBe("failed");
    app.instance.shown = false;
    await app.settle();
    expect(handed[handed.length - 1]).toBe(null);
  });

  test("leaves alone a ref a commit its callback ran set", async () => {
    const em = createRef<HTMLElement>();
    let other: { shown: boolean } | undefined;
    class Other extends Component {
      @state shown = false;
      self = (other = this);
      render() {
        return <aside>{this.shown ? <em ref={em} /> : null}</aside>;
      }
    }
    class Fails extends Component {
      opens = createRef<HTMLElement>((node) => {
        if (node === null) return;
        (other as { shown: boolean }).shown = true;
        flushSync();
      });
      chart = createRef<HTMLElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <section ref={this.chart}>
            <i ref={this.opens} />
          </section>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    class App extends Component {
      @state shown = false;
      render() {
        return (
          <main>
            <Other />
            {this.shown ? <Guard /> : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = true;
    await app.settle();
    expect(app.container.querySelector("em")).not.toBe(null);
    expect(em.current).toBe(app.container.querySelector("em"));
  });
});

describe("a shared ref, whatever holds it", () => {
  test("a ref target with a `current` of its own goes back to the element still holding it", async () => {
    const target = {
      current: null as HTMLElement | null,
      setCurrent(node: HTMLElement | null) {
        this.current = node;
      },
    };
    class App extends Component {
      @state shown = true;
      render() {
        return (
          <ul>
            <li ref={target}>a</li>
            {this.shown ? <li ref={target}>b</li> : null}
          </ul>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = false;
    await app.settle();
    expect(target.current?.textContent).toBe("a");
  });

  test("whose callback ends a teardown of its own, is told `null` once", async () => {
    const told: (string | null)[] = [];
    const inner = document.createElement("div");
    let open = false;
    const ref = createRef<HTMLElement>((node) => {
      told.push(node === null ? null : (node.textContent as string));
      if (node === null && open) {
        open = false;
        unmount(inner);
      }
    });
    class App extends Component {
      @state shown = true;
      render() {
        return (
          <ul>
            {this.shown ? <li ref={ref}>a</li> : null}
            {this.shown ? <li ref={ref}>b</li> : null}
          </ul>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    bootstrap(<p>inner</p>, inner);
    flushSync();
    open = true;
    app.instance.shown = false;
    await app.settle();
    expect(told).toEqual(["a", "b", null]);
  });

  test("on a `<Select>` and an element, goes back to the element when the `<Select>` goes", async () => {
    const ref = createRef<HTMLElement>();
    class App extends Component {
      @state shown = true;
      render() {
        return (
          <form>
            <input ref={ref} />
            {this.shown ? (
              <Select ref={ref} value="a">
                <option value="a">a</option>
              </Select>
            ) : null}
          </form>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(ref.current?.nodeName).toBe("SELECT");
    app.instance.shown = false;
    await app.settle();
    expect(ref.current).toBe(app.container.querySelector("input"));
  });

  test("on a `<Select>` and an element, goes back to the `<Select>` when the element goes", async () => {
    const ref = createRef<HTMLElement>();
    class App extends Component {
      @state shown = true;
      render() {
        return (
          <form>
            <Select ref={ref} value="a">
              <option value="a">a</option>
            </Select>
            {this.shown ? <input ref={ref} /> : null}
          </form>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(ref.current?.nodeName).toBe("INPUT");
    app.instance.shown = false;
    await app.settle();
    expect(ref.current).toBe(app.container.querySelector("select"));
  });

  test("set by a server render first, never goes back to the element that render built", async () => {
    const ref = createRef<HTMLElement>();
    class Page extends Component {
      render() {
        return <main ref={ref} />;
      }
    }
    await renderToString(<Page />);
    await renderToString(<Page />);
    class App extends Component {
      @state shown = true;
      render() {
        return <section>{this.shown ? <b ref={ref} /> : null}</section>;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = false;
    await app.settle();
    expect(ref.current).toBe(null);
  });
});

describe("a shared ref let go of in two places in one render", () => {
  test("is handed over once, to the element still holding it", async () => {
    const told: (string | null)[] = [];
    const ref = createRef<HTMLElement>((node) => told.push(node === null ? null : (node.textContent as string)));
    class App extends Component {
      @state shown = true;
      @state u = false;
      render() {
        return (
          <main>
            <p ref={ref}>kept</p>
            <ul>{this.u ? <li ref={ref}>u</li> : null}</ul>
            <ol>{this.shown ? <li ref={ref}>o</li> : null}</ol>
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    // Taken last by the `<li>` first on the page: taking them out in page order hands it to the other first.
    app.instance.u = true;
    await app.settle();
    expect(told).toEqual(["kept", "o", "u"]);
    app.instance.u = false;
    app.instance.shown = false;
    await app.settle();
    expect(told).toEqual(["kept", "o", "u", "kept"]);
  });

  test("goes back to an element holding it whatever app code set its `current` to", async () => {
    const ref = createRef<HTMLElement>();
    class App extends Component {
      @state a = true;
      @state b = false;
      @state c = false;
      render() {
        return (
          <ul>
            {this.a ? <li ref={ref}>a</li> : null}
            {this.b ? <li ref={ref}>b</li> : null}
            {this.c ? <li ref={ref}>c</li> : null}
          </ul>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    ref.setCurrent(null);
    app.instance.b = true;
    await app.settle();
    app.instance.c = true;
    await app.settle();
    app.instance.a = false;
    await app.settle();
    app.instance.c = false;
    await app.settle();
    expect(ref.current?.textContent).toBe("b");
  });
});

describe("a ref target on an element a mount that threw built", () => {
  // A compiled block lets go of what it built as it throws. Without the compiler, a mount that throws with no
  // `@catchError` above it takes nothing out — TODO, as on main.
  test.runIf(COMPILED)("is handed `null` once the mount fails", async () => {
    const handed: (string | null)[] = [];
    const target: RefTarget<HTMLElement> = { setCurrent: (node) => handed.push(node === null ? null : node.nodeName) };
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <i ref={target} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    const container = document.createElement("div");
    expect(() => bootstrap(<Fails />, container)).toThrow("the chart failed");
    expect(handed).toEqual(["I", null]);
  });
});

describe("a shared ref an element takes again", () => {
  test("goes to it before an element that took it once, earlier", async () => {
    const ref = createRef<HTMLElement>();
    const other = createRef<HTMLElement>();
    class App extends Component {
      @state aHolds = true;
      @state c = false;
      render() {
        return (
          <ul>
            <li ref={this.aHolds ? ref : other}>a</li>
            <li ref={ref}>b</li>
            {this.c ? <li ref={ref}>c</li> : null}
          </ul>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    // `a` lets go of it and takes it again, after `b`; then `c` takes it.
    app.instance.aHolds = false;
    await app.settle();
    app.instance.aHolds = true;
    await app.settle();
    app.instance.c = true;
    await app.settle();
    expect(ref.current?.textContent).toBe("c");
    app.instance.c = false;
    await app.settle();
    expect(ref.current?.textContent).toBe("a");
  });
});

describe("a ref target whose `current` is its own", () => {
  test("is told `null` when its element is given another ref", async () => {
    const handed: (string | null)[] = [];
    const carousel = {
      current: 0,
      setCurrent(node: HTMLElement | null) {
        handed.push(node === null ? null : node.nodeName);
      },
    };
    const other = createRef<HTMLElement>();
    class App extends Component {
      @state mine = true;
      render() {
        return <div ref={this.mine ? carousel : other} />;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.mine = false;
    await app.settle();
    expect(handed).toEqual(["DIV", null]);
  });
});

describe("an error a ref's callback throws as a component lets go of its element", () => {
  test("goes to the component whose render let go of it, though a later part of the update takes it out", async () => {
    let armed = false;
    const chart = createRef<HTMLElement>((node) => {
      if (armed && node === null) throw new Error("the chart failed to stop");
    });
    const caught: string[] = [];
    let inner: { shown: boolean } | undefined;
    let outer: { showInner: boolean; trigger: boolean } | undefined;
    class Inner extends Component {
      @state shown = true;
      self = (inner = this);
      @catchError
      caught(error: unknown): boolean {
        caught.push(`inner: ${(error as Error).message}`);
        return true;
      }
      render() {
        return <section>{this.shown ? <canvas ref={chart} /> : null}</section>;
      }
    }
    class Trigger extends Component {
      @mounted
      start() {
        (outer as { showInner: boolean }).showInner = false;
      }
      render() {
        return <i />;
      }
    }
    class Outer extends Component {
      @state showInner = true;
      @state trigger = false;
      self = (outer = this);
      @catchError
      caught(error: unknown): boolean {
        caught.push(`outer: ${(error as Error).message}`);
        return true;
      }
      render() {
        return (
          <main>
            {this.showInner ? <Inner /> : null}
            {this.trigger ? <Trigger /> : null}
          </main>
        );
      }
    }
    const app = await getDOM(<Outer />);
    await app.settle();
    armed = true;
    // The `<canvas>` goes in `Inner`'s render, and the error is `Inner`'s: it is handed on as that commit ends,
    // before the render a `@mounted` of it schedules takes `Inner` out.
    (inner as { shown: boolean }).shown = false;
    (outer as { trigger: boolean }).trigger = true;
    await app.settle();
    expect(caught).toEqual(["inner: the chart failed to stop"]);
  });
});

describe("a ref target on an element an adoption that threw took", () => {
  // A compiled block lets go of what it adopted as it throws. Without the compiler, an adoption that throws with
  // no `@catchError` above it takes nothing out — TODO, as on main.
  test.runIf(COMPILED)("is handed `null` once the adoption fails", async () => {
    let armed = false;
    const handed: (string | null)[] = [];
    const target: RefTarget<HTMLElement> = { setCurrent: (node) => handed.push(node === null ? null : node.nodeName) };
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (armed && node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <i ref={target} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    const html = await renderToString(<Fails />);
    handed.length = 0;
    const container = document.createElement("div");
    container.innerHTML = html;
    armed = true;
    expect(() => hydrateRoot(<Fails />, container)).toThrow("the chart failed");
    expect(handed).toEqual(["I", null]);
  });
});

describe("a ref target on an element a server render that threw built", () => {
  // A compiled block lets go of what it built as it throws. Without the compiler, a render that throws with no
  // `@catchError` above it takes nothing out — TODO, as on main.
  test.runIf(COMPILED)("is handed `null` before the render's promise settles", async () => {
    const handed: (string | null)[] = [];
    const target: RefTarget<HTMLElement> = { setCurrent: (node) => handed.push(node === null ? null : node.nodeName) };
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <i ref={target} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    await expect(renderToString(<Fails />)).rejects.toThrow("the chart failed");
    expect(handed).toEqual(["I", null]);
  });
});

describe("a ref a pass that threw let go of", () => {
  test("is read by a @mounted of the same commit as the element still holding it", async () => {
    const shared = createRef<HTMLElement>();
    const read: (string | null)[] = [];
    class Reader extends Component {
      @mounted
      look() {
        read.push(shared.current === null ? null : shared.current.nodeName);
      }
      render() {
        return <p>failed</p>;
      }
    }
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <i ref={shared} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <Reader /> : <Fails />;
      }
    }
    class App extends Component {
      @state shown = false;
      render() {
        return (
          <main>
            <b ref={shared} />
            {this.shown ? <Guard /> : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = true;
    await app.settle();
    expect(read).toEqual(["B"]);
  });

  test("goes to an element around it whose callback still waits, and tells that callback once", async () => {
    const told: (string | null)[] = [];
    const shared = createRef<HTMLElement>((node) => told.push(node === null ? null : node.nodeName));
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <b ref={shared} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    class Late extends Component {
      render() {
        return (
          <section ref={shared}>
            <Guard />
          </section>
        );
      }
    }
    const app = await getDOM(<Late />);
    await app.settle();
    expect(app.container.textContent).toBe("failed");
    expect(shared.current?.nodeName).toBe("SECTION");
    expect(told).toEqual(["B", "SECTION"]);
  });

  // A compiled block lets go of what it built as it throws. Without the compiler, a render that throws with no
  // `@catchError` above it takes nothing out — TODO, as on main.
  test.runIf(COMPILED)("with no @catchError above it, is told `null` as the update fails", async () => {
    const told: (string | null)[] = [];
    let app: { on: boolean } | undefined;
    class App extends Component {
      @state on = false;
      self = (app = this);
      chart = createRef<HTMLElement>((node) => told.push(node === null ? null : node.nodeName));
      bad = createRef<HTMLElement>((node) => {
        if (node !== null) throw new Error("the library failed to start");
      });
      render() {
        return (
          <div>
            {this.on ? (
              <section>
                <canvas ref={this.chart} />
                <b ref={this.bad} />
              </section>
            ) : null}
          </div>
        );
      }
    }
    const container = document.createElement("div");
    bootstrap(<App />, container);
    flushSync();
    (app as { on: boolean }).on = true;
    expect(() => flushSync()).toThrow("the library failed to start");
    expect(told).toEqual(["CANVAS", null]);
    unmount(container);
  });
});

describe("a ref on an element an adoption that threw took out", () => {
  test("goes back to the element still holding it", async () => {
    let armed = false;
    const ref = createRef<HTMLElement>();
    class Grandchild extends Component {
      render() {
        if (armed) throw new Error("the grandchild failed");
        return <em />;
      }
    }
    class Child extends Component {
      render() {
        return (
          <section>
            <i ref={ref} />
            <Grandchild />
          </section>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Child />;
      }
    }
    class App extends Component {
      render() {
        return (
          <main>
            <b ref={ref} />
            <Guard />
          </main>
        );
      }
    }
    const html = await renderToString(<App />);
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    armed = true;
    hydrateRoot(<App />, container);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toBe("failed");
    expect(ref.current).toBe(container.querySelector("b"));
    container.remove();
  });
});

describe("a shared ref, when other code took one of its elements out", () => {
  test("goes to an element still in the document, never to the one taken out", async () => {
    const ref = createRef<HTMLElement>();
    const host = createRef<HTMLElement>();
    class App extends Component {
      @state last = true;
      render() {
        return (
          <main>
            <p ref={ref}>kept</p>
            <div ref={host}>
              <i ref={ref}>taken</i>
            </div>
            {this.last ? <b ref={ref}>last</b> : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(ref.current?.textContent).toBe("last");
    // A library empties the `<div>` it was given.
    (host.current as HTMLElement).innerHTML = "";
    app.instance.last = false;
    await app.settle();
    // Without the compiler the render puts the `<i>` back, and it holds the ref again; with it, the `<i>` stays
    // out. Either way the ref holds an element in the document.
    expect(ref.current?.isConnected).toBe(true);
  });
});

describe("a `<Select>` or `<TextArea>` given a `null` ref", () => {
  test("builds, as an element given one does", async () => {
    class App extends Component {
      render() {
        return (
          <Select ref={null as never} value="a">
            <option value="a">a</option>
          </Select>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(app.container.querySelector("select")?.value).toBe("a");
  });
});

describe("a shared ref a server render's failed pass let go of", () => {
  // Without the compiler the error is caught as the `<canvas>` is built, and the `<i>` stays until the guard's
  // next render: a `@mounted` of this commit reads it, as it should.
  test.runIf(COMPILED)("goes back to the element that held it before the pass", async () => {
    const told: (string | null)[] = [];
    const ref = createRef<HTMLElement>((node) => told.push(node === null ? null : node.nodeName));
    let read: string | null | undefined;
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <i ref={ref} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    class Page extends Component {
      @mounted({ env: "shared" })
      look() {
        read = ref.current === null ? null : ref.current.nodeName;
      }
      render() {
        return (
          <main>
            <b ref={ref} />
            <Guard />
          </main>
        );
      }
    }
    await renderToString(<Page />);
    expect(read).toBe("B");
    // And it still holds the `<b>` once the commit is over: its callback was never handed `null`.
    expect(ref.current?.nodeName).toBe("B");
    expect(told).not.toContain(null);
  });
});

describe("a shared ref's callback, across one update", () => {
  test("is never handed the same answer twice in a row", async () => {
    const told: (string | null)[] = [];
    const r = createRef<HTMLElement>((node) => told.push(node === null ? null : node.textContent || node.nodeName));
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <i ref={r} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    class App extends Component {
      @state rows = true;
      render() {
        return (
          <main>
            <ul>
              {this.rows ? <li ref={r}>x</li> : null}
              {this.rows ? <li ref={r}>y</li> : null}
            </ul>
            {this.rows ? null : <Guard />}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.rows = false;
    await app.settle();
    expect(told).toEqual(["x", "y", null, "I", null]);
  });
});

describe("a shared ref a failed pass let go of, when other code took an element holding it out", () => {
  test("goes to the element still in the document", async () => {
    const r = createRef<HTMLElement>();
    const host = createRef<HTMLElement>();
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <em ref={r} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    let shown: { on: boolean } | undefined;
    class Shows extends Component {
      @state on = false;
      self = (shown = this);
      render() {
        return <section>{this.on ? <Guard /> : null}</section>;
      }
    }
    class App extends Component {
      render() {
        return (
          <main>
            <p ref={r}>kept</p>
            <div ref={host}>
              <i ref={r}>taken</i>
            </div>
            <Shows />
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    (host.current as HTMLElement).innerHTML = "";
    (shown as { on: boolean }).on = true;
    await app.settle();
    expect(r.current?.textContent).toBe("kept");
  });
});

describe("a shared ref let go of by a drain a ref's callback runs", () => {
  test("is handed over by the time that drain returns", async () => {
    const r = createRef<HTMLElement>();
    let rows: { shown: boolean } | undefined;
    let read: string | null | undefined;
    class Rows extends Component {
      @state shown = true;
      self = (rows = this);
      render() {
        return (
          <ul>
            <li ref={r}>a</li>
            {this.shown ? <li ref={r}>b</li> : null}
          </ul>
        );
      }
    }
    class Late extends Component {
      trigger = createRef<HTMLElement>((node) => {
        if (node === null) return;
        (rows as { shown: boolean }).shown = false;
        flushSync();
        read = r.current === null ? null : (r.current.textContent as string);
      });
      render() {
        return <i ref={this.trigger} />;
      }
    }
    class App extends Component {
      @state late = false;
      render() {
        return (
          <main>
            <Rows />
            {this.late ? <Late /> : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.late = true;
    await app.settle();
    expect(read).toBe("a");
  });
});

describe("a shared ref whose only other holder other code took out of the page", () => {
  test("is told `null`, never handed the element taken out", async () => {
    const r = createRef<HTMLElement>();
    const host = createRef<HTMLElement>();
    let y: { shown: boolean } | undefined;
    class X extends Component {
      render() {
        return (
          <div ref={host}>
            <b ref={r}>taken</b>
          </div>
        );
      }
    }
    class Y extends Component {
      @state shown = true;
      self = (y = this);
      render() {
        return <section>{this.shown ? <i ref={r}>last</i> : null}</section>;
      }
    }
    class App extends Component {
      render() {
        return (
          <main>
            <X />
            <Y />
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(r.current?.textContent).toBe("last");
    // A library empties the `<div>` it was given.
    (host.current as HTMLElement).innerHTML = "";
    (y as { shown: boolean }).shown = false;
    await app.settle();
    expect(r.current).toBe(null);
  });
});

describe("a ref's callback that throws as a render of a child takes its element out", () => {
  test("is caught by that child's `@catchError`", async () => {
    const caught: string[] = [];
    class Chart extends Component<{ show: boolean }> {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node === null) throw new Error("the chart failed");
      });
      @catchError
      mine(): boolean {
        caught.push("Chart");
        return true;
      }
      render() {
        return <div>{this.props.show ? <canvas ref={this.chart} /> : null}</div>;
      }
    }
    class App extends Component {
      @state show = true;
      @catchError
      mine(): boolean {
        caught.push("App");
        return true;
      }
      render() {
        return (
          <main>
            <Chart show={this.show} />
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.show = false;
    await app.settle();
    expect(caught).toEqual(["Chart"]);
  });
});

describe("a ref's callback a render that threw hands `null`, when it throws", () => {
  test("goes to the `@catchError` around that render", async () => {
    const caught: string[] = [];
    const r = createRef<HTMLElement>((node) => {
      if (node === null) throw new Error("the ref failed");
    });
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <i ref={r} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(error: unknown): boolean {
        caught.push((error as Error).message);
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    class App extends Component {
      @state shown = false;
      render() {
        return <main>{this.shown ? <Guard /> : null}</main>;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = true;
    await app.settle();
    expect(caught).toContain("the ref failed");
  });
});

describe("a shared ref a server render's update lets go of", () => {
  test("goes to the element the same render built that still holds it", async () => {
    const told: (string | null)[] = [];
    const r = createRef<HTMLElement>((node) => told.push(node === null ? null : node.nodeName));
    class Page extends Component {
      @state two = true;
      @mounted({ env: "shared" })
      drop() {
        this.two = false;
      }
      render() {
        return (
          <main>
            <b ref={r} />
            {this.two ? <i ref={r} /> : null}
          </main>
        );
      }
    }
    await renderToString(<Page />);
    expect(r.current?.nodeName).toBe("B");
    expect(told).toEqual(["B", "I", "B"]);
  });
});

describe("a mount that throws inside another commit", () => {
  test("leaves that commit's end to it", async () => {
    const seen: number[] = [];
    class Bad extends Component {
      render(): never {
        throw new Error("the widget failed");
      }
    }
    class Host extends Component {
      @mounted
      start() {
        try {
          bootstrap(<Bad />, document.createElement("div"));
        } catch {
          // The widget's own failure; the page goes on.
        }
        seen.push(currentCommit());
      }
      render() {
        return <div />;
      }
    }
    class Later extends Component {
      @mounted
      look() {
        seen.push(currentCommit());
      }
      render() {
        return <p />;
      }
    }
    class App extends Component {
      render() {
        return (
          <main>
            <Host />
            <Later />
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
  });
});

describe("a shared ref on an element a portal renders off the document", () => {
  test("goes back to it when the other holder is removed", async () => {
    const r = createRef<HTMLElement>();
    const away = document.createElement("div");
    class App extends Component {
      @state shown = false;
      portal = this.use(Portal, () => ({ children: <canvas ref={r} />, target: away }));
      render() {
        return <main>{this.shown ? <b ref={r} /> : null}</main>;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(r.current?.nodeName).toBe("CANVAS");
    app.instance.shown = true;
    await app.settle();
    expect(r.current?.nodeName).toBe("B");
    app.instance.shown = false;
    await app.settle();
    expect(r.current?.nodeName).toBe("CANVAS");
  });
});

describe("a shared ref `rerenderRoot` lets go of", () => {
  test("is handed over once, when the whole pass is over", async () => {
    const told: (string | null)[] = [];
    const r = createRef<HTMLElement>((node) => told.push(node === null ? null : node.nodeName));
    class First extends Component {
      render() {
        return <i ref={r} />;
      }
    }
    class Second extends Component {
      render() {
        return <p />;
      }
    }
    const container = document.createElement("div");
    bootstrap(
      <main>
        <b ref={r} />
        <First />
      </main>,
      container,
    );
    flushSync();
    expect(told).toEqual(["B", "I"]);
    rerenderRoot(
      <main>
        <Second />
      </main>,
      container,
    );
    flushSync();
    expect(told).toEqual(["B", "I", null]);
    unmount(container);
  });
});

describe("a ref made in a module, across server requests", () => {
  test("never goes to an element an earlier request built", async () => {
    const r = createRef<HTMLElement>();
    class Earlier extends Component {
      render() {
        return <b ref={r} />;
      }
    }
    class Later extends Component {
      @state shown = true;
      @mounted({ env: "shared" })
      drop() {
        this.shown = false;
      }
      render() {
        return <main>{this.shown ? <i ref={r} /> : null}</main>;
      }
    }
    await renderToString(<Earlier />);
    await renderToString(<Later />);
    expect(r.current).toBe(null);
  });

  test("never goes to a `<Select>` an earlier request built", async () => {
    const r = createRef<HTMLSelectElement>();
    class Earlier extends Component {
      render() {
        return (
          <Select ref={r} value="a">
            <option value="a">a</option>
          </Select>
        );
      }
    }
    class Later extends Component {
      @state shown = true;
      @mounted({ env: "shared" })
      drop() {
        this.shown = false;
      }
      render() {
        return (
          <main>
            {this.shown ? (
              <Select ref={r} value="b">
                <option value="b">b</option>
              </Select>
            ) : null}
          </main>
        );
      }
    }
    await renderToString(<Earlier />);
    await renderToString(<Later />);
    expect(r.current).toBe(null);
  });
});

describe("a ref made in a module, across server requests that fail or overlap", () => {
  class Later extends Component {
    @state shown = true;
    @mounted({ env: "shared" })
    drop() {
      this.shown = false;
    }
    render() {
      return <main>{this.shown ? <i ref={moduleRef} /> : null}</main>;
    }
  }
  const moduleRef = createRef<HTMLElement>();

  test("never goes to an element a request that threw built", async () => {
    class Broken extends Component {
      render(): never {
        throw new Error("the page failed");
      }
    }
    await expect(
      renderToString(
        <main>
          <input ref={moduleRef} />
          <Broken />
        </main>,
      ),
    ).rejects.toThrow("the page failed");
    await renderToString(<Later />);
    expect(moduleRef.current).toBe(null);
  });

  test("never goes to an element a request running at the same time built", async () => {
    class Slow extends Component {
      @mounted({ env: "shared" })
      async wait() {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      render() {
        return <b ref={moduleRef} />;
      }
    }
    const slow = renderToString(<Slow />);
    await renderToString(<Later />);
    expect(moduleRef.current).toBe(null);
    await slow;
  });

  test("never goes to an element a request running at the same time built in a later update", async () => {
    class Slow extends Component {
      @state shown = false;
      @mounted({ env: "shared" })
      async wait() {
        this.shown = true;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      render() {
        return <main>{this.shown ? <b ref={moduleRef} /> : null}</main>;
      }
    }
    class Twice extends Component {
      @state step = 0;
      @mounted({ env: "shared" })
      async go() {
        this.step = 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        this.step = 2;
      }
      render() {
        return <main>{this.step === 1 ? <i ref={moduleRef} /> : null}</main>;
      }
    }
    const slow = renderToString(<Slow />);
    await new Promise((resolve) => setTimeout(resolve, 1));
    await renderToString(<Twice />);
    expect(moduleRef.current).toBe(null);
    await slow;
  });
});

describe("a ref's callback that throws as a failed adoption takes its element out", () => {
  test("goes to the `@catchError` the adoption's error goes to", async () => {
    let armed = false;
    const caught: string[] = [];
    const lib = createRef<HTMLCanvasElement>((node) => {
      if (armed && node === null) throw new Error("the library failed");
    });
    const bomb = createRef<HTMLElement>((node) => {
      if (armed && node !== null) throw new Error("the adoption failed");
    });
    class Fails extends Component {
      render() {
        return (
          <div>
            <canvas ref={lib} />
            <section>
              <i ref={bomb} />
            </section>
          </div>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(error: unknown): boolean {
        caught.push((error as Error).message);
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    const html = await renderToString(<Guard />);
    const container = document.createElement("div");
    container.innerHTML = html;
    armed = true;
    hydrateRoot(<Guard />, container);
    flushSync();
    expect(caught).toContain("the library failed");
    unmount(container);
  });
});

describe("a shared ref a failed pass let go of, beside an element the same pass built", () => {
  test("is read by a `@mounted` of that commit as the element built", async () => {
    const r = createRef<HTMLElement>();
    let read: string | null | undefined;
    class Child extends Component {
      @state failed = false;
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? (
          <em />
        ) : (
          <p ref={r}>
            <canvas ref={this.chart} />
          </p>
        );
      }
    }
    class Reader extends Component {
      @mounted
      look() {
        read = r.current === null ? null : r.current.nodeName;
      }
      render() {
        return <i />;
      }
    }
    class Panel extends Component {
      render() {
        return (
          <div>
            <span ref={r} />
            <Child />
            <Reader />
          </div>
        );
      }
    }
    class App extends Component {
      @state shown = false;
      render() {
        return <main>{this.shown ? <Panel /> : null}</main>;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = true;
    await app.settle();
    expect(read).toBe("SPAN");
    expect(r.current?.nodeName).toBe("SPAN");
  });
});

describe("a shared ref on an element of an app whose container was taken out of the document", () => {
  test("goes to that element, as it would had the app been mounted off the document", () => {
    const r = createRef<HTMLElement>();
    let second: { shown: boolean } | undefined;
    class One extends Component {
      render() {
        return <b ref={r} />;
      }
    }
    class Two extends Component {
      @state shown = true;
      self = (second = this);
      render() {
        return <main>{this.shown ? <i ref={r} /> : null}</main>;
      }
    }
    const first = document.createElement("div");
    const other = document.createElement("div");
    document.body.append(first, other);
    bootstrap(<One />, first);
    bootstrap(<Two />, other);
    flushSync();
    expect(r.current?.nodeName).toBe("I");
    // The page takes the first app's container away without unmounting it.
    first.remove();
    (second as { shown: boolean }).shown = false;
    flushSync();
    expect({ held: r.current?.nodeName, on: r.current?.isConnected }).toEqual({ held: "B", on: false });
    unmount(first);
    unmount(other);
    other.remove();
  });
});

describe("a ref made in a module, across two server renders with no request", () => {
  test("never goes to an element the other render built", async () => {
    const m = createRef<HTMLElement>();
    class Earlier extends Component {
      render() {
        return <b ref={m} />;
      }
    }
    class Later extends Component {
      @state shown = true;
      @mounted({ env: "shared" })
      drop() {
        this.shown = false;
      }
      render() {
        return <main>{this.shown ? <i ref={m} /> : null}</main>;
      }
    }
    const first = await getDOMOnServer(<Earlier />);
    await first.settle();
    const second = await getDOMOnServer(<Later />);
    await second.settle();
    expect(m.current).toBe(null);
  });
});

describe("a shared ref a drain that fails lets go of", () => {
  test("is not handed over while the error is on its way out", async () => {
    const told: (string | null)[] = [];
    const s = createRef<HTMLElement>((node) => told.push(node === null ? null : (node.textContent as string)));
    let rows: { two: boolean } | undefined;
    let bomb: { armed: boolean } | undefined;
    let atCatch: (string | null)[] | undefined;
    class Rows extends Component {
      @state two = true;
      self = (rows = this);
      render() {
        return (
          <ul>
            <li ref={s}>a</li>
            {this.two ? <li ref={s}>b</li> : null}
          </ul>
        );
      }
    }
    class Bomb extends Component {
      @state armed = false;
      self = (bomb = this);
      render() {
        if (this.armed) throw new Error("the page failed");
        return <p />;
      }
    }
    class Trigger extends Component {
      t = createRef<HTMLElement>((node) => {
        if (node === null) return;
        // The drain takes the last one queued first: `Rows` renders, then `Bomb` throws.
        (bomb as { armed: boolean }).armed = true;
        (rows as { two: boolean }).two = false;
        try {
          flushSync();
        } catch {
          atCatch = told.slice();
        }
      });
      render() {
        return <em ref={this.t} />;
      }
    }
    class App extends Component {
      @state late = false;
      render() {
        return (
          <main>
            <Rows />
            <Bomb />
            {this.late ? <Trigger /> : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(told).toEqual(["a", "b"]);
    app.instance.late = true;
    try {
      await app.settle();
    } catch {
      // The page's own failure.
    }
    expect(atCatch).toEqual(["a", "b"]);
  });
});

describe("a ref's callback that throws as a portal's own refresh takes its element out", () => {
  test("goes to the `@catchError` of the component that renders the portal", async () => {
    const caught: string[] = [];
    const shown = new State(true);
    const away = document.createElement("ul");
    const chart = createRef<HTMLCanvasElement>((node) => {
      if (node === null) throw new Error("the chart failed");
    });
    class Page extends Component {
      @state rows = [{ t: "x" }];
      portal = this.use(Portal, () => ({
        children: list(this.rows, (row) => <li key={row.t}>{shown.get() ? <canvas ref={chart} /> : null}</li>),
        target: away,
      }));
      @catchError
      mine(error: unknown): boolean {
        caught.push((error as Error).message);
        return true;
      }
      render() {
        return <div>owner</div>;
      }
    }
    const app = await getDOM<Page>(<Page />);
    await app.settle();
    expect(away.querySelector("canvas")).not.toBe(null);
    shown.set(false);
    await app.settle();
    expect(away.querySelector("canvas")).toBe(null);
    expect(caught).toEqual(["the chart failed"]);
  });
});

describe("a ref target a failed pass let go of, read in the same commit", () => {
  test("reads `null` in a `@mounted` of the commit the pass failed in", async () => {
    let el: Element | null | undefined;
    let read: Element | null | undefined = undefined;
    const target: RefTarget<HTMLElement> = {
      setCurrent: (node) => {
        el = node;
      },
    };
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <input ref={target} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    class Reader extends Component {
      @mounted
      look() {
        read = el;
      }
      render() {
        return <i />;
      }
    }
    class App extends Component {
      @state shown = false;
      render() {
        return (
          <main>
            {this.shown ? <Guard /> : null}
            {this.shown ? <Reader /> : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = true;
    await app.settle();
    expect(read).toBe(null);
  });
});

describe("a shared ref target, in a `@destroyed` of the update that removes its holder", () => {
  test("reads `null`, never the element on its way out", async () => {
    let el: Element | null | undefined;
    let read: Element | null | undefined = undefined;
    const target: RefTarget<HTMLElement> = {
      setCurrent: (node) => {
        el = node;
      },
    };
    class Bye extends Component {
      @destroyed
      look() {
        read = el;
      }
      render() {
        return <em />;
      }
    }
    class Holder extends Component {
      render() {
        return <i ref={target} />;
      }
    }
    class App extends Component {
      @state shown = true;
      render() {
        return (
          <main>
            <b ref={target} />
            {this.shown ? <Holder /> : null}
            {this.shown ? <Bye /> : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect((el as Element).nodeName).toBe("I");
    app.instance.shown = false;
    await app.settle();
    expect(read).toBe(null);
    expect((el as Element).nodeName).toBe("B");
  });
});

describe("a shared ref a failed pass let go of, when a callback inside a new holder flushes", () => {
  test("tells the new holder's callback once", async () => {
    const told: (string | null)[] = [];
    const r = createRef<HTMLElement>((node) => told.push(node === null ? null : node.nodeName));
    let bump: { n: number } | undefined;
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <i ref={r} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    class Other extends Component {
      @state n = 0;
      self = (bump = this);
      render() {
        return <s>{this.n}</s>;
      }
    }
    class Kid extends Component {
      k = createRef<HTMLElement>((node) => {
        if (node === null) return;
        (bump as { n: number }).n++;
        flushSync();
      });
      render() {
        return <u ref={this.k} />;
      }
    }
    class App extends Component {
      @state shown = false;
      render() {
        return (
          <main>
            <Other />
            {this.shown ? <Guard /> : null}
            {this.shown ? (
              <section ref={r}>
                <Kid />
              </section>
            ) : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = true;
    await app.settle();
    expect(told.filter((name) => name === "SECTION")).toHaveLength(1);
  });
});

describe("a ref target a failed pass let go of", () => {
  test("is handed `null` before that commit's `@mounted` reads it", async () => {
    let el: Element | null | undefined;
    let read: Element | null | undefined;
    const target: RefTarget<HTMLElement> = {
      setCurrent: (node) => {
        el = node;
      },
    };
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <input ref={target} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Fallback extends Component {
      @mounted
      look() {
        read = el;
      }
      render() {
        return <p>failed</p>;
      }
    }
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <Fallback /> : <Fails />;
      }
    }
    const app = await getDOM<Guard>(<Guard />);
    await app.settle();
    expect(read).toBe(null);
  });
});

describe("a shared ref on an element of a portal", () => {
  test("stays with it while its block waits for a target, and is there when the target returns", async () => {
    const r = createRef<HTMLElement>();
    const away = document.createElement("div");
    class App extends Component {
      @state there = true;
      @state shown = false;
      portal = this.use(Portal, () => ({
        children: <input ref={r} data-from="portal" />,
        target: this.there ? away : (undefined as never),
      }));
      render() {
        return <main>{this.shown ? <input ref={r} data-from="page" /> : null}</main>;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    app.instance.shown = true;
    await app.settle();
    expect(r.current?.getAttribute("data-from")).toBe("page");
    app.instance.there = false;
    await app.settle();
    app.instance.shown = false;
    await app.settle();
    expect(r.current?.getAttribute("data-from")).toBe("portal");
    app.instance.there = true;
    await app.settle();
    expect(r.current?.getAttribute("data-from")).toBe("portal");
    expect(r.current?.parentNode).toBe(away);
  });

  test("off the document, still counts when another portal that rendered into the same target goes", async () => {
    const r = createRef<HTMLElement>();
    const target = document.createElement("div");
    document.body.append(target);
    let second: { two: boolean } | undefined;
    class First extends Component {
      portal = this.use(Portal, () => ({ children: <b />, target }));
      render() {
        return <span />;
      }
    }
    class Second extends Component {
      @state two = true;
      self = (second = this);
      portal = this.use(Portal, () => ({
        children: [<input key="a" ref={r} data-from="kept" />, this.two ? <input key="b" ref={r} /> : null],
        target,
      }));
      render() {
        return <span />;
      }
    }
    class App extends Component {
      @state first = true;
      @state second = false;
      render() {
        return (
          <main>
            {this.first ? <First /> : null}
            {this.second ? <Second /> : null}
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    // The target leaves the document while the first portal renders into it; the second starts there after.
    target.remove();
    app.instance.second = true;
    await app.settle();
    app.instance.first = false;
    await app.settle();
    (second as { two: boolean }).two = false;
    await app.settle();
    expect(r.current?.getAttribute("data-from")).toBe("kept");
  });
});

describe("a shared ref a portal's own refresh lets go of", () => {
  test("is handed over once, to the row still holding it", async () => {
    const told: (string | null)[] = [];
    const r = createRef<HTMLElement>((node) => told.push(node === null ? null : (node.textContent as string)));
    const more = new State(true);
    const away = document.createElement("ul");
    class Page extends Component {
      @state rows = [{ t: "r0" }, { t: "r1" }, { t: "r2" }];
      portal = this.use(Portal, () => ({
        children: list(this.rows, (row) =>
          row.t === "r0" || more.get() ? (
            <li key={row.t} ref={r}>
              {row.t}
            </li>
          ) : (
            <span key={row.t} />
          ),
        ),
        target: away,
      }));
      render() {
        return <div>owner</div>;
      }
    }
    const app = await getDOM<Page>(<Page />);
    await app.settle();
    expect(told[told.length - 1]).toBe("r2");
    told.length = 0;
    more.set(false);
    await app.settle();
    expect(told).toEqual(["r0"]);
  });
});

describe("an app's container, unmounted and mounted again", () => {
  test("is a page again while the new app is mounted, in the document or off it", () => {
    const r = createRef<HTMLElement>();
    let second: { shown: boolean } | undefined;
    class One extends Component {
      render() {
        return <b ref={r} />;
      }
    }
    class Two extends Component {
      @state shown = true;
      self = (second = this);
      render() {
        return <main>{this.shown ? <i ref={r} /> : null}</main>;
      }
    }
    const reused = document.createElement("div");
    bootstrap(<One />, reused);
    flushSync();
    unmount(reused);
    // The same container, mounted again in the document, and then taken out of it.
    document.body.append(reused);
    bootstrap(<One />, reused);
    const other = document.createElement("div");
    document.body.append(other);
    bootstrap(<Two />, other);
    flushSync();
    expect(r.current?.nodeName).toBe("I");
    reused.remove();
    (second as { shown: boolean }).shown = false;
    flushSync();
    expect({ held: r.current?.nodeName, on: r.current?.isConnected }).toEqual({ held: "B", on: false });
    unmount(reused);
    unmount(other);
    other.remove();
  });
});

describe("a shared ref on an element of a portal whose block comes back off the document", () => {
  test("goes to it when the pass that brings it back removes the other holder", async () => {
    const r = createRef<HTMLElement>();
    const away = document.createElement("div");
    class App extends Component {
      @state there = true;
      @state two = true;
      portal = this.use(Portal, () => ({
        children: [<b key="a" ref={r} />, this.two ? <i key="b" ref={r} /> : null],
        target: this.there ? away : (undefined as never),
      }));
      render() {
        return <main />;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(r.current?.nodeName).toBe("I");
    app.instance.there = false;
    await app.settle();
    app.instance.there = true;
    app.instance.two = false;
    await app.settle();
    expect(r.current?.nodeName).toBe("B");
  });
});

describe("a teardown error a failed pass queued, when a later callback of the same commit ends a commit of its own", () => {
  const other = document.createElement("div");
  test.each([
    ["flushes", () => flushSync()],
    ["unmounts another app", () => unmount(other)],
    ["mounts another app", () => bootstrap(<p />, document.createElement("div"))],
  ])("reaches `@catchError` once that commit is over — the callback %s", async (_, endsOne) => {
    bootstrap(<p />, other);
    const log: string[] = [];
    let guard: { go: boolean } | undefined;
    let late: { more: boolean } | undefined;
    const target: RefTarget<HTMLElement> = {
      setCurrent: (node) => {
        if (node === null) throw new Error("the target failed");
      },
    };
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <div>
            <input ref={target} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Guard extends Component {
      @state go = false;
      @state failed = false;
      self = (guard = this);
      @catchError
      caught(error: unknown): boolean {
        log.push((error as Error).message);
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : this.go ? <Fails /> : <p />;
      }
    }
    // Deeper than the guard, so it renders after it in the same drain.
    class Late extends Component {
      @state more = false;
      self = (late = this);
      flusher = createRef<HTMLElement>((node) => {
        if (node === null) return;
        log.push("flushed");
        endsOne();
      });
      later = createRef<HTMLElement>((node) => {
        if (node !== null) log.push("later");
      });
      render() {
        return (
          <span>
            {this.more ? <i ref={this.flusher} /> : null}
            {this.more ? <u ref={this.later} /> : null}
          </span>
        );
      }
    }
    class Mid extends Component {
      render() {
        return (
          <section>
            <Late />
          </section>
        );
      }
    }
    class App extends Component {
      render() {
        return (
          <main>
            <Guard />
            <div>
              <Mid />
            </div>
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    (late as { more: boolean }).more = true;
    (guard as { go: boolean }).go = true;
    await app.settle();
    expect(log).toEqual(["the chart failed", "flushed", "later", "the target failed"]);
  });
});

describe("a drain that throws with no `@catchError` above", () => {
  test("keeps its commit-level work after the `@mounted`s it queued", () => {
    const log: string[] = [];
    let left: { go: boolean } | undefined;
    let right: { boom: boolean } | undefined;
    class Shown extends Component {
      queued = createRef<HTMLElement>((node) => {
        if (node !== null) queueAfterCommit(() => log.push("commit work"));
      });
      @mounted
      up() {
        log.push("mounted");
      }
      render() {
        return <i ref={this.queued} />;
      }
    }
    class Left extends Component {
      @state go = false;
      self = (left = this);
      render() {
        return <b>{this.go ? <Shown /> : null}</b>;
      }
    }
    class Right extends Component {
      @state boom = false;
      self = (right = this);
      render() {
        if (this.boom) throw new Error("the render failed");
        return <u />;
      }
    }
    // Deeper than `Left`, so it renders after it in the same drain.
    class Wrap extends Component {
      render() {
        return (
          <s>
            <Right />
          </s>
        );
      }
    }
    const container = document.createElement("div");
    document.body.append(container);
    bootstrap(
      <main>
        <Left />
        <Wrap />
      </main>,
      container,
    );
    flushSync();
    (left as { go: boolean }).go = true;
    (right as { boom: boolean }).boom = true;
    expect(() => flushSync()).toThrow("the render failed");
    (right as { boom: boolean }).boom = false;
    flushSync();
    unmount(container);
    container.remove();
    expect(log).toEqual(["mounted", "commit work"]);
  });
});

describe("an unmount whose `@destroyed` throws", () => {
  test("still hands over a ref it let go of", () => {
    const r = createRef<HTMLElement>();
    class Fails extends Component {
      @destroyed
      bye() {
        throw new Error("the teardown failed");
      }
      render() {
        return <b ref={r} />;
      }
    }
    const going = document.createElement("div");
    const staying = document.createElement("div");
    document.body.append(staying);
    bootstrap(<i ref={r} />, staying);
    bootstrap(<Fails />, going);
    flushSync();
    expect(r.current?.nodeName).toBe("B");
    unmount(going);
    expect(r.current?.nodeName).toBe("I");
    unmount(staying);
    staying.remove();
  });
});

describe("a portal a pass that threw had built", () => {
  test("keeps the ref of an element in its block while the block stays", async () => {
    const x = createRef<HTMLElement>();
    const chart = createRef<HTMLCanvasElement>((node) => {
      if (node !== null) throw new Error("the chart failed");
    });
    class Modal extends Component {
      portal = this.use(Portal, () => ({ children: <input ref={x} />, target: document.body }));
      render() {
        return <i />;
      }
    }
    class Guard extends Component {
      @state go = false;
      @catchError
      caught(): boolean {
        return true;
      }
      render() {
        return this.go ? (
          <div>
            <Modal />
            <canvas ref={chart} />
          </div>
        ) : (
          <p />
        );
      }
    }
    const app = await getDOM<Guard>(<Guard />);
    await app.settle();
    app.instance.go = true;
    await app.settle();
    expect({ held: x.current?.nodeName, on: x.current?.isConnected }).toEqual({ held: "INPUT", on: true });
  });
});

describe("a ref whose `current` the app set itself", () => {
  test("tells its callback when the framework hands it the same element again", async () => {
    const told: (string | null)[] = [];
    const r = createRef<HTMLElement>((node) => told.push(node === null ? null : node.nodeName));
    const r2 = createRef<HTMLElement>();
    class App extends Component {
      @state on = true;
      render() {
        return <div ref={this.on ? r : r2} />;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    r.setCurrent(null);
    app.instance.on = false;
    await app.settle();
    app.instance.on = true;
    await app.settle();
    expect({ told, held: r.current?.nodeName }).toEqual({ told: ["DIV", null, "DIV"], held: "DIV" });
  });
});

describe("an unmount a ref's callback runs while a component renders", () => {
  test("reports an error from the app it unmounts as uncaught, never to that component", async () => {
    const caught: string[] = [];
    const reported: string[] = [];
    const listener = (event: ErrorEvent) => {
      event.preventDefault();
      reported.push((event.error as Error).message);
    };
    const widget = document.createElement("div");
    const stops = createRef<HTMLElement>((node) => {
      if (node === null) throw new Error("the widget failed to stop");
    });
    bootstrap(<b ref={stops} />, widget);
    flushSync();
    const closes = createRef<HTMLElement>((node) => {
      if (node !== null) unmount(widget);
    });
    class App extends Component {
      @state shown = false;
      @catchError
      failed(error: unknown): boolean {
        caught.push((error as Error).message);
        return true;
      }
      render() {
        return <main>{this.shown ? <i ref={closes} /> : null}</main>;
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    window.addEventListener("error", listener);
    try {
      app.instance.shown = true;
      await app.settle();
    } finally {
      window.removeEventListener("error", listener);
    }
    expect({ caught, reported }).toEqual({ caught: [], reported: ["the widget failed to stop"] });
  });
});

describe("a mount that throws with no `@catchError` above", () => {
  // A plain build keeps a subtree a render with no `@catchError` threw in — see "is handed `null` once the mount fails".
  test.runIf(COMPILED)("hands a shared ref it let go of to the element still holding it before it rethrows", () => {
    const r = createRef<HTMLElement>();
    const staying = document.createElement("div");
    document.body.append(staying);
    bootstrap(<i ref={r} />, staying);
    flushSync();
    class Broken extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the chart failed");
      });
      render() {
        return (
          <p>
            <b ref={r} />
            <canvas ref={this.chart} />
          </p>
        );
      }
    }
    const failing = document.createElement("div");
    let threw = false;
    try {
      bootstrap(<Broken />, failing);
    } catch {
      threw = true;
    }
    const held = r.current?.nodeName;
    unmount(staying);
    staying.remove();
    expect({ threw, held }).toEqual({ threw: true, held: "I" });
  });
});

describe("a shared ref a nested drain let go of as it failed, after the outer drain's commit was over", () => {
  test("is handed to the element still holding it once that drain is over", async () => {
    const told: (string | null)[] = [];
    const s = createRef<HTMLElement>((node) => told.push(node === null ? null : (node.textContent as string)));
    let rows: { two: boolean } | undefined;
    let bomb: { armed: boolean } | undefined;
    class Rows extends Component {
      @state two = true;
      self = (rows = this);
      render() {
        return (
          <ul>
            <li ref={s}>a</li>
            {this.two ? <li ref={s}>b</li> : null}
          </ul>
        );
      }
    }
    class Bomb extends Component {
      @state armed = false;
      fired = false;
      self = (bomb = this);
      render() {
        if (this.armed && !this.fired) {
          this.fired = true;
          throw new Error("the page failed");
        }
        return <p />;
      }
    }
    // Its `@updated` runs after the drain's commit is over: the drain it flushes is nested in that one.
    let late: { n: number } | undefined;
    class Late extends Component {
      @state n = 0;
      self = (late = this);
      @updated
      after() {
        if (this.n !== 1) return;
        (bomb as { armed: boolean }).armed = true;
        (rows as { two: boolean }).two = false;
        try {
          flushSync();
        } catch {
          // The page's own failure.
        }
      }
      render() {
        return <i>{this.n}</i>;
      }
    }
    class App extends Component {
      render() {
        return (
          <main>
            <Rows />
            <Bomb />
            <Late />
          </main>
        );
      }
    }
    const app = await getDOM<App>(<App />);
    await app.settle();
    (late as { n: number }).n = 1;
    try {
      await app.settle();
    } catch {
      // The page's own failure.
    }
    await app.settle();
    expect({ told, held: s.current?.textContent }).toEqual({ told: ["a", "b", "a"], held: "a" });
  });
});

describe("a drain a ref's callback runs while an unmount lets go of its element", () => {
  test("hands over a shared ref it lets go of before it returns", () => {
    const r = createRef<HTMLElement>();
    let page: { two: boolean } | undefined;
    let seen: string | null | undefined;
    class Page extends Component {
      @state two = true;
      self = (page = this);
      render() {
        return (
          <main>
            <i ref={r} />
            {this.two ? <b ref={r} /> : null}
          </main>
        );
      }
    }
    const pageRoot = document.createElement("div");
    document.body.append(pageRoot);
    bootstrap(<Page />, pageRoot);
    flushSync();
    const stops = createRef<HTMLElement>((node) => {
      if (node !== null) return;
      (page as { two: boolean }).two = false;
      flushSync();
      seen = r.current === null ? null : r.current.nodeName;
    });
    const widget = document.createElement("div");
    bootstrap(<input ref={stops} />, widget);
    flushSync();
    expect(r.current?.nodeName).toBe("B");
    unmount(widget);
    unmount(pageRoot);
    pageRoot.remove();
    expect(seen).toBe("I");
  });
});

describe("a shared ref on an element a failed mount left", () => {
  test("never goes to it: no app lives in that container", () => {
    const r = createRef<HTMLElement>();
    class Boom extends Component {
      render(): never {
        throw new Error("the mount failed");
      }
    }
    class Holder extends Component {
      render() {
        return <span ref={r} />;
      }
    }
    class Crash extends Component {
      render() {
        return (
          <p>
            <Holder />
            <Boom />
          </p>
        );
      }
    }
    const crashed = document.createElement("div");
    document.body.append(crashed);
    expect(() => bootstrap(<Crash />, crashed)).toThrow("the mount failed");
    crashed.remove();
    let other: { shown: boolean } | undefined;
    class Other extends Component {
      @state shown = true;
      self = (other = this);
      render() {
        return <main>{this.shown ? <b ref={r} /> : null}</main>;
      }
    }
    const live = document.createElement("div");
    document.body.append(live);
    bootstrap(<Other />, live);
    flushSync();
    expect(r.current?.nodeName).toBe("B");
    (other as { shown: boolean }).shown = false;
    flushSync();
    const held = r.current === null ? null : r.current.nodeName;
    unmount(live);
    live.remove();
    expect(held).toBe(null);
  });
});

describe("a container holding a live app, when another mount into it fails", () => {
  test("is still that app's page", () => {
    const r = createRef<HTMLElement>();
    class A extends Component {
      render() {
        return <a ref={r} />;
      }
    }
    class Broken extends Component {
      render(): never {
        throw new Error("the second mount failed");
      }
    }
    let other: { shown: boolean } | undefined;
    class Other extends Component {
      @state shown = true;
      self = (other = this);
      render() {
        return <main>{this.shown ? <b ref={r} /> : null}</main>;
      }
    }
    const shared = document.createElement("div");
    document.body.append(shared);
    bootstrap(<A />, shared);
    flushSync();
    // The page keeps the container off the document, its app still mounted.
    shared.remove();
    expect(() => bootstrap(<Broken />, shared)).toThrow("the second mount failed");
    const live = document.createElement("div");
    document.body.append(live);
    bootstrap(<Other />, live);
    flushSync();
    expect(r.current?.nodeName).toBe("B");
    (other as { shown: boolean }).shown = false;
    flushSync();
    const held = r.current === null ? null : r.current.nodeName;
    unmount(live);
    live.remove();
    unmount(shared);
    expect(held).toBe("A");
  });
});

describe("a shared ref a failed level let go of, while the pass builds a block off the document", () => {
  test("goes to the element of that block that took it last", async () => {
    const r = createRef<HTMLElement>((node) => {
      if (node?.nodeName === "S") throw new Error("the library refused it");
    });
    class Guard extends Component {
      @state shown = false;
      @catchError
      caught(): boolean {
        return true;
      }
      render() {
        return (
          <main>
            <i ref={r} />
            {this.shown ? (
              <div>
                <b ref={r} />
              </div>
            ) : null}
            {this.shown ? <s ref={r} /> : null}
          </main>
        );
      }
    }
    const app = await getDOM<Guard>(<Guard />);
    await app.settle();
    expect(r.current?.nodeName).toBe("I");
    app.instance.shown = true;
    await app.settle();
    expect({ held: r.current?.nodeName, on: r.current?.isConnected }).toEqual({ held: "B", on: true });
  });
});

describe("a shared ref on an element its own commit built, which other code then took out of the page", () => {
  test("goes to `null` when the other holder goes later in that commit", async () => {
    let taken: HTMLElement | null = null;
    const r = createRef<HTMLElement>((node) => {
      if (node?.nodeName === "A") taken = node;
    });
    let other: { gone: boolean } | undefined;
    class Other extends Component {
      @state gone = false;
      self = (other = this);
      render() {
        return <p>{this.gone ? null : <code ref={r} />}</p>;
      }
    }
    class Library extends Component {
      @mounted
      takeOver() {
        (taken as HTMLElement).remove();
        (other as { gone: boolean }).gone = true;
      }
      render() {
        return <span />;
      }
    }
    class App extends Component {
      @state shown = false;
      render() {
        return (
          <main>
            {this.shown ? <a ref={r} /> : null}
            {this.shown ? <Other /> : null}
            {this.shown ? <Library /> : null}
          </main>
        );
      }
    }
    const page = await getDOM<App>(<App />);
    await page.settle();
    page.instance.shown = true;
    await page.settle();
    expect({ held: r.current, taken: (taken as HTMLElement | null)?.isConnected }).toEqual({
      held: null,
      taken: false,
    });
  });
});

describe("an app whose `@mounted` throws with no `@catchError` above", () => {
  test("still lives: an element of it holds a shared ref when its container leaves the document", () => {
    const r = createRef<HTMLElement>();
    class Loud extends Component {
      @mounted
      up() {
        throw new Error("the mount callback failed");
      }
      render() {
        return <i ref={r} />;
      }
    }
    let other: { shown: boolean } | undefined;
    class Other extends Component {
      @state shown = true;
      self = (other = this);
      render() {
        return <main>{this.shown ? <b ref={r} /> : null}</main>;
      }
    }
    const tab = document.createElement("div");
    document.body.append(tab);
    expect(() => bootstrap(<Loud />, tab)).toThrow("the mount callback failed");
    tab.remove();
    const live = document.createElement("div");
    document.body.append(live);
    bootstrap(<Other />, live);
    flushSync();
    (other as { shown: boolean }).shown = false;
    flushSync();
    const held = r.current === null ? null : r.current.nodeName;
    unmount(live);
    live.remove();
    unmount(tab);
    expect(held).toBe("I");
  });
});

describe("a ref two apps in one container share, when the container is unmounted", () => {
  test("is told `null` once, never an element of the other app on its way out", () => {
    const told: (string | null)[] = [];
    const r = createRef<HTMLElement>((node) => told.push(node === null ? null : node.nodeName));
    const both = document.createElement("div");
    bootstrap(<p ref={r} />, both);
    bootstrap(<span ref={r} />, both);
    flushSync();
    expect(told).toEqual(["P", "SPAN"]);
    unmount(both);
    expect(told).toEqual(["P", "SPAN", null]);
  });
});

describe("a shared ref on an element a deferred hydration adopted, which other code took out of the page", () => {
  test("never goes back to it once the resume is over", async () => {
    const r = createRef<HTMLElement>();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    class Deferred extends Component {
      @deferHydration
      wait() {
        return gate;
      }
      render() {
        return <canvas ref={r} />;
      }
    }
    let page: { extra: boolean } | undefined;
    // Its own component: the page does not render again, which would put the canvas back.
    class Extra extends Component {
      @state extra = false;
      self = (page = this);
      render() {
        return <p>{this.extra ? <i ref={r} /> : null}</p>;
      }
    }
    class Page extends Component {
      render() {
        return (
          <main>
            <b ref={r} />
            <Deferred />
            <Extra />
          </main>
        );
      }
    }
    const server = await getDOM(<Page />);
    await server.settle();
    const html = servedMarkup(server.container, { state: false });
    server.unmount();
    const container = document.createElement("div");
    document.body.append(container);
    container.innerHTML = html;
    hydrateRoot(<Page />, container);
    await Promise.resolve();
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const canvas = container.querySelector("canvas") as HTMLElement;
    expect(r.current).toBe(canvas);
    // A library takes the canvas out of the page.
    canvas.remove();
    (page as { extra: boolean }).extra = true;
    flushSync();
    expect(r.current?.nodeName).toBe("I");
    (page as { extra: boolean }).extra = false;
    flushSync();
    const held = r.current === null ? null : r.current.nodeName;
    const back = canvas.isConnected;
    unmount(container);
    container.remove();
    expect({ held, back }).toEqual({ held: "B", back: false });
  });
});
