import { describe, test, expect, beforeEach, vi } from "vitest";
import { getDOM } from "../test/setup";
import { state, destroyed, created } from "../base/decorators";
import { Component } from "../base/Component";
import { componentsIn } from "../core/DiffAndMerge";
import { list, type RamondaNode } from "../index";
import { resetDiagnostics } from "../debug/diagnostics";
import { CHILD_RECORD, WRITTEN_FROM } from "../helpers/constants";

/**
 * Two sibling components answering the SAME key.
 *
 * User error, and reported as `RMD002` — but the page keeps both, on every render. A region is matched
 * by its owner, which IS the key when the parent wrote one, so two of them answer one owner: the first
 * child takes the first region, the second the next, in order. Neither is torn down and built again, and
 * neither is left on the page once its child is gone.
 */

let gone: string[] = [];

beforeEach(() => {
  resetDiagnostics();
  gone = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("two components with the same key", () => {
  test("the parent's re-render keeps both, each with its own instance", async () => {
    class Row extends Component<{ label: string }> {
      @destroyed
      say(): void {
        gone.push(this.props.label);
      }

      render() {
        return <li>{this.props.label}</li>;
      }
    }

    class Table extends Component {
      @state pass = 0;

      render() {
        return (
          <ul id="rows">
            {[<Row key="a" label={`first-${this.pass}`} />, <Row key="a" label={`second-${this.pass}`} />]}
          </ul>
        );
      }
    }

    const { container, settle } = await getDOM(<Table />);
    const rows = container.querySelector("#rows")!;
    const table = componentsIn(container).find((c) => c.constructor.name === "Table") as unknown as {
      pass: number;
    };

    expect(rows.children).toHaveLength(2);
    const instances = componentsIn(container).filter((c) => c.constructor.name === "Row");

    for (let pass = 1; pass <= 3; pass++) {
      table.pass = pass;
      await settle();

      // Two rows are rendered, so two are on the page — however many passes have run.
      expect(rows.children).toHaveLength(2);
      expect([...rows.children].map((el) => el.textContent)).toEqual([`first-${pass}`, `second-${pass}`]);

      // The same two instances, in their order: none torn down, none built again.
      expect(gone).toEqual([]);
      expect(componentsIn(container).filter((c) => c.constructor.name === "Row")).toEqual(instances);
    }
  });
});

describe("two components with the same key, one of them gone", () => {
  test("the one no child takes is torn down, and its node goes", async () => {
    class Row extends Component<{ label: string }> {
      @destroyed
      say(): void {
        gone.push(this.props.label);
      }

      render() {
        return <li>{this.props.label}</li>;
      }
    }

    class Table extends Component {
      @state both = true;

      render() {
        return (
          <ul id="rows">
            {this.both
              ? [<Row key="a" label="first" />, <Row key="a" label="second" />]
              : [<Row key="a" label="first" />]}
          </ul>
        );
      }
    }

    const { container, settle } = await getDOM(<Table />);
    const table = componentsIn(container).find((c) => c.constructor.name === "Table") as unknown as {
      both: boolean;
    };
    const [first] = componentsIn(container).filter((c) => c.constructor.name === "Row");
    table.both = false;
    await settle();

    expect({
      gone,
      shown: [...container.querySelectorAll("li")].map((li) => li.textContent),
      rows: componentsIn(container).filter((c) => c.constructor.name === "Row"),
    }).toEqual({ gone: ["second"], shown: ["first"], rows: [first] });
  });
});

describe("two rows with the same key in a list that moved", () => {
  test("each clean row keeps its node: one found where it stood, the other through the keys", async () => {
    const x = { key: "x" };
    const a1 = { key: "a" };
    const a2 = { key: "a" };
    const z = { key: "z" };

    class Table extends Component {
      @state items = [x, a1, a2, z];

      row(item: { key: string }) {
        return <li key={item.key}>{item.key}</li>;
      }

      render() {
        return <ul id="rows">{list(this.items, this.row)}</ul>;
      }
    }

    const { container, settle } = await getDOM(<Table />);
    const rows = container.querySelector("#rows")!;
    const before = Array.from(rows.children);
    const table = componentsIn(container).find((c) => c.constructor.name === "Table") as unknown as Table;
    // `z` moves first, so the keys are indexed; the first `a` stays where it stood, the second moves.
    table.items = [z, a1, x, a2];
    await settle();
    const after = Array.from(rows.children);
    expect(after.map((li) => before.indexOf(li))).toEqual([3, 1, 0, 2]);
  });
});

describe("two clean rows with the same key show their own content", () => {
  type Item = { key: string; label: string };
  const item = (key: string, label: string): Item => ({ key, label });

  async function labelsAfter(first: Item[], second: Item[]) {
    class Table extends Component {
      @state items = first;

      row(entry: Item) {
        return <li key={entry.key}>{entry.label}</li>;
      }

      render() {
        return <ul id="rows">{list(this.items, this.row)}</ul>;
      }
    }

    const { container, settle } = await getDOM(<Table />);
    const rows = container.querySelector("#rows")!;
    const table = componentsIn(container).find((c) => c.constructor.name === "Table") as unknown as Table;
    table.items = second;
    await settle();
    return Array.from(rows.children).map((li) => li.textContent);
  }

  const one = item("a", "one");
  const two = item("a", "two");
  const three = item("a", "three");
  const x = item("x", "x");
  const z = item("z", "z");

  test("when they swap", async () => {
    expect(await labelsAfter([one, two], [two, one])).toEqual(["two", "one"]);
  });

  test("when three of them rotate", async () => {
    expect(await labelsAfter([one, two, three], [three, one, two])).toEqual(["three", "one", "two"]);
  });

  test("when another row moves ahead of them", async () => {
    expect(await labelsAfter([one, two, x], [x, one, two])).toEqual(["x", "one", "two"]);
  });

  test("when a row after them changes", async () => {
    expect(await labelsAfter([one, two, x], [one, two, item("x", "x2")])).toEqual(["one", "two", "x2"]);
  });

  test("when a row is added after them", async () => {
    expect(await labelsAfter([one, two], [one, two, item("c", "c")])).toEqual(["one", "two", "c"]);
  });

  test("when rows around them move", async () => {
    expect(await labelsAfter([x, one, two, z], [z, one, x, two])).toEqual(["z", "one", "x", "two"]);
  });
});

/**
 * What a shared key needs is paid only where a key is shared: once a swap builds the key index, it is one write a
 * key, and each child found at its own place takes it without a lookup. Counted in Map operations per row — the
 * difference between a 1,000-row and a 10-row list, over 990 — as wall time under jsdom swings more than the cost.
 * Three: the index's write, and two the rest of the render pays per keyed child.
 */
describe("a keyed swap with no key shared", () => {
  class Rows extends Component<{ ids: number[] }> {
    render() {
      return (
        <ul>
          {this.props.ids.map((id) => (
            <li key={id}>{id}</li>
          ))}
        </ul>
      );
    }
  }
  class Swap extends Component {
    @state ids: number[] = [];
    render() {
      return <Rows ids={this.ids} />;
    }
  }

  const mapWork = async (n: number): Promise<number> => {
    const app = await getDOM<Swap>(<Swap />);
    app.instance.ids = Array.from({ length: n }, (_, i) => i);
    await app.settle();
    const swapped = [...app.instance.ids];
    [swapped[1], swapped[n - 2]] = [swapped[n - 2], swapped[1]];
    const { get, set, delete: remove } = Map.prototype;
    let calls = 0;
    Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
      calls++;
      return get.call(this, key);
    };
    Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      calls++;
      return set.call(this, key, value);
    };
    Map.prototype.delete = function (this: Map<unknown, unknown>, key: unknown) {
      calls++;
      return remove.call(this, key);
    };
    try {
      app.instance.ids = swapped;
      await app.settle();
    } finally {
      Map.prototype.get = get;
      Map.prototype.set = set;
      Map.prototype.delete = remove;
    }
    expect(app.container.querySelectorAll("li")[1].textContent).toBe(String(n - 2));
    app.unmount();
    return calls;
  };

  test("costs a row that stayed in place three Map operations", async () => {
    const perRow = ((await mapWork(1000)) - (await mapWork(10))) / 990;
    expect(perRow).toBeCloseTo(3, 1);
  });
});

/**
 * Of a key two nodes share, a child takes the first node of that key it could be — one of its own kind. A node of
 * another kind under the same key is no earlier claim on it: the child at its own place keeps its own node.
 */
describe("a key two nodes of different kinds share", () => {
  class Mixed extends Component {
    @state moved = false;
    children(): RamondaNode[] {
      const b = <b key="c">c</b>;
      const span = <span key="a">span</span>;
      const p = <p key="a">p</p>;
      return this.moved ? [b, span, p] : [p, span];
    }
    render() {
      return <div>{this.children()}</div>;
    }
  }

  class Swapped extends Component {
    @state swapped = false;
    children(): RamondaNode[] {
      const span = <span key="a">span</span>;
      const p = <p key="a">p</p>;
      return this.swapped ? [span, p] : [p, span];
    }
    render() {
      return <div>{this.children()}</div>;
    }
  }

  /**
   * The same tag under one key, built by two components: the one the caller passed in is never the component's own
   * (see core/origin.ts), so a search for one kind does not walk the other's node out of reach. Swapped, both keep
   * their node.
   */
  test("finds each child's own node when two builders' spans under one key swap", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    class Panel extends Component<{ given: RamondaNode }> {
      @state swapped = false;
      children(): RamondaNode[] {
        const own = <span key="a">own</span>;
        return this.swapped ? [this.props.given, own] : [own, this.props.given];
      }
      render() {
        return <div>{this.children()}</div>;
      }
    }
    class Caller extends Component {
      render() {
        return <Panel given={<span key="a">given</span>} />;
      }
    }
    const app = await getDOM<Caller>(<Caller />);
    const spans = () => Array.from(app.container.querySelectorAll("span"));
    const [own, given] = spans();
    const panel = componentsIn(app.container).find((instance) => instance instanceof Panel) as Panel;
    panel.swapped = true;
    await app.settle();
    expect({
      texts: spans().map((span) => span.textContent),
      kept: spans()[0] === given && spans()[1] === own,
    }).toEqual({
      texts: ["given", "own"],
      kept: true,
    });
    app.unmount();
  });

  test("finds each child's own node when the two swap", async () => {
    const app = await getDOM<Swapped>(<Swapped />);
    const span = app.container.querySelector("span");
    const p = app.container.querySelector("p");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    app.instance.swapped = true;
    await app.settle();
    expect({
      span: app.container.querySelector("span") === span,
      p: app.container.querySelector("p") === p,
      order: Array.from(app.container.querySelector("div")!.children, (child) => child.tagName),
    }).toEqual({ span: true, p: true, order: ["SPAN", "P"] });
    app.unmount();
  });

  test("leaves each child its own node", async () => {
    const app = await getDOM<Mixed>(<Mixed />);
    const span = app.container.querySelector("span");
    const p = app.container.querySelector("p");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    app.instance.moved = true;
    await app.settle();
    expect({
      span: app.container.querySelector("span") === span,
      p: app.container.querySelector("p") === p,
    }).toEqual({ span: true, p: true });
    app.unmount();
  });
});

/**
 * A component row's region holds the vnode it was written from — the row's props, children and handlers — for the
 * next render to find it by. Once the row is gone, the region lets go of it, as a plain row's element does: a region
 * something still reaches would otherwise keep every row's tree alive.
 */
describe("a component row that is let go of", () => {
  class Cell extends Component<{ id: number }> {
    render() {
      return <li>{this.props.id}</li>;
    }
  }
  class Cells extends Component {
    @state ids = [1, 2, 3];
    @state tick = 0;
    cell(id: number) {
      return <Cell key={id} id={id} />;
    }
    render() {
      return <ul data-tick={this.tick}>{list(this.ids, this.cell)}</ul>;
    }
  }
  type Entry = { entries?: Entry[]; instance?: unknown; [WRITTEN_FROM]?: unknown };
  const rowRegions = (ul: Element): Entry[] => {
    const record = (ul as unknown as { [CHILD_RECORD]: Entry[] })[CHILD_RECORD];
    return record.flatMap((entry) => entry.entries ?? []).filter((entry) => entry.instance !== undefined);
  };

  test("lets go of the vnode it was written from", async () => {
    const app = await getDOM<Cells>(<Cells />);
    // A render that keeps every row as it is: each region is then marked with its row's vnode.
    app.instance.tick++;
    await app.settle();
    const regions = rowRegions(app.container.querySelector("ul") as Element);
    const marked = regions.filter((region) => region[WRITTEN_FROM] !== undefined).length;

    app.instance.ids = [];
    await app.settle();
    expect({ marked, after: regions.filter((region) => region[WRITTEN_FROM] !== undefined).length }).toEqual({
      marked: 3,
      after: 0,
    });
    app.unmount();
  });
});

/**
 * Of a key two component rows share, a row takes the first region of that key holding its own component. A region of
 * another component under the same key is no earlier claim on it: reordered, each row keeps its own instance.
 */
describe("a key two rows of different components share", () => {
  const built: string[] = [];
  class A extends Component<{ id: number }> {
    // A field set as the instance is made: one entry each time this component is built.
    made = built.push("A");
    render() {
      return <i>a</i>;
    }
  }
  class B extends Component<{ id: number }> {
    // A field set as the instance is made: one entry each time this component is built.
    made = built.push("B");
    render() {
      return <u>b</u>;
    }
  }
  type Kind = { id: number; kind: "a" | "b" };
  class Kinds extends Component {
    @state rows: Kind[] = [
      { id: 1, kind: "a" },
      { id: 1, kind: "b" },
    ];
    row(row: Kind) {
      return row.kind === "a" ? <A key={row.id} id={row.id} /> : <B key={row.id} id={row.id} />;
    }
    render() {
      return <div>{list(this.rows, this.row)}</div>;
    }
  }

  test("reordered as new objects, each row keeps its own instance", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = await getDOM<Kinds>(<Kinds />);
    built.length = 0;
    app.instance.rows = [
      { id: 1, kind: "b" },
      { id: 1, kind: "a" },
    ];
    await app.settle();
    expect({ built, shown: app.container.querySelector("div")!.textContent }).toEqual({ built: [], shown: "ba" });
    app.unmount();
  });
});

/**
 * A key shared by many rows — `key={row.status}` — costs each row about the same however many share it. A new row put
 * in front takes the first node of its key, and each row behind it of that key finds in one step that its own node
 * was taken, instead of searching every node of the key. Counted as reads of the mark a row's node carries
 * (`WRITTEN_FROM`) per row, 300 rows against 3,000: equal per row when linear, ten times more when every row searches.
 */
describe("a key shared by many rows", () => {
  type Status = { id: number; status: number };
  class Statuses extends Component {
    @state rows: Status[] = [];
    row(row: Status) {
      return <li key={row.status}>{row.id}</li>;
    }
    render() {
      return <ul>{list(this.rows, this.row)}</ul>;
    }
  }

  const readsPerRow = async (n: number): Promise<number> => {
    const app = await getDOM<Statuses>(<Statuses />);
    app.instance.rows = Array.from({ length: n }, (_, i) => ({ id: i, status: i % 3 }));
    await app.settle();
    // The mark is stored through a setter, so each read of it is counted.
    const marks = new WeakMap<object, unknown>();
    let reads = 0;
    Object.defineProperty(Node.prototype, WRITTEN_FROM, {
      configurable: true,
      get(this: object) {
        reads++;
        return marks.get(this);
      },
      set(this: object, value: unknown) {
        marks.set(this, value);
      },
    });
    // Moved onto the setter: the mark each node already carries.
    for (const li of app.container.querySelectorAll("li")) {
      const own = Object.getOwnPropertyDescriptor(li, WRITTEN_FROM);
      if (own !== undefined) {
        delete (li as unknown as Record<symbol, unknown>)[WRITTEN_FROM];
        marks.set(li, own.value);
      }
    }
    try {
      app.instance.rows = [{ id: -1, status: 0 }, ...app.instance.rows];
      await app.settle();
    } finally {
      delete (Node.prototype as unknown as Record<symbol, unknown>)[WRITTEN_FROM];
    }
    expect(app.container.querySelectorAll("li")).toHaveLength(n + 1);
    app.unmount();
    return reads / n;
  };

  /**
   * A row put in front whose key no node has builds the index first; the new row behind it then takes the first node
   * of the shared key, and the row that node was written from finds it taken — and is built, not handed a taken one.
   */
  test("a row whose node a new row took after the index was built is built again, in its place", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = await getDOM<Statuses>(<Statuses />);
    const [a, b] = [
      { id: 1, status: 7 },
      { id: 2, status: 7 },
    ];
    app.instance.rows = [a, b];
    await app.settle();
    app.instance.rows = [{ id: 0, status: 9 }, { id: 3, status: 7 }, a, b];
    await app.settle();
    expect(Array.from(app.container.querySelectorAll("li"), (li) => li.textContent)).toEqual(["0", "3", "1", "2"]);
    app.unmount();
  });

  test("costs each row the same whether 300 or 3,000 share three keys", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const small = await readsPerRow(300);
    const large = await readsPerRow(3000);
    expect(large).toBeLessThan(small * 1.5);
  });
});

/**
 * Component rows sharing one key, reversed as the same objects: each clean row finds the region it was written from
 * in one step, however many share the key. Counted as reads of a region's mark (`WRITTEN_FROM`) per row, 200 rows
 * against 2,000: equal per row when each row looks once, ten times more when each searches the regions waiting.
 */
describe("component rows that share one key, reversed", () => {
  class Cell extends Component<{ n: number }> {
    render() {
      return <i>{this.props.n}</i>;
    }
  }
  type Item = { id: number };
  class Cells extends Component {
    @state rows: Item[] = [];
    @state tick = 0;
    row(row: Item) {
      return <Cell key="shared" n={row.id} />;
    }
    render() {
      return <div data-tick={this.tick}>{list(this.rows, this.row)}</div>;
    }
  }
  type Entry = { entries?: Entry[]; instance?: unknown; [WRITTEN_FROM]?: unknown };

  const readsPerRow = async (n: number): Promise<number> => {
    const app = await getDOM<Cells>(<Cells />);
    app.instance.rows = Array.from({ length: n }, (_, i) => ({ id: i }));
    await app.settle();
    // A render that keeps every row: each region is then marked with its row's vnode.
    app.instance.tick++;
    await app.settle();
    const div = app.container.querySelector("div") as unknown as { [CHILD_RECORD]: Entry[] };
    const regions = div[CHILD_RECORD].flatMap((entry) => entry.entries ?? []).filter((e) => e.instance !== undefined);
    // Each mark moved off its region onto a counting accessor, so every read of it is seen.
    const marks = new WeakMap<object, unknown>();
    for (const region of regions) {
      marks.set(region, region[WRITTEN_FROM]);
      delete region[WRITTEN_FROM];
    }
    let reads = 0;
    Object.defineProperty(Object.prototype, WRITTEN_FROM, {
      configurable: true,
      get(this: object) {
        if (marks.has(this)) reads++;
        return marks.get(this);
      },
      set(this: object, value: unknown) {
        marks.set(this, value);
      },
    });
    try {
      app.instance.rows = [...app.instance.rows].reverse();
      await app.settle();
    } finally {
      delete (Object.prototype as unknown as Record<symbol, unknown>)[WRITTEN_FROM];
    }
    expect(app.container.querySelectorAll("i")).toHaveLength(n);
    app.unmount();
    return reads / n;
  };

  /**
   * Two new rows in front take the first two regions of the key, in order; the row whose region one of them took
   * takes the next, as every later child of a shared key does — none is skipped for a fresh one.
   */
  test("a clean row whose region a new row took takes the next one, in order", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let made = 0;
    class Numbered extends Component<{ n: number }> {
      // A field set as the instance is made: which instance shows which row.
      readonly made = made++;
      render() {
        return <i>{`${this.made}:${this.props.n}`}</i>;
      }
    }
    class Shared extends Component {
      @state rows: Item[] = [];
      @state tick = 0;
      row(row: Item) {
        return <Numbered key="shared" n={row.id} />;
      }
      render() {
        return <div data-tick={this.tick}>{list(this.rows, this.row)}</div>;
      }
    }
    const app = await getDOM<Shared>(<Shared />);
    const [a, b, c] = [{ id: 1 }, { id: 2 }, { id: 3 }];
    app.instance.rows = [a, b, c];
    await app.settle();
    app.instance.tick++;
    await app.settle();
    app.instance.rows = [{ id: 8 }, { id: 9 }, b, c];
    await app.settle();
    expect(Array.from(app.container.querySelectorAll("i"), (i) => i.textContent)).toEqual(["0:8", "1:9", "2:2", "3:3"]);
    app.unmount();
  });

  test("costs each row the same whether 200 or 2,000 share the key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const small = await readsPerRow(200);
    const large = await readsPerRow(2000);
    expect({ counted: small > 0, linear: large < small * 1.5 }).toEqual({ counted: true, linear: true });
  });
});

/**
 * Rows of two kinds sharing one key, all new objects, reversed: each row's search for a node or region of its own
 * kind goes on from where the last one of that kind stopped, so it does not walk past the other kind's again. Counted
 * per row, 200 rows against 2,000 — as reads of `nodeType` for elements, which the kind test reads first, and of a region's
 * `definition` for components.
 */
describe("rows of two kinds that share one key, reversed as new objects", () => {
  type Row = { id: number; first: boolean };
  class A extends Component<{ n: number }> {
    render() {
      return <i>{this.props.n}</i>;
    }
  }
  class B extends Component<{ n: number }> {
    render() {
      return <u>{this.props.n}</u>;
    }
  }
  class Elements extends Component {
    @state rows: Row[] = [];
    row(row: Row) {
      return row.first ? <i key="shared">{row.id}</i> : <u key="shared">{row.id}</u>;
    }
    render() {
      return <div>{list(this.rows, this.row)}</div>;
    }
  }
  class Components extends Component {
    @state rows: Row[] = [];
    row(row: Row) {
      return row.first ? <A key="shared" n={row.id} /> : <B key="shared" n={row.id} />;
    }
    render() {
      return <div>{list(this.rows, this.row)}</div>;
    }
  }
  const rows = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: i, first: i < n / 2 }));
  const reversedCopies = (from: Row[]): Row[] => [...from].reverse().map((row) => ({ ...row }));

  const nodeTypeReadsPerRow = async (n: number): Promise<number> => {
    const app = await getDOM<Elements>(<Elements />);
    app.instance.rows = rows(n);
    await app.settle();
    const real = Object.getOwnPropertyDescriptor(Node.prototype, "nodeType") as PropertyDescriptor;
    let reads = 0;
    Object.defineProperty(Node.prototype, "nodeType", {
      configurable: true,
      get(this: Node) {
        reads++;
        return (real.get as () => number).call(this);
      },
    });
    try {
      app.instance.rows = reversedCopies(app.instance.rows);
      await app.settle();
    } finally {
      Object.defineProperty(Node.prototype, "nodeType", real);
    }
    expect(app.container.querySelectorAll("i, u")).toHaveLength(n);
    app.unmount();
    return reads / n;
  };

  type Entry = { entries?: Entry[]; instance?: unknown; definition?: unknown };
  const definitionReadsPerRow = async (n: number): Promise<number> => {
    const app = await getDOM<Components>(<Components />);
    app.instance.rows = rows(n);
    await app.settle();
    const div = app.container.querySelector("div") as unknown as { [CHILD_RECORD]: Entry[] };
    const regions = div[CHILD_RECORD].flatMap((entry) => entry.entries ?? []).filter((e) => e.instance !== undefined);
    // Each region's definition moved onto a counting accessor, so every read of it is seen.
    const definitions = new WeakMap<object, unknown>();
    for (const region of regions) {
      definitions.set(region, region.definition);
      delete region.definition;
    }
    let reads = 0;
    Object.defineProperty(Object.prototype, "definition", {
      configurable: true,
      get(this: object) {
        if (definitions.has(this)) reads++;
        return definitions.get(this);
      },
      set(this: object, value: unknown) {
        definitions.set(this, value);
      },
    });
    try {
      app.instance.rows = reversedCopies(app.instance.rows);
      await app.settle();
    } finally {
      delete (Object.prototype as unknown as Record<string, unknown>).definition;
    }
    expect(app.container.querySelectorAll("i, u")).toHaveLength(n);
    app.unmount();
    return reads / n;
  };

  test("costs each element row the same whether 200 or 2,000 share the key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const small = await nodeTypeReadsPerRow(200);
    const large = await nodeTypeReadsPerRow(2000);
    expect({ counted: small > 0, linear: large < small * 1.5 }).toEqual({ counted: true, linear: true });
  });

  test("costs each component row the same whether 200 or 2,000 share the key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const small = await definitionReadsPerRow(200);
    const large = await definitionReadsPerRow(2000);
    expect({ counted: small > 0, linear: large < small * 1.5 }).toEqual({ counted: true, linear: true });
  });
});

/**
 * A new component row under a key rows of another component share takes none of their regions: it is built, and
 * each of theirs stays with a row of its own component — none is destroyed while its component is still shown.
 */
describe("a row of another component under a key two rows share", () => {
  test("is built, and both rows of the other component keep their instance", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const gone: number[] = [];
    let made = 0;
    class Kept extends Component {
      // A field set as the instance is made: which instance shows which row.
      readonly made = made++;
      @destroyed
      leave() {
        gone.push(this.made);
      }
      render() {
        return <i>{`kept ${this.made}`}</i>;
      }
    }
    class Other extends Component {
      render() {
        return <u>other</u>;
      }
    }
    type Row = { id: number; other: boolean };
    class Rows extends Component {
      @state rows: Row[] = [
        { id: 1, other: false },
        { id: 2, other: false },
      ];
      row(row: Row) {
        return row.other ? <Other key="x" /> : <Kept key="x" />;
      }
      render() {
        return <div>{list(this.rows, this.row)}</div>;
      }
    }
    const app = await getDOM<Rows>(<Rows />);
    const [first, second] = app.instance.rows;
    app.instance.rows = [{ id: 3, other: true }, first, second];
    await app.settle();
    expect({ shown: app.container.textContent, gone }).toEqual({ shown: "otherkept 0kept 1", gone: [] });
    app.unmount();
  });
});

/**
 * The same holds when the key had one region or one node: a child of another kind put in front of it is built, and
 * the region or node stays with the child of its own kind.
 */
describe("a child of another kind in front of the one region or node of its key", () => {
  test("is built, and the component behind it keeps its instance", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const gone: string[] = [];
    let made = 0;
    class Kept extends Component {
      readonly made = made++;
      @destroyed
      leave() {
        gone.push(`kept ${this.made}`);
      }
      render() {
        return <i>{`kept ${this.made}`}</i>;
      }
    }
    class Other extends Component {
      render() {
        return <u>other</u>;
      }
    }
    type Row = { id: number; other: boolean };
    class Rows extends Component {
      @state rows: Row[] = [{ id: 1, other: false }];
      row(row: Row) {
        return row.other ? <Other key="x" /> : <Kept key="x" />;
      }
      render() {
        return <div>{list(this.rows, this.row)}</div>;
      }
    }
    const app = await getDOM<Rows>(<Rows />);
    const [first] = app.instance.rows;
    app.instance.rows = [{ id: 2, other: true }, first];
    await app.settle();
    expect({ shown: app.container.textContent, gone }).toEqual({ shown: "otherkept 0", gone: [] });
    app.unmount();
  });

  test("is built, and the element behind it keeps its node", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    class Pair extends Component {
      @state both = false;
      children(): RamondaNode[] {
        const kept = <i key="x">kept</i>;
        return this.both ? [<u key="x">other</u>, kept] : [kept];
      }
      render() {
        return <div>{this.children()}</div>;
      }
    }
    const app = await getDOM<Pair>(<Pair />);
    const kept = app.container.querySelector("i");
    app.instance.both = true;
    await app.settle();
    expect({ shown: app.container.textContent, same: app.container.querySelector("i") === kept }).toEqual({
      shown: "otherkept",
      same: true,
    });
    app.unmount();
  });
});

/**
 * A component that changes at its key is replaced in order: the one leaving is destroyed before the one arriving is
 * created — a page that changes at its key (a route) relies on it, so two of its pages never stand at once.
 */
describe("a component that changes at its key", () => {
  test("is destroyed before the one that takes its place is created", async () => {
    const order: string[] = [];
    class Leaving extends Component {
      @destroyed
      leave() {
        order.push("leaving destroyed");
      }
      render() {
        return <i>leaving</i>;
      }
    }
    class Arriving extends Component {
      @created
      arrive() {
        order.push("arriving created");
      }
      render() {
        return <u>arriving</u>;
      }
    }
    class Page extends Component {
      @state other = false;
      render() {
        return <div>{this.other ? <Arriving key="page" /> : <Leaving key="page" />}</div>;
      }
    }
    const app = await getDOM<Page>(<Page />);
    app.instance.other = true;
    await app.settle();
    expect({ shown: app.container.textContent, order }).toEqual({
      shown: "arriving",
      order: ["leaving destroyed", "arriving created"],
    });
    app.unmount();
  });

  /** Two regions under the key, and the child that arrives is of another component: one is replaced, in order. */
  test("is destroyed before its successor is created when two regions share the key", async () => {
    const order: string[] = [];
    class Leaving extends Component {
      @destroyed
      leave() {
        order.push("leaving destroyed");
      }
      render() {
        return <i>leaving</i>;
      }
    }
    class Arriving extends Component {
      @created
      arrive() {
        order.push("arriving created");
      }
      render() {
        return <u>arriving</u>;
      }
    }
    class Page extends Component {
      @state other = false;
      children(): RamondaNode[] {
        return this.other ? [<Arriving key="page" />] : [<Leaving key="page" />, <Leaving key="page" />];
      }
      render() {
        return <div>{this.children()}</div>;
      }
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = await getDOM<Page>(<Page />);
    app.instance.other = true;
    await app.settle();
    expect(order.indexOf("leaving destroyed")).toBeLessThan(order.indexOf("arriving created"));
    app.unmount();
  });

  /**
   * Regions of two components under the key, and a third arrives in front of a child of one of them: the region no
   * later child wants is replaced, in order, and the wanted one stays with its child. A child already placed is not
   * a later one.
   */
  test("replaces the region no later child wants, in order, and leaves the wanted one", async () => {
    const order: string[] = [];
    let made = 0;
    const named = (name: string) =>
      class extends Component {
        readonly made = made++;
        @created
        arrive() {
          order.push(`${name}${this.made} created`);
        }
        @destroyed
        leave() {
          order.push(`${name}${this.made} destroyed`);
        }
        render() {
          return <i>{`${name}${this.made}`}</i>;
        }
      };
    const [A, B, C] = [named("a"), named("b"), named("c")];
    class Page extends Component {
      @state step = 0;
      children(): RamondaNode[] {
        if (this.step === 0) return [<A key="page" />, <B key="page" />];
        if (this.step === 1) return [<C key="page" />, <A key="page" />];
        return [<A key="page" />, <C key="page" />];
      }
      render() {
        return <div>{this.children()}</div>;
      }
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = await getDOM<Page>(<Page />);
    order.length = 0;
    app.instance.step = 1;
    await app.settle();
    const swapped = [...order];
    order.length = 0;
    app.instance.step = 2;
    await app.settle();
    expect({ swapped, again: order, shown: app.container.textContent }).toEqual({
      // B leaves before C arrives; A keeps its instance.
      swapped: ["b1 destroyed", "c2 created"],
      // A stays first and keeps its instance; C is the same instance, moved.
      again: [],
      shown: "a0c2",
    });
    app.unmount();
  });

  test("counts no child already placed as a later one", async () => {
    const order: string[] = [];
    let made = 0;
    class A extends Component {
      readonly made = made++;
      @destroyed
      leave() {
        order.push(`a${this.made} destroyed`);
      }
      render() {
        return <i>{`a${this.made}`}</i>;
      }
    }
    class C extends Component {
      @created
      arrive() {
        order.push("c created");
      }
      render() {
        return <u>c</u>;
      }
    }
    class Page extends Component {
      @state step = 0;
      children(): RamondaNode[] {
        return this.step === 0 ? [<A key="page" />, <A key="page" />] : [<A key="page" />, <C key="page" />];
      }
      render() {
        return <div>{this.children()}</div>;
      }
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = await getDOM<Page>(<Page />);
    app.instance.step = 1;
    await app.settle();
    expect({ order, shown: app.container.textContent }).toEqual({ order: ["a1 destroyed", "c created"], shown: "a0c" });
    app.unmount();
  });

  /** Only a later child of the leaving one's own component keeps it: one of a third component under the key does not. */
  test("is replaced in order when the children after it under the key are of another component", async () => {
    const order: string[] = [];
    class Leaving extends Component {
      @destroyed
      leave() {
        order.push("leaving destroyed");
      }
      render() {
        return <i>leaving</i>;
      }
    }
    class Arriving extends Component {
      @created
      arrive() {
        order.push("arriving created");
      }
      render() {
        return <u>arriving</u>;
      }
    }
    class Third extends Component {
      render() {
        return <b>third</b>;
      }
    }
    class Page extends Component {
      @state other = false;
      children(): RamondaNode[] {
        return this.other ? [<Arriving key="page" />, <Third key="page" />] : [<Leaving key="page" />];
      }
      render() {
        return <div>{this.children()}</div>;
      }
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = await getDOM<Page>(<Page />);
    app.instance.other = true;
    await app.settle();
    expect(order).toEqual(["leaving destroyed", "arriving created"]);
    app.unmount();
  });
});

/**
 * Every row of a list switching to another component at its key — a table put into editing — costs each row the
 * same however many switch: whether a later row takes the leaving component's region is answered from one table of
 * the level's owners, made once. Counted as Map operations per row, 200 rows against 2,000.
 */
describe("every row of a list switching component at its key", () => {
  type Row = { id: number };
  class View extends Component<{ id: number }> {
    render() {
      return <i>{this.props.id}</i>;
    }
  }
  class Edit extends Component<{ id: number }> {
    render() {
      return <u>{this.props.id}</u>;
    }
  }
  class Table extends Component {
    @state rows: Row[] = [];
    @state editing = false;
    row(row: Row) {
      return this.editing ? <Edit key={row.id} id={row.id} /> : <View key={row.id} id={row.id} />;
    }
    render() {
      return <div>{list(this.rows, this.row)}</div>;
    }
  }
  const mapWorkPerRow = async (n: number): Promise<number> => {
    const app = await getDOM<Table>(<Table />);
    app.instance.rows = Array.from({ length: n }, (_, id) => ({ id }));
    await app.settle();
    const { get, set, has } = Map.prototype;
    let calls = 0;
    Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
      calls++;
      return get.call(this, key);
    };
    Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      calls++;
      return set.call(this, key, value);
    };
    Map.prototype.has = function (this: Map<unknown, unknown>, key: unknown) {
      calls++;
      return has.call(this, key);
    };
    try {
      app.instance.editing = true;
      await app.settle();
    } finally {
      Map.prototype.get = get;
      Map.prototype.set = set;
      Map.prototype.has = has;
    }
    expect(app.container.querySelectorAll("u")).toHaveLength(n);
    app.unmount();
    return calls / n;
  };

  test("costs each row the same whether 200 or 2,000 switch", async () => {
    const small = await mapWorkPerRow(200);
    const large = await mapWorkPerRow(2000);
    expect({ counted: small > 0, linear: large < small * 1.5 }).toEqual({ counted: true, linear: true });
  });
});

/**
 * The rule for one key, against a model of it, over random changes: children placed in order; each takes the first
 * free region of its own component; with none, it replaces — the old destroyed before it is created — the first
 * region, in order, of a component with more regions left than later children want; with none to spare, it is
 * built; the regions no child took are destroyed at the end. The model's lifecycle order and which instance shows
 * in which place must be what the page does.
 */
describe("the regions of one key, against a model", () => {
  test("place, replace, build and retire as the model does, over random changes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const log: string[] = [];
    let made = 0;
    const named = (name: string) =>
      class extends Component {
        readonly made = made++;
        @created
        arrive() {
          log.push(`+${this.made}`);
        }
        @destroyed
        leave() {
          log.push(`-${this.made}`);
        }
        render() {
          return <i>{`${name}${this.made}`}</i>;
        }
      };
    const kinds = { a: named("a"), b: named("b"), c: named("c"), d: named("d") };
    type Kind = keyof typeof kinds;
    class Page extends Component {
      @state shown: Kind[] = [];
      children(): RamondaNode[] {
        return this.shown.map((kind) => {
          const C = kinds[kind];
          return <C key="k" />;
        });
      }
      render() {
        return <div>{this.children()}</div>;
      }
    }

    // The model: which instance each child ends with, and the lifecycle in order.
    const model = (before: { kind: Kind; id: number }[], after: Kind[], next: number) => {
      const free = before.map((region) => ({ ...region, taken: false }));
      const events: string[] = [];
      const placed: string[] = [];
      after.forEach((kind, i) => {
        const own = free.find((region) => !region.taken && region.kind === kind);
        if (own !== undefined) {
          own.taken = true;
          placed.push(`${kind}${own.id}`);
          return;
        }
        const left = (k: Kind) => free.filter((region) => !region.taken && region.kind === k).length;
        const wanted = (k: Kind) => after.slice(i + 1).filter((later) => later === k).length;
        const spare = free.find((region) => !region.taken && left(region.kind) > wanted(region.kind));
        const id = next++;
        if (spare !== undefined) {
          spare.taken = true;
          events.push(`-${spare.id}`);
        }
        events.push(`+${id}`);
        placed.push(`${kind}${id}`);
      });
      for (const region of free) if (!region.taken) events.push(`-${region.id}`);
      return { events, placed };
    };

    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pick = (n: number) =>
      Array.from({ length: n }, () => (["a", "b", "c", "d"] as Kind[])[Math.floor(random() * 4)]);
    const wrong: string[] = [];
    for (let run = 0; run < 400; run++) {
      const app = await getDOM<Page>(<Page />);
      const before = pick(Math.floor(random() * 7));
      const after = pick(Math.floor(random() * 7));
      app.instance.shown = before;
      await app.settle();
      const regions = Array.from(app.container.querySelectorAll("i"), (i) => {
        const text = i.textContent as string;
        return { kind: text[0] as Kind, id: Number(text.slice(1)) };
      });
      const expected = model(regions, after, made);
      log.length = 0;
      app.instance.shown = after;
      await app.settle();
      const placed = Array.from(app.container.querySelectorAll("i"), (i) => i.textContent);
      if (JSON.stringify({ events: log, placed }) !== JSON.stringify(expected)) {
        wrong.push(
          `${before.join("")} -> ${after.join("")}: got ${JSON.stringify({ events: log, placed })}, model ${JSON.stringify(expected)}`,
        );
      }
      app.unmount();
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});

/**
 * The same rule with rows that did not change: a list's row whose item is the same object keeps the region it was
 * written from while that region is free, and no region a later unchanged row was written from is ever spare.
 */
describe("the regions of one key with unchanged rows, against a model", () => {
  test("place, replace, build and retire as the model does, over random changes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const log: string[] = [];
    let made = 0;
    const named = (name: string) =>
      class extends Component {
        readonly made = made++;
        @created
        arrive() {
          log.push(`+${this.made}`);
        }
        @destroyed
        leave() {
          log.push(`-${this.made}`);
        }
        render() {
          return <i>{`${name}${this.made}`}</i>;
        }
      };
    const kinds = { a: named("a"), b: named("b"), c: named("c") };
    type Kind = keyof typeof kinds;
    type Item = { kind: Kind };
    class Page extends Component {
      @state items: Item[] = [];
      row(item: Item) {
        const C = kinds[item.kind];
        return <C key="k" />;
      }
      render() {
        return <div>{list(this.items, this.row)}</div>;
      }
    }

    const model = (before: { kind: Kind; id: number; item: Item }[], after: Item[], next: number) => {
      const free = before.map((region) => ({ ...region, taken: false }));
      const events: string[] = [];
      const placed: string[] = [];
      after.forEach((item, i) => {
        const own = free.find((region) => !region.taken && region.item === item);
        const first = free.find((region) => !region.taken && region.kind === item.kind);
        const take = own ?? first;
        if (take !== undefined) {
          take.taken = true;
          placed.push(`${take.kind}${take.id}`);
          return;
        }
        const rest = after.slice(i + 1);
        const left = (k: Kind) => free.filter((region) => !region.taken && region.kind === k).length;
        const wanted = (k: Kind) => rest.filter((later) => later.kind === k).length;
        const spare = free.find(
          (region) => !region.taken && left(region.kind) > wanted(region.kind) && !rest.includes(region.item),
        );
        const id = next++;
        if (spare !== undefined) {
          spare.taken = true;
          events.push(`-${spare.id}`);
        }
        events.push(`+${id}`);
        placed.push(`${item.kind}${id}`);
      });
      for (const region of free) if (!region.taken) events.push(`-${region.id}`);
      return { events, placed };
    };

    let seed = 11;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const kindAt = () => (["a", "b", "c"] as Kind[])[Math.floor(random() * 3)];
    const wrong: string[] = [];
    for (let run = 0; run < 400; run++) {
      const app = await getDOM<Page>(<Page />);
      const before: Item[] = Array.from({ length: Math.floor(random() * 6) }, () => ({ kind: kindAt() }));
      app.instance.items = before;
      await app.settle();
      // A render that keeps every row: each region is then marked with the row it was written from.
      app.instance.items = [...before];
      await app.settle();
      const regions = Array.from(app.container.querySelectorAll("i"), (i, k) => {
        const text = i.textContent as string;
        return { kind: text[0] as Kind, id: Number(text.slice(1)), item: before[k] };
      });
      // Some rows kept, in any order; some new.
      const after: Item[] = [];
      const length = Math.floor(random() * 6);
      for (let k = 0; k < length; k++) {
        const keep = before.filter((item) => !after.includes(item));
        after.push(keep.length > 0 && random() < 0.5 ? keep[Math.floor(random() * keep.length)] : { kind: kindAt() });
      }
      const expected = model(regions, after, made);
      log.length = 0;
      app.instance.items = after;
      await app.settle();
      const placed = Array.from(app.container.querySelectorAll("i"), (i) => i.textContent);
      if (JSON.stringify({ events: log, placed }) !== JSON.stringify(expected)) {
        const show = (items: Item[]) => items.map((item) => `${item.kind}${before.indexOf(item)}`).join(" ");
        wrong.push(
          `${show(before)} -> ${show(after)}: got ${JSON.stringify({ events: log, placed })}, model ${JSON.stringify(expected)}`,
        );
      }
      app.unmount();
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});
