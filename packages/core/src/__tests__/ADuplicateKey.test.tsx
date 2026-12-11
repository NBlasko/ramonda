import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getDOM } from "../test/setup";
import { Component, list, state } from "../index";
import { resetDiagnostics } from "../debug/diagnostics";

/**
 * Two rows of one list with one key — the data's fault, known only once it arrives.
 *
 * A list guarantees what it does with them rather than refusing them: the first row with a key keeps its node, and
 * each later one has a node of its own, through every render — the same array, a refetch, a row put in front —
 * and RMD002 says the key is not unique in development.
 */
type Row = { id: number; label: string };

class Field extends Component<{ label: string }> {
  render() {
    return <input aria-label={this.props.label} />;
  }
}

class Table extends Component {
  @state rows: Row[] = [];
  @state other = 0;
  /** Each row a component, or an element: the diff finds the one by its region, the other by its node. */
  @state asElements = false;
  row(row: Row) {
    if (this.asElements) {
      return (
        <li key={row.id}>
          <input aria-label={row.label} />
        </li>
      );
    }
    return <Field key={row.id} label={row.label} />;
  }
  render() {
    return (
      <div>
        <b>{this.other}</b>
        <ul>{list(this.rows, this.row)}</ul>
      </div>
    );
  }
}

describe.each([false, true])("two rows with one key, as elements: %s", (asElements) => {
  beforeEach(() => {
    resetDiagnostics();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const mount = async () => {
    const app = await getDOM<Table>(<Table />);
    app.instance.asElements = asElements;
    app.instance.rows = [
      { id: 1, label: "first" },
      { id: 1, label: "second" },
    ];
    await app.settle();
    const inputs = () => [...app.container.querySelectorAll("input")];
    const [first, second] = inputs();
    first.value = "typed in the first";
    second.value = "typed in the second";
    return { app, inputs, first, second };
  };

  test("each keep a node of their own when the owner renders again", async () => {
    const { app, inputs, first, second } = await mount();
    app.instance.other++;
    await app.settle();
    expect(inputs().map((n) => (n === first ? "first" : n === second ? "second" : "new"))).toEqual(["first", "second"]);
  });

  test("each keep a node of their own through a refetch, in their order", async () => {
    const { app, inputs, first, second } = await mount();
    app.instance.rows = [
      { id: 1, label: "first" },
      { id: 1, label: "second" },
    ];
    await app.settle();
    expect(inputs().map((n) => (n === first ? "first" : n === second ? "second" : "new"))).toEqual(["first", "second"]);
  });

  test("each keep a node of their own when a row comes before them", async () => {
    const { app, inputs, first, second } = await mount();
    app.instance.rows = [{ id: 2, label: "new" }, ...app.instance.rows];
    await app.settle();
    expect(
      inputs()
        .slice(1)
        .map((n) => (n === first ? "first" : n === second ? "second" : "new")),
    ).toEqual(["first", "second"]);
  });

  test("each keep a node of their own when a row comes before them in a refetch", async () => {
    const { app, inputs, first, second } = await mount();
    app.instance.rows = [
      { id: 2, label: "new" },
      { id: 1, label: "first" },
      { id: 1, label: "second" },
    ];
    await app.settle();
    expect(
      inputs()
        .slice(1)
        .map((n) => (n === first ? "first" : n === second ? "second" : "new")),
    ).toEqual(["first", "second"]);
  });

  test("each keep a node of their own when the same objects swap places", async () => {
    const { app, inputs, first, second } = await mount();
    app.instance.rows = [...app.instance.rows].reverse();
    await app.settle();
    expect(inputs().map((n) => (n === first ? "first" : n === second ? "second" : "new"))).toEqual(["second", "first"]);
  });

  test("the first keeps its node when the second goes", async () => {
    const { app, inputs, first } = await mount();
    app.instance.rows = [{ id: 1, label: "first" }];
    await app.settle();
    expect(inputs().map((n) => (n === first ? "first" : "other"))).toEqual(["first"]);
  });

  /**
   * The row that did not change finds its own node taken: two new rows in front took the first two nodes of the
   * key, in order, and the one left was written for another row. It is not this row's to keep as it is — the row
   * is drawn into it, and shows its own label.
   */
  test("a row that did not change shows its own content in a node written for another", async () => {
    const app = await getDOM<Table>(<Table />);
    app.instance.asElements = asElements;
    const unchanged = { id: 1, label: "second" };
    app.instance.rows = [{ id: 1, label: "first" }, unchanged, { id: 1, label: "third" }];
    await app.settle();
    app.instance.rows = [{ id: 1, label: "new one" }, { id: 1, label: "new two" }, unchanged];
    await app.settle();
    const labels = [...app.container.querySelectorAll("input")].map((n) => n.getAttribute("aria-label"));
    expect(labels).toEqual(["new one", "new two", "second"]);
  });
});

/**
 * One element, kept outside the callback, handed back for two rows: both carry its key, so it is the same fault as
 * two rows with one key, and each row shows a node of its own.
 */
const kept = <li key="kept" class="kept" />;

class Kept extends Component {
  @state rows: Row[] = [
    { id: 1, label: "a" },
    { id: 2, label: "b" },
    { id: 3, label: "c" },
  ];
  @state both = false;
  row(row: Row) {
    if (row.id === 2 || (this.both && row.id === 1)) return kept;
    return <li key={row.id}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

describe("one element handed back for two rows", () => {
  beforeEach(() => {
    resetDiagnostics();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  test("shows it once for each row, through a rebuild, a reorder and back", async () => {
    const app = await getDOM<Kept>(<Kept />);
    const html = () => app.container.innerHTML;
    const shown = [html()];
    app.instance.both = true;
    await app.settle();
    shown.push(html());
    app.instance.rows = [...app.instance.rows].reverse();
    await app.settle();
    shown.push(html());
    app.instance.both = false;
    await app.settle();
    shown.push(html());
    expect(shown).toEqual([
      '<ul><li>a</li><li class="kept"></li><li>c</li></ul>',
      '<ul><li class="kept"></li><li class="kept"></li><li>c</li></ul>',
      '<ul><li>c</li><li class="kept"></li><li class="kept"></li></ul>',
      '<ul><li>c</li><li class="kept"></li><li>a</li></ul>',
    ]);
  });
});

/**
 * RMD002 names a key two different items share, whichever of the two the render built: a row kept from the last
 * render counts as a new one does, and two keys the diff matches as one — `1` and `"1"` — are one key.
 */
describe("RMD002, for two items under one key", () => {
  const codes: string[] = [];
  beforeEach(() => {
    resetDiagnostics();
    codes.length = 0;
    globalThis.__RAMONDA_DIAGNOSTICS__ = (record) => codes.push(record.code);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    globalThis.__RAMONDA_DIAGNOSTICS__ = undefined;
    vi.restoreAllMocks();
  });

  test("is reported when a new row takes the key of a row kept from the last render", async () => {
    const app = await getDOM<Table>(<Table />);
    app.instance.rows = [
      { id: 1, label: "first" },
      { id: 2, label: "second" },
    ];
    await app.settle();
    expect(codes).toEqual([]);

    app.instance.rows = [...app.instance.rows, { id: 1, label: "third" }];
    await app.settle();
    expect(codes).toContain("RMD002");
  });

  test("is reported for the number and the string the diff matches as one key", async () => {
    const app = await getDOM<Table>(<Table />);
    app.instance.rows = [
      { id: 1, label: "first" },
      { id: "1" as unknown as number, label: "second" },
    ];
    await app.settle();
    expect(codes).toContain("RMD002");
  });

  test("is reported when a row of the same array takes another's key in place", async () => {
    const app = await getDOM<Shifting>(<Shifting />);
    await app.settle();
    expect(codes).toEqual([]);

    app.instance.shift = 1;
    await app.settle();
    expect(codes).toContain("RMD002");
  });
});

/** The second row's key is read from state, so the same array can hand it the first row's key. */
class Shifting extends Component {
  @state shift = 0;
  rows: Row[] = [
    { id: 1, label: "first" },
    { id: 2, label: "second" },
  ];
  row(row: Row) {
    return <li key={row.id === 2 ? row.id - this.shift : row.id}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}
