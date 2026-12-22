import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { getDOM } from "../test/setup";
import { Component, state, createRef, destroyed, catchError, mounted, bootstrap, unmount } from "../index";
import { flushSync } from "../testing";
import type { RefTarget } from "../base/Ref";
import { REF_SYM } from "../helpers/constants";
import { renderToString } from "../hydration/ssr";
import { hydrateRoot } from "../hydration/hydrate";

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
  test("taken out with an element beside it that holds it too, ends `null`", async () => {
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
    // The two go one after the other: the `<div>` may be handed the ref on its way out, then lets go of it.
    expect(told[told.length - 1]).toBe(null);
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
