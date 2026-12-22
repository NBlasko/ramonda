import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { getDOM } from "../test/setup";
import { renderToString } from "../hydration/ssr";
import { hydrateRoot } from "../hydration/hydrate";
import { state, mounted, deferHydration, catchError } from "../base/decorators";
import { Component } from "../base/Component";
import { createRef, type Ref } from "../base/Ref";
import { list } from "../base/list";
import { flushSync } from "../testing";

/**
 * A node some other code puts into an element the render owns — a chart library's `<canvas>` in a
 * `<div ref>` — stays there through the renders after it, on a page the client built and on one it
 * adopted from the server alike.
 *
 * The two used to differ. A render remembers the children it placed in an element, so a child it did
 * not place is not its business; hydration remembered nothing, so the first update after it read the
 * page and took out the `<canvas>` as a child the render no longer names. Measured before the fix: the
 * adopted page lost it in six of the nine shapes below and in the deferred one without the compiler, and
 * in three of the nine with it.
 *
 * A library is started from `@mounted` or from the ref's own callback. A ref's callback ran before the
 * element's children were built or adopted, so the callback's node stood where they were still to go. Measured before the fix: on a page adopted from the server, every shape without the compiler —
 * the walk met the node as markup the server sent, reported RMD007 and the first update took it out —
 * and seven with it; on a page the client built with the compiler, five shapes, the element's text hole
 * taking the node for its own text node: removed for the children, or written into and the text lost.
 * The element's own text is read back in every case for that reason.
 *
 * Now the callback runs once the children are in place, and `current` is set before them as it always
 * was. The library's node is never taken out of the element, not even to be put back — a node taken out
 * of a live page is not the same node to it — and a compiled element whose text turns into children
 * keeps it too (`TextTurns`).
 */

/** The component under test, set when it mounts, so each case can change its state. */
let current: Library | undefined;

/** Where the library puts its node: after the element's own children, or before them. */
let where: "append" | "prepend" = "append";

/** Where the library is started: once the component is mounted, or when the ref is handed its element. */
let from: "mounted" | "ref" = "mounted";

/** True while the server renders, for the one case whose server markup differs from the client's. */
let onServer = false;

/** Lets `Deferred` hydrate. */
let release: () => void = () => {};

/** A component handing one of its elements to a library that is not Ramonda. */
abstract class Library extends Component {
  @state n = 0;
  host = createRef<HTMLDivElement>((host) => {
    if (host !== null && from === "ref" && !onServer) draw(host);
  });

  @mounted({ env: "client" })
  start() {
    current = this;
    if (from === "mounted") draw(this.host.current!);
  }
}

/** False while `ownText` renders a shape with no library at all. */
let drawing = true;

/** What the library does with the element it is handed. */
function draw(host: HTMLElement) {
  if (!drawing) return;
  const canvas = document.createElement("canvas");
  if (where === "append") host.appendChild(canvas);
  else host.insertBefore(canvas, host.firstChild);
  removed.length = 0;
  watching = new MutationObserver((records) => {
    for (const record of records) removed.push(...record.removedNodes);
  });
  watching.observe(host, { childList: true });
}

/**
 * Watches the element the library drew in since it drew. Its node must never leave it, not even for a
 * moment: taken out of a live page and put back, an `<iframe>` loads again and a custom element is
 * disconnected.
 */
let watching: MutationObserver | undefined;
const removed: Node[] = [];

/** Whether the library's node was taken out of its element at any point since it was drawn. */
function everTakenOut(canvas: HTMLCanvasElement) {
  for (const record of watching?.takeRecords() ?? []) removed.push(...record.removedNodes);
  watching?.disconnect();
  return removed.includes(canvas);
}

class Empty extends Library {
  render() {
    return <div ref={this.host} title={String(this.n)} />;
  }
}

class OwnElement extends Library {
  render() {
    return (
      <div ref={this.host}>
        <b>{this.n}</b>
      </div>
    );
  }
}

class OwnText extends Library {
  render() {
    return <div ref={this.host}>{String(this.n)}</div>;
  }
}

class TwoTexts extends Library {
  render() {
    return (
      <div ref={this.host}>
        {`a${this.n}`}
        {`b${this.n}`}
      </div>
    );
  }
}

class Conditional extends Library {
  render() {
    return <div ref={this.host}>{this.n === 1 ? <i>shown</i> : null}</div>;
  }
}

class Reordered extends Library {
  render() {
    const x = <i key="x">x</i>;
    const y = <b key="y">y</b>;
    return <div ref={this.host}>{this.n === 1 ? [x, y] : [y, x]}</div>;
  }
}

class Label extends Component<{ n: number }> {
  render() {
    return <b>{this.props.n}</b>;
  }
}

class OwnComponent extends Library {
  render() {
    return (
      <div ref={this.host}>
        <Label n={this.n} />
      </div>
    );
  }
}

class OwnList extends Library {
  row(k: number) {
    return <i key={k}>{k}</i>;
  }
  render() {
    return <div ref={this.host}>{list(this.n === 1 ? [1, 2] : [1], this.row)}</div>;
  }
}

class TextTurns extends Library {
  render() {
    return <div ref={this.host}>{this.n === 1 ? <i>shown</i> : "idle"}</div>;
  }
}

class GainsComponent extends Library {
  render() {
    return <div ref={this.host}>{this.n === 1 ? <Label n={1} /> : null}</div>;
  }
}

class GainsList extends Library {
  row(k: number) {
    return <i key={k}>{k}</i>;
  }
  render() {
    return <div ref={this.host}>{this.n === 1 ? list([1, 2], this.row) : null}</div>;
  }
}

class TextToComponent extends Library {
  render() {
    return <div ref={this.host}>{this.n === 1 ? <Label n={1} /> : "idle"}</div>;
  }
}

class Nested extends Library {
  render() {
    return (
      <section>
        <div>
          <div ref={this.host}>{this.n === 1 ? "one" : null}</div>
        </div>
      </section>
    );
  }
}

class Deferred extends Library {
  @deferHydration
  wait() {
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  }
  render() {
    return <div ref={this.host} title={String(this.n)} />;
  }
}

const shapes = [
  Empty,
  OwnElement,
  OwnText,
  TwoTexts,
  Conditional,
  TextTurns,
  Reordered,
  OwnComponent,
  OwnList,
  GainsComponent,
  GainsList,
  TextToComponent,
  Nested,
];

/** Every pending render, `@mounted` and timer the cases start. */
async function flush() {
  for (let i = 0; i < 4; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Two updates, the second undoing the shape the first made, and what the host holds after each. */
async function update(read: () => unknown) {
  const seen = [];
  for (const n of [1, 2]) {
    current!.n = n;
    await flush();
    seen.push(read());
  }
  return seen;
}

/**
 * The text the shape's element shows for `n` = 0, 1 and 2 with no library in it: what it must still show
 * with one. A `<canvas>` holds no text, so the element's `textContent` is its own children's.
 */
async function ownText(Shape: (typeof shapes)[number]) {
  drawing = false;
  try {
    const { container } = await getDOM(<Shape />);
    await flush();
    const texts = [current!.host.current!.textContent];
    texts.push(...((await update(() => current!.host.current!.textContent)) as string[]));
    container.remove();
    return texts;
  } finally {
    drawing = true;
  }
}

/** The diagnostics hydration reported, by code. */
const reported: string[] = [];
const collect = (event: Event) => {
  const code = ((event as CustomEvent).detail?.message as string | undefined)?.match(/^\[(RMD\d+)\]/)?.[1];
  if (code) reported.push(code);
};

/** Served, then adopted: the container holding the server's markup, after hydration. */
async function adopt(component: () => unknown) {
  onServer = true;
  const html = await renderToString(component() as never);
  onServer = false;
  const container = document.createElement("div");
  document.body.appendChild(container);
  container.innerHTML = html;
  hydrateRoot(component() as never, container);
  await flush();
  return container;
}

describe("a node another library put into an element survives its renders", () => {
  beforeEach(() => {
    current = undefined;
    reported.length = 0;
    window.addEventListener("ramonda:dev-log", collect);
  });
  afterEach(() => {
    where = "append";
    from = "mounted";
    window.removeEventListener("ramonda:dev-log", collect);
  });

  for (const [started, placed] of [
    ["mounted", "append"],
    ["mounted", "prepend"],
    ["ref", "append"],
    ["ref", "prepend"],
  ] as const) {
    for (const Shape of shapes) {
      test(`${Shape.name}, ${placed}ed from ${started}, on a page the client built`, async () => {
        where = placed;
        from = started;
        const texts = await ownText(Shape);
        const { container } = await getDOM(<Shape />);
        await flush();
        const host = current!.host.current!;
        const canvas = host.querySelector("canvas")!;
        // Where the library put it, among the element's own children — those there when it ran: a ref is
        // handed a built element before its children are built.
        if (started === "mounted") expect(placed === "append" ? host.lastChild : host.firstChild).toBe(canvas);
        else expect(canvas).not.toBeNull();

        expect(host.textContent).toBe(texts[0]);

        const seen = await update(() => [canvas.parentNode === host && container.contains(host), host.textContent]);
        expect(seen).toEqual([
          [true, texts[1]],
          [true, texts[2]],
        ]);
        expect(everTakenOut(canvas)).toBe(false);
      });

      test(`${Shape.name}, ${placed}ed from ${started}, on a page adopted from the server`, async () => {
        where = placed;
        from = started;
        const texts = await ownText(Shape);
        const container = await adopt(() => <Shape />);
        // The library's node is not markup the server sent.
        expect(reported).toEqual([]);
        const host = current!.host.current!;
        const canvas = host.querySelector("canvas")!;
        // Where the library put it, among the element's own children: the server's are there when it runs.
        expect(placed === "append" ? host.lastChild : host.firstChild).toBe(canvas);
        // Adopted, not rebuilt: the server's element is the one the library was handed.
        expect(container.contains(host)).toBe(true);

        expect(host.textContent).toBe(texts[0]);

        const seen = await update(() => [canvas.parentNode === host && container.contains(host), host.textContent]);
        expect(seen).toEqual([
          [true, texts[1]],
          [true, texts[2]],
        ]);
        expect(everTakenOut(canvas)).toBe(false);
        container.remove();
      });
    }
  }

  test("an element whose hydration waits, once it resumes", async () => {
    const container = await adopt(() => <Deferred />);
    release();
    await flush();
    await flush();
    const host = current!.host.current!;
    const canvas = host.querySelector("canvas")!;
    expect(canvas).not.toBeNull();

    const seen = await update(() => canvas.parentNode === host);
    expect(seen).toEqual([true, true]);
    container.remove();
  });
});

describe("what the server sent and the client did not render", () => {
  /**
   * Hydration records what it adopted only when it adopted everything there was. A node it did not
   * claim is markup nobody owns, and the first update reads the page and takes it out, as it did
   * before the record — a record would keep it forever, as a node some other code had put there.
   */
  class Stale extends Library {
    render() {
      return (
        <div ref={this.host}>
          <b>{this.n}</b>
          {onServer ? <i>stale</i> : null}
        </div>
      );
    }
  }

  test("is taken out on the first update", async () => {
    const container = await adopt(() => <Stale />);
    const host = current!.host.current!;
    expect(host.querySelector("i")).not.toBeNull();

    current!.n = 1;
    await flush();
    expect(host.querySelector("i")).toBeNull();
    expect(host.querySelector("b")!.textContent).toBe("1");
    container.remove();
  });
});

/**
 * A ref's callback, on every path that writes an element: built with it, built by a later update,
 * adopted from the server — and, run under the compiler as well, built inside a compiled block.
 */
describe("a ref's callback", () => {
  /** Serves and adopts `make()`, or builds it in the browser. */
  async function place(on: "client" | "server", make: () => unknown) {
    if (on === "server") return adopt(make);
    const { container } = await getDOM(make() as never);
    await flush();
    return container;
  }

  for (const on of ["client", "server"] as const) {
    test(`finds its element's children, on a page ${on === "client" ? "the client built" : "adopted from the server"}`, async () => {
      const found: boolean[] = [];
      class Form extends Component {
        @state shown = false;
        field = createRef<HTMLDivElement>((host) => {
          if (host !== null && !onServer) found.push(host.querySelector("input") !== null);
        });
        later = createRef<HTMLDivElement>((host) => {
          if (host !== null && !onServer) found.push(host.querySelector("input") !== null);
        });
        @mounted({ env: "client" })
        start() {
          this.shown = true;
        }
        render() {
          return (
            <form>
              <div ref={this.field}>
                <input aria-label="first" />
              </div>
              {this.shown ? (
                <div ref={this.later}>
                  <input aria-label="second" />
                </div>
              ) : null}
            </form>
          );
        }
      }
      const container = await place(on, () => <Form />);
      await flush();
      // The first element is built or adopted with the page, the second by the update `@mounted` starts.
      expect(found).toEqual([true, true]);
      container.remove();
    });

    test(`is handed each element one ref is on, on a page ${on === "client" ? "the client built" : "adopted from the server"}`, async () => {
      const handed: string[] = [];
      class Items extends Component {
        watch = createRef<HTMLLIElement>((item) => {
          if (item !== null && !onServer) handed.push(item.textContent ?? "");
        });
        render() {
          return (
            <ul>
              <li ref={this.watch}>a</li>
              <li ref={this.watch}>b</li>
            </ul>
          );
        }
      }
      const container = await place(on, () => <Items />);
      expect(handed).toEqual(["a", "b"]);
      container.remove();
    });
  }

  for (const on of ["client", "server"] as const) {
    const page = on === "client" ? "the client built" : "adopted from the server";

    test(`that throws reaches the nearest @catchError around its element, on a page ${page}`, async () => {
      const section = createRef<HTMLElement>();
      class Widget extends Component {
        canvas = createRef<HTMLCanvasElement>((node) => {
          if (node !== null && !onServer) throw new Error("the library failed to start");
        });
        render() {
          return <canvas ref={this.canvas} />;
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
          return this.failed ? <p>no chart</p> : <Widget />;
        }
      }
      class Page extends Component {
        render() {
          return (
            <section ref={section}>
              <h1>sales</h1>
              <Guard />
            </section>
          );
        }
      }
      const container = await place(on, () => <Page />);
      await flush();
      // The guard around the widget took it; the page around the guard is untouched.
      expect(container.querySelector("section")).toBe(section.current);
      expect(container.querySelector("section")?.textContent).toBe("salesno chart");
      container.remove();
    });

    test(`runs before the component after its element is built, on a page ${page}`, async () => {
      let measured: string | undefined;
      const read: (string | undefined)[] = [];
      class Reader extends Component {
        render() {
          if (!onServer) read.push(measured);
          return <p>{String(measured)}</p>;
        }
      }
      const probe = () =>
        createRef<HTMLDivElement>((node) => {
          if (node !== null && !onServer) measured = "measured";
        });
      // Beside it: a block of its own. After it in one template: a children hole, and a lone hole.
      class Beside extends Component {
        probe = probe();
        render() {
          return (
            <main>
              <div ref={this.probe} />
              <Reader />
            </main>
          );
        }
      }
      class InAnElement extends Component {
        probe = probe();
        render() {
          return (
            <main>
              <div ref={this.probe} />
              <section>
                <Reader />
              </section>
            </main>
          );
        }
      }
      class InALoneHole extends Component {
        probe = probe();
        reader = <Reader />;
        render() {
          return (
            <main>
              <div ref={this.probe} />
              <b>{this.reader}</b>
            </main>
          );
        }
      }
      for (const Page of [Beside, InAnElement, InALoneHole]) {
        measured = undefined;
        const container = await place(on, () => <Page />);
        container.remove();
      }
      // Its own element done, the callback has run: each component built after it reads what it wrote.
      expect(read).toEqual(["measured", "measured", "measured"]);
    });
  }

  for (const on of ["client", "server"] as const) {
    test(`runs for an element inside before the element around it, on a page ${on === "client" ? "the client built" : "adopted from the server"}`, async () => {
      const order: string[] = [];
      class Chart extends Component {
        outer = createRef<HTMLDivElement>((node) => {
          if (node !== null && !onServer) order.push("outer");
        });
        inner = createRef<HTMLCanvasElement>((node) => {
          if (node !== null && !onServer) order.push("inner");
        });
        render() {
          return (
            <section>
              <div ref={this.outer}>
                <p>
                  <canvas ref={this.inner} />
                </p>
                <b>{String(order.length)}</b>
              </div>
            </section>
          );
        }
      }
      const container = await place(on, () => <Chart />);
      expect(order).toEqual(["inner", "outer"]);
      container.remove();
    });
  }

  for (const on of ["client", "server"] as const) {
    test(`finds the components inside its element built, on a page ${on === "client" ? "the client built" : "adopted from the server"}`, async () => {
      const seen: string[] = [];
      class Row extends Component {
        render() {
          return <p>{String("row")}</p>;
        }
      }
      class Card extends Component {
        box = createRef<HTMLDivElement>((node) => {
          if (node !== null && !onServer) seen.push(node.textContent ?? "");
        });
        render() {
          return (
            <div ref={this.box}>
              <Row />
              <b>{String("end")}</b>
            </div>
          );
        }
      }
      const container = await place(on, () => <Card />);
      expect(seen).toEqual(["rowend"]);
      container.remove();
    });
  }

  test("is not left holding an element a pass that threw took out", async () => {
    const told: (HTMLElement | null)[] = [];
    const host: (HTMLDivElement | null)[] = [];
    let caught: unknown;
    let started: Ref<HTMLElement> | undefined;
    class Fails extends Component {
      // Started, and thrown away with the rest of the component.
      started = (started =
        createRef<HTMLElement>((node) => {
          told.push(node);
        }));
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the library failed to start");
      });
      // Still waiting for its children when one of theirs throws.
      host = createRef<HTMLDivElement>((node) => {
        host.push(node);
      });
      render() {
        return (
          <div ref={this.host}>
            <i ref={this.started} />
            <canvas ref={this.chart} />
          </div>
        );
      }
    }
    class Shell extends Component {
      @state failed = false;
      @catchError
      caught(error: unknown): boolean {
        caught = error;
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Fails />;
      }
    }
    const { container } = await getDOM(<Shell />);
    await flush();
    expect(container.textContent).toBe("failed");
    expect((caught as Error).message).toBe("the library failed to start");
    // The callback that ran was handed its element, and then `null`: the element went with the pass.
    expect(told[0]).toBeInstanceOf(HTMLElement);
    expect(told[told.length - 1]).toBe(null);
    expect(started?.current).toBe(null);

    // The next element built hands its ref over as ever.
    const later: unknown[] = [];
    class Next extends Component {
      box = createRef<HTMLDivElement>((node) => {
        if (node !== null) later.push(node);
      });
      render() {
        return <div ref={this.box} />;
      }
    }
    await getDOM(<Next />);
    expect(later).toHaveLength(1);
    // Whatever the waiting callback was handed of the `<div>` thrown away, it was handed `null` after.
    expect(host.filter((node) => node !== null)).toHaveLength(host.filter((node) => node === null).length);
  });

  test("with no `current`, set on an element a pass that threw took out, is handed `null`", async () => {
    const handed: (string | null)[] = [];
    const target = {
      setCurrent(node: HTMLElement | null) {
        handed.push(node === null ? null : node.nodeName);
      },
    };
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the library failed to start");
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
    class Guard extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>no chart</p> : <Fails />;
      }
    }
    const { container } = await getDOM(<Guard />);
    await flush();
    expect(container.textContent).toBe("no chart");
    expect(handed).toEqual(["I", null]);
  });

  test("handed an element a pass that threw took out, goes back to the element still holding it", async () => {
    const told: (string | null)[] = [];
    const shared = createRef<HTMLElement>((node) => {
      told.push(node === null ? null : node.nodeName);
    });
    class Fails extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the library failed to start");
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
        return this.failed ? <p>no chart</p> : <Fails />;
      }
    }
    let show: () => void = () => {};
    class Page extends Component {
      @state shown = false;
      self = (show = () => (this.shown = true));
      render() {
        return (
          <main>
            <b ref={shared} />
            {this.shown ? <Guard /> : null}
          </main>
        );
      }
    }
    const { container } = await getDOM(<Page />);
    show();
    await flush();
    expect(container.textContent).toBe("no chart");
    // The `<i>` was handed over and went with the pass; the `<b>` holds the ref again, and its callback knows.
    // Without the compiler the `<i>` is taken out as any element is, and its callback is handed `null` first.
    expect(told.slice(0, 2)).toEqual(["B", "I"]);
    expect(told.slice(2).filter((name) => name !== null)).toEqual(["B"]);
    expect(told[told.length - 1]).toBe("B");
    expect(shared.current).toBe(container.querySelector("b"));
  });

  for (const on of ["client", "server"] as const) {
    test(`on an element and on one inside it hands over the one it holds, as an update leaves it, on a page ${on === "client" ? "the client built" : "adopted from the server"}`, async () => {
      const handed: string[] = [];
      const shared = createRef<HTMLElement>((node) => {
        if (node !== null && !onServer) handed.push(node.nodeName);
      });
      class Nested extends Component {
        render() {
          return (
            <section ref={shared}>
              <div ref={shared} />
            </section>
          );
        }
      }
      let again: () => void = () => {};
      class Holder extends Component {
        @state n = 0;
        self = (again = () => this.n++);
        render() {
          return (
            <main data-n={String(this.n)}>
              <Nested />
            </main>
          );
        }
      }
      const container = await place(on, () => <Holder />);
      // The one inside was set last: `current` holds it, and the callback is handed it.
      expect(shared.current?.nodeName).toBe("DIV");
      expect(handed).toEqual(["DIV"]);
      // An update leaves it as it was.
      again();
      await flush();
      expect(shared.current?.nodeName).toBe("DIV");
      expect(handed).toEqual(["DIV"]);
      container.remove();
    });
  }

  test("taken by an element whose pass throws goes back to the element it held", async () => {
    const told: (string | null)[] = [];
    const shared = createRef<HTMLElement>((node) => {
      told.push(node === null ? null : node.nodeName);
    });
    class Sub extends Component {
      chart = createRef<HTMLCanvasElement>((node) => {
        if (node !== null) throw new Error("the library failed to start");
      });
      render() {
        return (
          <section ref={shared}>
            <b ref={shared}>
              <canvas ref={this.chart} />
            </b>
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
        return this.failed ? <p>no chart</p> : <Sub />;
      }
    }
    let show: () => void = () => {};
    let again: () => void = () => {};
    class Page extends Component {
      @state big = false;
      @state n = 0;
      self = ((show = () => (this.big = true)), (again = () => this.n++));
      render() {
        return (
          <main data-n={String(this.n)}>
            <div ref={shared} />
            {this.big ? <Guard /> : null}
          </main>
        );
      }
    }
    const { container } = await getDOM(<Page />);
    expect(told).toEqual(["DIV"]);
    show();
    await flush();
    again();
    await flush();
    expect(container.textContent).toBe("no chart");
    // The `<div>` still carries it, and the callback was last handed it — never the `<section>`, nor one
    // element twice in a row. Without the compiler the error reaches the guard once the `<b>` is built, so
    // its callback was handed the `<b>`, and `null` as the `<b>` went.
    expect(shared.current).toBe(container.querySelector("div"));
    expect(told[told.length - 1]).toBe("DIV");
    expect(told).not.toContain("SECTION");
    expect(told.every((name, i) => i === 0 || name !== told[i - 1])).toBe(true);
  });

  test("handed back to an element whose callback is still waiting, is handed to it once", async () => {
    const told: (string | null)[] = [];
    const shared = createRef<HTMLElement>((node) => {
      told.push(node === null ? null : node.nodeName);
    });
    let other: Other | undefined;
    class Other extends Component {
      @state on = false;
      self = (other = this);
      render() {
        return <p>{this.on ? <em ref={shared} /> : null}</p>;
      }
    }
    class Late extends Component {
      inner = createRef<HTMLElement>((node) => {
        if (node === null || other === undefined) return;
        // While the `<section>` waits for its children: an `<em>` takes the ref, and is taken out.
        other.on = true;
        flushSync();
        other.on = false;
        flushSync();
      });
      render() {
        return (
          <section ref={shared}>
            <i ref={this.inner} />
          </section>
        );
      }
    }
    await getDOM(<Other />);
    await getDOM(<Late />);
    expect(told).toEqual(["EM", "SECTION"]);
    expect(shared.current?.nodeName).toBe("SECTION");
  });

  test("set on an element that is not new is handed over at once, inside a pass still building", async () => {
    const order: string[] = [];
    let other: Other | undefined;
    class Other extends Component {
      @state which = 0;
      first = createRef<HTMLElement>();
      second = createRef<HTMLElement>((node) => {
        if (node !== null) order.push("second");
      });
      self = (other = this);
      render() {
        return <em ref={this.which === 0 ? this.first : this.second} />;
      }
    }
    class Late extends Component {
      outer = createRef<HTMLElement>();
      inner = createRef<HTMLDivElement>((node) => {
        if (node === null || other === undefined) return;
        // An update, run from a callback while the `<section>` around it is still being built.
        other.which = 1;
        flushSync();
        order.push("after the update");
      });
      render() {
        return (
          <section ref={this.outer}>
            <div ref={this.inner} />
          </section>
        );
      }
    }
    await getDOM(<Other />);
    await getDOM(<Late />);
    expect(order).toEqual(["second", "after the update"]);
  });

  test("that throws lets go of the refs whose callbacks never ran", async () => {
    const after = createRef<HTMLParagraphElement>();
    class Throws extends Component {
      first = createRef<HTMLDivElement>((host) => {
        if (host !== null) throw new Error("the library failed to start");
      });
      render() {
        return (
          <div ref={this.first}>
            <p ref={after}>after</p>
          </div>
        );
      }
    }
    class Shell extends Component {
      @state failed = false;
      @catchError
      caught(): boolean {
        this.failed = true;
        return true;
      }
      render() {
        return this.failed ? <p>failed</p> : <Throws />;
      }
    }
    const { container } = await getDOM(<Shell />);
    await flush();
    expect(container.textContent).toBe("failed");
    // The `<p>` it was set to is not on the page: nothing may keep reaching for it.
    expect(after.current).toBeNull();
  });
});
