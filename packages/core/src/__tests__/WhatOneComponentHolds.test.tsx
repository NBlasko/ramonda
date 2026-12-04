import { afterEach, describe, expect, test } from "vitest";
import { Component, Hook, bootstrap, compute, list, mounted, state, unmount } from "../index";
import { flushSync } from "../testing";
import { COMPONENT_RUNTIME, GLOBAL_RUNTIME } from "../core/runtime";
import { State } from "../reactivity/State";
import { attach, detach } from "../helpers/constants";
import { createContext } from "../base/Context";

/**
 * What a component instance holds, and what a list row does when it runs again.
 *
 * Measured in Chrome after creating 1,000 rows of five components each (js-framework-benchmark, the
 * same DOM with and without components): 1,602 B and about 42 heap objects per component. What these
 * tests pin is the part of that the framework made for nothing — and that a select of one row in a
 * thousand subscribed every row again. Each is the internal fact itself, read on purpose: an object
 * that is not allocated, or a subscription that is not written, does nothing anyone can see.
 */

const containers: HTMLElement[] = [];

function mount(node: unknown): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  containers.push(container);
  bootstrap(node as never, container);
  flushSync();
  return container;
}

afterEach(() => {
  for (const container of containers.splice(0)) {
    unmount(container);
    container.remove();
  }
});

describe("a component runtime", () => {
  /**
   * Every field it will hold is there when it is made. A field added later gives the object a new
   * hidden class, and V8 keeps the fields added after birth in a separate property array — 3.4 of
   * them per component, measured.
   */
  test("has the same fields, in the same order, from construction to teardown", () => {
    const born: string[][] = [];
    const leaves: Leaf[] = [];
    class Leaf extends Component<{ n: number }> {
      constructor(...args: ConstructorParameters<typeof Component<{ n: number }>>) {
        super(...args);
        born.push(Object.keys(this[COMPONENT_RUNTIME]));
        leaves.push(this);
      }
      render() {
        return <b>{this.props.n}</b>;
      }
    }
    class Page extends Component {
      @state n = 1;
      render() {
        return (
          <div>
            <Leaf n={this.n} />
          </div>
        );
      }
    }
    const container = mount(<Page />);
    const leaf = leaves[0];
    const keys = () => Object.keys(leaf[COMPONENT_RUNTIME]);

    expect(keys()).toEqual(born[0]);

    const page = leaf[COMPONENT_RUNTIME].parent as Page;
    page.n = 2;
    flushSync();
    expect(container.textContent).toBe("2");
    expect(keys()).toEqual(born[0]);

    unmount(container);
    expect(leaf[COMPONENT_RUNTIME].isDestroyed).toBe(true);
    expect(keys()).toEqual(born[0]);
  });

  /**
   * One object, held under both names: the two halves were made side by side in the constructor and
   * never apart, and one object is one allocation fewer per component. A hook is handed that same object
   * as its own `GLOBAL_RUNTIME`.
   */
  /**
   * What a component's signals call is the runtime itself, through `reBuild` on its prototype — no
   * closure made per component. Measured before: the closure and the scope it kept were 48 B a component.
   */
  test("is what its signals call, with reBuild on its prototype rather than on each", () => {
    let page: Page | undefined;
    class Page extends Component<{ label: string }> {
      constructor(...args: ConstructorParameters<typeof Component<{ label: string }>>) {
        super(...args);
        page = this;
      }
      @compute get shout() {
        return this.props.label.toUpperCase();
      }
      render() {
        return <p>{this.shout}</p>;
      }
    }
    mount(<Page label="a" />);
    const runtime = page![GLOBAL_RUNTIME];
    expect(Object.hasOwn(runtime, "reBuild")).toBe(false);
    expect(typeof runtime.reBuild).toBe("function");
    // Heard by the runtime and by the compute that read it.
    const signal = page![COMPONENT_RUNTIME].propsSignals?.label as unknown as {
      _listeners: Map<number | string, unknown>;
    };
    expect(signal._listeners.get(runtime.id)).toBe(runtime);
  });

  /**
   * A prop the render alone reads has no signal: a change of props renders the component again, and the
   * render reads the new value. A `@compute` reading one makes it, since the compute has to be told.
   */
  test("makes a prop's signal only for a reader that has to be told", async () => {
    let page: Page | undefined;
    class Page extends Component<{ label: string; tone: string }> {
      constructor(...args: ConstructorParameters<typeof Component<{ label: string; tone: string }>>) {
        super(...args);
        page = this;
      }
      @compute get loud() {
        return this.props.tone.toUpperCase();
      }
      render() {
        return (
          <p>
            {this.props.label} {this.loud}
          </p>
        );
      }
    }
    class Host extends Component {
      @state label = "a";
      @state tone = "x";
      render() {
        return <Page label={this.label} tone={this.tone} />;
      }
    }
    let host: Host | undefined;
    class Root extends Host {
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        host = this;
      }
    }
    const root = mount(<Root />);
    const signals = page![COMPONENT_RUNTIME].propsSignals;
    expect(signals?.label).toBeUndefined();
    expect(signals?.tone).toBeInstanceOf(State);

    host!.label = "b";
    flushSync();
    expect(root.textContent).toBe("b X");
    host!.tone = "y";
    flushSync();
    expect(root.textContent).toBe("b Y");
    expect(page![COMPONENT_RUNTIME].propsSignals?.label).toBeUndefined();
  });

  test("is one object under both names, and a hook is handed its owner's", () => {
    class Inner extends Hook {}
    let page: Page | undefined;
    class Page extends Component {
      inner = this.use(Inner);
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        page = this;
      }
      render() {
        return <p />;
      }
    }
    mount(<Page />);
    expect(page![GLOBAL_RUNTIME]).toBe(page![COMPONENT_RUNTIME]);
    expect(page!.inner[GLOBAL_RUNTIME]).toBe(page![GLOBAL_RUNTIME]);
  });

  const LISTS = [
    "mounts",
    "creates",
    "destroys",
    "watchProps",
    "deferHydrations",
    "effects",
    "updates",
    "clearReactives",
  ] as const;

  /**
   * Eight lists, and most components put nothing in any of them: they share one set of them, and each list
   * is one empty list, until something is added. Frozen, so a `push` past `addTo` throws rather than reaching
   * every component, and so does setting a list on the shared set.
   */
  test("shares one empty list until something is added, and that one cannot be pushed onto", () => {
    const made: Component[] = [];
    class Plain extends Component {
      @state n = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        made.push(this);
      }
      render() {
        return <i>{this.n}</i>;
      }
    }
    class Ready extends Plain {
      @mounted ready(): void {}
    }
    mount(
      <div>
        <Plain />
        <Plain />
        <Ready />
      </div>,
    );
    const [a, b, ready] = made;

    const plain = a[GLOBAL_RUNTIME].lifecycles;
    expect(plain).toBe(b[GLOBAL_RUNTIME].lifecycles);
    expect(Object.isFrozen(plain)).toBe(true);
    for (const name of LISTS) {
      expect(plain[name], name).toHaveLength(0);
      expect(Object.isFrozen(plain[name]), name).toBe(true);
    }

    // The one with a `@mounted` has a list of its own for it, and shares the rest.
    const own = ready[GLOBAL_RUNTIME].lifecycles;
    expect(own).not.toBe(plain);
    expect(own.mounts).toHaveLength(1);
    for (const name of LISTS.filter((name) => name !== "mounts")) {
      expect(own[name], name).toBe(plain[name]);
    }

    expect(() => (plain.effects as unknown[]).push(1)).toThrow(TypeError);
    expect(() => {
      (plain as { effects: unknown }).effects = [];
    }).toThrow(TypeError);
  });
});

describe("a component's props", () => {
  /**
   * One handler serves every component's props. What each component has of its own is the proxy and
   * a target holding the component in a private field — so the proxy still looks like an empty plain
   * object to every reflection, as it did when the target was `{}`.
   */
  test("look like an empty plain object, and read each component's own values", () => {
    const made: Shows[] = [];
    class Shows extends Component<{ label: string }> {
      constructor(...args: ConstructorParameters<typeof Component<{ label: string }>>) {
        super(...args);
        made.push(this);
      }
      render() {
        return <p>{this.props.label}</p>;
      }
    }
    const container = mount(
      <div>
        <Shows label="a" />
        <Shows label="b" />
      </div>,
    );
    expect(container.textContent).toBe("ab");

    const props = made[0].props;
    expect(Object.keys(props)).toEqual([]);
    expect(Reflect.ownKeys(props)).toEqual([]);
    expect("label" in props).toBe(false);
    expect(Object.getPrototypeOf(props)).toBe(Object.prototype);
    expect(made[0].props.label).toBe("a");
    expect(made[1].props.label).toBe("b");
    expect(() => {
      (props as { label: string }).label = "c";
    }).toThrow(/RMD004/);
  });

  /**
   * Each prop's signal is kept by its name in a store whose prototype holds nothing, so a prop may be
   * named after anything `Object.prototype` has: in `{}` its `constructor` would be found before any
   * prop of that name was read, and the prop would read `Object`.
   */
  /**
   * Frozen, sealed or made non-extensible, the props still answer like a plain object. A proxy whose
   * target can no longer be extended must report the target's REAL prototype, so the target is a plain
   * object — the component rides on it in a private field — and there is no prototype trap to lie.
   * Measured before: with a class instance as the target and a trap answering `Object.prototype`,
   * `Object.getPrototypeOf(Object.freeze(this.props))` threw a `TypeError`.
   */
  test("frozen, still answer like a plain object", () => {
    const seen: unknown[] = [];
    class Leaf extends Component<{ a: number }> {
      render() {
        Object.freeze(this.props);
        seen.push(Object.getPrototypeOf(this.props) === Object.prototype, this.props instanceof Object);
        return <i>{this.props.a}</i>;
      }
    }
    const container = mount(<Leaf a={1} />);
    expect(container.textContent).toBe("1");
    expect(seen).toEqual([true, true]);
  });

  test("named after what Object.prototype holds read what the parent passed", () => {
    const made: Named[] = [];
    type NamedProps = { constructor: string; toString: string; hasOwnProperty: string; valueOf: string };
    class Named extends Component<NamedProps> {
      constructor(...args: ConstructorParameters<typeof Component<NamedProps>>) {
        super(...args);
        made.push(this);
      }
      render() {
        const p = this.props;
        return <p>{`${p.constructor}|${p.toString}|${p.hasOwnProperty}|${p.valueOf}`}</p>;
      }
    }
    const container = mount(<Named constructor="a" toString="b" hasOwnProperty="c" valueOf="d" />);
    expect(container.textContent).toBe("a|b|c|d");
  });
});

/** Counts reads of `childNodes` on every node while `run` runs. */
function childNodesReadsDuring(run: () => void): number {
  const descriptor = Object.getOwnPropertyDescriptor(Node.prototype, "childNodes");
  if (descriptor?.get === undefined) throw new Error("childNodes is not an accessor here");
  const read = descriptor.get;
  let reads = 0;
  Object.defineProperty(Node.prototype, "childNodes", {
    ...descriptor,
    get(this: Node) {
      reads++;
      return read.call(this);
    },
  });
  try {
    run();
  } finally {
    Object.defineProperty(Node.prototype, "childNodes", descriptor);
  }
  return reads;
}

interface Item {
  id: number;
  label: string;
}

const items = (from: number, count: number): Item[] =>
  Array.from({ length: count }, (_, i) => ({ id: from + i, label: `row ${from + i}` }));

describe("rows built of components", () => {
  /**
   * The framework walks an element's children by sibling. A browser keeps the `NodeList` a
   * `childNodes` read creates on the element for as long as it lives — two per row, measured.
   */
  test("are built, updated, removed and appended without reading childNodes", () => {
    class Cell extends Component<{ text: string }> {
      render() {
        return <td>{this.props.text}</td>;
      }
    }
    class Icon extends Component {
      render() {
        return <span class="icon" />;
      }
    }
    class RowView extends Component<{ item: Item; selected: boolean }> {
      render() {
        return (
          <tr class={this.props.selected ? "danger" : ""}>
            <Cell text={String(this.props.item.id)} />
            <Cell text={this.props.item.label} />
            <td>
              <a>
                <Icon />
              </a>
            </td>
          </tr>
        );
      }
    }
    let table: Table | undefined;
    class Table extends Component {
      @state rows = items(1, 10);
      @state selected = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(item: Item) {
        return <RowView key={item.id} item={item} selected={this.selected === item.id} />;
      }
      render() {
        return (
          <table>
            <tbody>{list(this.rows, this.row)}</tbody>
          </table>
        );
      }
    }

    let container: HTMLElement | undefined;
    const reads = childNodesReadsDuring(() => {
      container = mount(<Table />);
      table!.selected = 3;
      flushSync();
      table!.rows = table!.rows.filter((row) => row.id !== 5);
      flushSync();
      table!.rows = [...table!.rows, ...items(11, 3)];
      flushSync();
    });

    expect(container!.querySelectorAll("tr")).toHaveLength(12);
    expect(container!.querySelectorAll(".icon")).toHaveLength(12);
    expect(container!.querySelector(".danger")?.textContent).toBe("3row 3");
    expect(reads).toBe(0);
  });
});

/** Counts subscriptions written to and removed from every signal while `run` runs. */
function subscriptionsDuring(run: () => void): { attached: number; detached: number } {
  const proto = State.prototype as unknown as Record<symbol, (...args: unknown[]) => void>;
  const realAttach = proto[attach];
  const realDetach = proto[detach];
  const counts = { attached: 0, detached: 0 };
  proto[attach] = function (this: unknown, ...args: unknown[]) {
    counts.attached++;
    return realAttach.apply(this, args);
  };
  proto[detach] = function (this: unknown, ...args: unknown[]) {
    counts.detached++;
    return realDetach.apply(this, args);
  };
  try {
    run();
  } finally {
    proto[attach] = realAttach;
    proto[detach] = realDetach;
  }
  return counts;
}

describe("a list row that runs again", () => {
  /**
   * Every row reads `this.selected`, so a select runs all of them — and each reads the same signal
   * it read last time. It stays subscribed: nothing is detached, nothing attached again.
   */
  test("reading what it read last time, writes no subscription", () => {
    let table: Table | undefined;
    let runs = 0;
    class Table extends Component {
      @state rows = items(1, 100);
      @state selected = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(item: Item) {
        runs++;
        return (
          <tr key={item.id} class={this.selected === item.id ? "danger" : ""}>
            <td>{item.label}</td>
          </tr>
        );
      }
      render() {
        return (
          <table>
            <tbody>{list(this.rows, this.row)}</tbody>
          </table>
        );
      }
    }
    const container = mount(<Table />);

    for (const id of [5, 7]) {
      runs = 0;
      const counts = subscriptionsDuring(() => {
        table!.selected = id;
        flushSync();
      });
      expect(container.querySelectorAll(".danger")).toHaveLength(1);
      expect(container.querySelector(".danger")?.textContent).toBe(`row ${id}`);
      // Every row ran — all of them read `selected` — and none of them touched a subscription.
      expect(runs).toBeGreaterThanOrEqual(100);
      expect(counts).toEqual({ attached: 0, detached: 0 });
    }
  });

  /**
   * A row that writes, while it runs, a signal it read last time does not mark itself: as on main, where
   * the row was detached from everything while it ran. Its subscriptions stay on now, so its own
   * listener answers nothing while the row is building.
   */
  test("that writes a signal it read last run does not ask its host to render again", () => {
    const counter = new State(0);
    let table: Table | undefined;
    let renders = 0;
    class Table extends Component {
      // One row: a second row reading the counter would be told of the write, and would ask too — as on main.
      @state rows = items(1, 1);
      @state tick = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(item: Item) {
        const seen = counter.get();
        if (this.tick > 0 && item.id === 1) counter.set(seen + 1);
        return <li key={item.id}>{item.label}</li>;
      }
      render() {
        renders++;
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    mount(<Table />);
    renders = 0;
    table!.tick = 1;
    flushSync();
    expect(renders).toBe(1);
  });

  /**
   * A row that stops reading a signal is released from it: the row that showed the detail before a
   * select does not run again when the detail changes after it.
   */
  test("that stops reading a signal is released from it", () => {
    let table: Table | undefined;
    const ran: number[] = [];
    class Table extends Component {
      @state rows = items(1, 5);
      @state selected = 2;
      @state detail = "first";
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(item: Item) {
        ran.push(item.id);
        return <li key={item.id}>{this.selected === item.id ? this.detail : item.label}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(container.textContent).toBe("row 1firstrow 3row 4row 5");

    table!.selected = 4;
    flushSync();
    expect(container.textContent).toBe("row 1row 2row 3firstrow 5");

    ran.length = 0;
    table!.detail = "second";
    flushSync();
    expect(container.textContent).toBe("row 1row 2row 3secondrow 5");
    expect(ran).toEqual([4]);
  });

  /**
   * A row whose callback throws keeps listening: what it read last time stays attached, and what it read
   * before throwing is taken up, so a change to either runs it again. Here it reads the same two signals as
   * last time, so nothing is attached or released.
   */
  test("that throws keeps listening to what it read", () => {
    let table: Table | undefined;
    class Table extends Component {
      @state rows = items(1, 3);
      @state selected = 0;
      @state broken = false;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(item: Item) {
        const selected = this.selected === item.id;
        if (item.id === 2 && this.broken) throw new Error("row 2 broke");
        return <li key={item.id}>{selected ? "*" : item.label}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    mount(<Table />);

    // Row 2 read `selected` and `broken` last time; this run reads both again and throws.
    const counts = subscriptionsDuring(() => {
      table!.broken = true;
      expect(() => flushSync()).toThrow("row 2 broke");
    });
    expect(counts.attached).toBe(0);
    expect(counts.detached).toBe(0);
  });
});

describe("a component's context", () => {
  /**
   * A component reads its parent's context object until it publishes on it. An own object for every
   * component made each one with a child a PROTOTYPE — 1.4 hidden classes and a prototype record per
   * component, measured.
   */
  test("is its parent's object while it publishes nothing", () => {
    const made: Component[] = [];
    class Leaf extends Component {
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        made.push(this);
      }
      render() {
        return <i />;
      }
    }
    class Middle extends Component {
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        made.push(this);
      }
      render() {
        return (
          <b>
            <Leaf />
          </b>
        );
      }
    }
    class Top extends Component {
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        made.push(this);
      }
      render() {
        return (
          <div>
            <Middle />
            <Leaf />
          </div>
        );
      }
    }
    mount(<Top />);
    const [top, ...below] = made;
    expect(below).toHaveLength(3);
    for (const one of below) expect(one[GLOBAL_RUNTIME].context).toBe(top[GLOBAL_RUNTIME].context);
  });

  test("is an object of its own once it provides, inheriting its parent's, and its children read that", () => {
    const [ThemeProvider, ThemeConsumer] = createContext({ theme: "dark" }, { label: "Theme" });
    const made: Component[] = [];
    class Reader extends Component {
      theme = this.use(ThemeConsumer);
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        made.push(this);
      }
      render() {
        return <i>{this.theme.theme}</i>;
      }
    }
    class Gives extends Component {
      provider = this.use(ThemeProvider, () => ({ theme: "light" }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        made.push(this);
      }
      render() {
        return <Reader />;
      }
    }
    class Top extends Component {
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        made.push(this);
      }
      render() {
        return (
          <div>
            <Gives />
          </div>
        );
      }
    }
    const container = mount(<Top />);
    const [top, gives, reader] = made;
    expect(container.textContent).toBe("light");
    expect(gives[GLOBAL_RUNTIME].context).not.toBe(top[GLOBAL_RUNTIME].context);
    expect(Object.getPrototypeOf(gives[GLOBAL_RUNTIME].context)).toBe(top[GLOBAL_RUNTIME].context);
    expect(reader[GLOBAL_RUNTIME].context).toBe(gives[GLOBAL_RUNTIME].context);
  });

  /**
   * A provides, B publishes nothing, and C is mounted later, under a condition: C looks up when it is
   * made, through B's object — which is A's — and finds A's value.
   */
  test("reaches a component mounted later, through a parent that provides nothing", () => {
    const [ThemeProvider, ThemeConsumer] = createContext({ theme: "dark" }, { label: "Theme" });
    class C extends Component {
      theme = this.use(ThemeConsumer);
      render() {
        return <i>{this.theme.theme}</i>;
      }
    }
    let b: B | undefined;
    class B extends Component {
      @state open = false;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        b = this;
      }
      render() {
        return <p>{this.open ? <C /> : null}</p>;
      }
    }
    class A extends Component {
      provider = this.use(ThemeProvider, () => ({ theme: "light" }));
      render() {
        return <B />;
      }
    }
    const container = mount(<A />);
    expect(container.textContent).toBe("");
    b!.open = true;
    flushSync();
    expect(container.textContent).toBe("light");
  });

  test("a sibling's publish is not seen beside it", () => {
    const [ThemeProvider, ThemeConsumer] = createContext({ theme: "dark" }, { label: "Theme" });
    class Gives extends Component {
      provider = this.use(ThemeProvider, () => ({ theme: "light" }));
      render() {
        return <i>given</i>;
      }
    }
    class Beside extends Component {
      theme = this.use(ThemeConsumer);
      render() {
        return <i>{this.theme.theme}</i>;
      }
    }
    const container = mount(
      <div>
        <Gives />
        <Beside />
      </div>,
    );
    expect(container.textContent).toBe("givendark");
  });

  /**
   * The same context provided by a parent and again by its child is nesting, not a second Provider on
   * one component: the child reads its parent's object, which has the key as its OWN, until the child
   * publishes on an object of its own.
   */
  test("provided again below is nesting, and the inner value is read below it", () => {
    const [ThemeProvider, ThemeConsumer] = createContext({ theme: "dark" }, { label: "Theme" });
    class Reader extends Component {
      theme = this.use(ThemeConsumer);
      render() {
        return <i>{this.theme.theme}</i>;
      }
    }
    class Inner extends Component {
      provider = this.use(ThemeProvider, () => ({ theme: "inner" }));
      render() {
        return <Reader />;
      }
    }
    class Outer extends Component {
      provider = this.use(ThemeProvider, () => ({ theme: "outer" }));
      render() {
        return (
          <div>
            <Reader />
            <Inner />
          </div>
        );
      }
    }
    const container = mount(<Outer />);
    expect(container.textContent).toBe("outerinner");
  });
});

describe("a first render", () => {
  /**
   * An empty parent is not proof that every node coming in is new: code outside the framework can hold a
   * node the framework owns somewhere else — a hand-made portal, a drag library. Brought back while
   * focused, it keeps the focus, as main's walk keeps it: the path that skips that walk is taken only
   * when no node coming in is attached anywhere.
   */
  test.each([
    ["last", false],
    ["first", true],
  ])("a node moved out by hand and focused keeps its focus when it is brought back %s", (_where, fieldFirst) => {
    class Field extends Component {
      render() {
        return <input id="moved-field" />;
      }
    }
    let page: Page | undefined;
    class Page extends Component {
      @state show = false;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        page = this;
      }
      render() {
        return fieldFirst ? (
          <div id="moved-host">
            <Field />
            {this.show ? <span /> : null}
          </div>
        ) : (
          <div id="moved-host">
            {this.show ? <span /> : null}
            <Field />
          </div>
        );
      }
    }
    const container = mount(<Page />);
    const input = container.querySelector("#moved-field") as HTMLInputElement;
    const elsewhere = document.createElement("div");
    document.body.appendChild(elsewhere);
    elsewhere.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);

    page!.show = true;
    flushSync();

    expect(input.parentNode).toBe(container.querySelector("#moved-host"));
    expect(document.activeElement).toBe(input);
    elsewhere.remove();
  });

  /**
   * Every node of a first render is new, so nothing is in order to keep: they go in, in order, and the
   * walk that keeps what is already in place — and protects the focus while it moves things — is not
   * taken. It reads `document.activeElement` before it moves anything; a first render reads it never.
   */
  test("puts every node in, in order, without the walk that keeps nodes in place", () => {
    const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, "activeElement");
    if (descriptor?.get === undefined) throw new Error("activeElement is not an accessor here");
    const read = descriptor.get;
    let reads = 0;
    Object.defineProperty(Document.prototype, "activeElement", {
      ...descriptor,
      get(this: Document) {
        reads++;
        return read.call(this);
      },
    });
    class Cell extends Component<{ text: string }> {
      render() {
        return <td>{this.props.text}</td>;
      }
    }
    let container: HTMLElement | undefined;
    try {
      container = mount(
        <table>
          <tbody>
            <tr>
              <Cell text="a" />
              <Cell text="b" />
              <Cell text="c" />
            </tr>
          </tbody>
        </table>,
      );
    } finally {
      Object.defineProperty(Document.prototype, "activeElement", descriptor);
    }
    expect(container.querySelector("tr")?.textContent).toBe("abc");
    expect(reads).toBe(0);
  });
});
