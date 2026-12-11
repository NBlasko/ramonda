import { describe, test, expect, beforeEach, vi } from "vitest";
import { getDOM } from "../test/setup";
import { state, destroyed } from "../base/decorators";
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
