import { describe, test, expect, beforeEach } from "vitest";
import { getDOM, instanceOf } from "../test/setup";
import { Component, list, state } from "../index";
import { created, destroyed } from "../base/decorators";

/**
 * Every operation people actually perform on an array, measured — the contract of a keyed list.
 *
 * A row is found by its item while the item is the same object, and by its key once a new object stands for it:
 * an edit that keeps the other references, a refetch that keeps none. Whatever a row's component holds — a
 * half-typed input, an open menu, a scroll position — stays on the entity its key names, and a row that is lost
 * shows nothing wrong on the page. So any change to how rows are found re-runs this: if a row here moves, that is
 * the change asking to be justified, not a fixture to update.
 *
 * ## What is measured
 *
 * One row is marked with state its component owns, and the assertion is that the
 * state stays on THAT ENTITY through the operation — plus how many components were
 * created and destroyed, which is what a rebuild actually costs.
 *
 * ```
 *   operation                        kept   created  destroyed   state
 *   filter (remove one)              3/3       0         1       stays
 *   immutable edit of one            4/4       0         0       stays
 *   immutable edit of ALL            4/4       0         0       stays
 *   sort/reverse (same refs)         4/4       0         0       stays
 *   append                           4/5       1         0       stays
 *   prepend                          4/5       1         0       stays
 *   splice out the first             3/3       0         1       stays
 *   refetch, identical data          4/4       0         0       stays
 *   refetch, one row changed         4/4       0         0       stays
 *   refetch, every row changed       4/4       0         0       stays
 *   page 2 (different entities)      0/2       2         4       GONE — correct
 *   infinite scroll append           4/6       2         0       stays
 *   fresh array, same objects        4/4       0         0       stays
 *   slice (windowing)                2/2       0         2       stays
 * ```
 *
 * The one place state is lost is page 2: those are other keys, other entities, and
 * a half-typed draft belongs to none of them.
 */

interface Row {
  id: number;
  title: string;
}

let creates = 0;
let destroys = 0;

beforeEach(() => {
  creates = 0;
  destroys = 0;
});

class RowView extends Component<{ item: Row }> {
  /** Stands in for anything a row holds: a half-typed input, an open menu. */
  @state draft = "";

  @created
  c(): void {
    creates++;
  }

  @destroyed
  d(): void {
    destroys++;
  }

  render() {
    return (
      <li>
        <span data-draft={this.draft}>{this.props.item.title}</span>
      </li>
    );
  }
}

class App extends Component {
  @state rows: Row[] = [
    { id: 1, title: "a" },
    { id: 2, title: "b" },
    { id: 3, title: "c" },
    { id: 4, title: "d" },
  ];
  render() {
    return (
      <div>
        <ul>
          {list(this.rows, (item) => (
            <RowView key={item.id} item={item} />
          ))}
        </ul>
      </div>
    );
  }
}

const MARK = "typing";

/** Runs one operation against a fresh app, with row 1 ("b") holding state. */
async function operate(op: (rows: Row[]) => Row[]) {
  const app = await getDOM<App>(<App />);
  await app.settle();

  const before = [...app.container.querySelectorAll("li")];
  instanceOf<RowView>(before[1]).draft = MARK;
  await app.settle();

  creates = 0;
  destroys = 0;
  app.instance.rows = op(app.instance.rows);
  await app.settle();

  const after = [...app.container.querySelectorAll("li")];
  const marked = after.find((li) => li.querySelector("span")?.getAttribute("data-draft") === MARK);
  return {
    kept: after.filter((node) => before.includes(node)).length,
    total: after.length,
    creates,
    destroys,
    /** The title of the row the state ended up on, or undefined if it was lost. */
    stateOn: marked?.textContent,
    titles: after.map((li) => li.textContent).join(","),
  };
}

describe("what every array operation costs a list", () => {
  test("filter (remove one)", async () => {
    const r = await operate((rows) => rows.filter((row) => row.id !== 3));
    expect(r).toMatchObject({ kept: 3, total: 3, creates: 0, destroys: 1, stateOn: "b" });
  });

  test("immutable edit of one row", async () => {
    const r = await operate((rows) => rows.map((row) => (row.id === 3 ? { ...row, done: true } : row)));
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "b" });
  });

  test("immutable edit of EVERY row", async () => {
    // The case a `.map` over a whole grid produces. Every row object is new.
    const r = await operate((rows) => rows.map((row) => ({ ...row, done: true })));
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "b" });
  });

  test("sort or reverse, references kept", async () => {
    const r = await operate((rows) => [...rows].reverse());
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "b", titles: "d,c,b,a" });
  });

  test("append", async () => {
    const r = await operate((rows) => [...rows, { id: 5, title: "e" }]);
    expect(r).toMatchObject({ kept: 4, total: 5, creates: 1, destroys: 0, stateOn: "b" });
  });

  test("prepend", async () => {
    const r = await operate((rows) => [{ id: 0, title: "z" }, ...rows]);
    expect(r).toMatchObject({ kept: 4, total: 5, creates: 1, destroys: 0, stateOn: "b" });
  });

  test("splice out the first row", async () => {
    const r = await operate((rows) => rows.slice(1));
    expect(r).toMatchObject({ kept: 3, total: 3, creates: 0, destroys: 1, stateOn: "b" });
  });

  test("refetch that returned identical data", async () => {
    const r = await operate((rows) => rows.map((row) => ({ ...row })));
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "b" });
  });

  test("refetch in which one row changed", async () => {
    const r = await operate((rows) => rows.map((row) => ({ ...row, title: row.id === 2 ? "b2" : row.title })));
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "b2" });
  });

  test("refetch in which EVERY row changed", async () => {
    const r = await operate((rows) => rows.map((row) => ({ ...row, title: `${row.title}!` })));
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "b!" });
  });

  test("page 2 — different entities inherit nothing", async () => {
    // The one operation where losing the state is CORRECT. These are not the same
    // rows, and carrying a half-typed draft onto one of them is the failure the
    // whole mechanism exists to avoid. Note the rows still share `done: false`,
    // which is exactly what fooled an earlier version.
    const r = await operate(() => [
      { id: 90, title: "x" },
      { id: 91, title: "y" },
    ]);
    expect(r).toMatchObject({ kept: 0, total: 2, creates: 2, destroys: 4, stateOn: undefined });
  });

  test("infinite scroll — a page appended", async () => {
    const r = await operate((rows) => [...rows, { id: 5, title: "e" }, { id: 6, title: "f" }]);
    expect(r).toMatchObject({ kept: 4, total: 6, creates: 2, destroys: 0, stateOn: "b" });
  });

  test("a fresh array holding the same objects", async () => {
    const r = await operate((rows) => [...rows]);
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "b" });
  });

  test("slice — a window over the rows", async () => {
    const r = await operate((rows) => rows.slice(1, 3));
    expect(r).toMatchObject({ kept: 2, total: 2, creates: 0, destroys: 2, stateOn: "b" });
  });
});

/**
 * The same question one level down.
 *
 * Nesting was the case most likely to break and does not: each level aligns its
 * own array, so a row that keeps its identity keeps its region, and the cells are
 * then aligned inside it. `valueEqual` is bounded at depth 2 and fails towards
 * "different", so a deep change never produces a false anchor — it falls through
 * to the overlap pairing, which the row's own id settles.
 */
describe("two dimensions", () => {
  interface Cell {
    id: number;
    label: string;
  }
  interface GridRow {
    id: number;
    name: string;
    cells: Cell[];
  }

  let cellCreates = 0;
  let cellDestroys = 0;

  class CellView extends Component<{ item: Cell }> {
    @state draft = "";

    @created
    c(): void {
      cellCreates++;
    }

    @destroyed
    d(): void {
      cellDestroys++;
    }

    render() {
      return (
        <td>
          <span data-draft={this.draft}>{this.props.item.label}</span>
        </td>
      );
    }
  }

  class Grid extends Component {
    @state rows: GridRow[] = [
      {
        id: 1,
        name: "r1",
        cells: [
          { id: 11, label: "a" },
          { id: 12, label: "b" },
        ],
      },
      {
        id: 2,
        name: "r2",
        cells: [
          { id: 21, label: "c" },
          { id: 22, label: "d" },
        ],
      },
    ];
    render() {
      return (
        <table>
          <tbody>
            {list(this.rows, (row: GridRow) => (
              <tr key={row.id}>
                {list(row.cells, (item) => (
                  <CellView key={item.id} item={item} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
  }

  /** Marks the LAST cell — the deepest thing that could be lost. */
  async function operateGrid(op: (rows: GridRow[]) => GridRow[]) {
    const app = await getDOM<Grid>(<Grid />);
    await app.settle();

    const before = [...app.container.querySelectorAll("td")];
    instanceOf<CellView>(before[3]).draft = MARK;
    await app.settle();

    cellCreates = 0;
    cellDestroys = 0;
    app.instance.rows = op(app.instance.rows);
    await app.settle();

    const after = [...app.container.querySelectorAll("td")];
    const marked = after.find((td) => td.querySelector("span")?.getAttribute("data-draft") === MARK);
    return {
      kept: after.filter((node) => before.includes(node)).length,
      total: after.length,
      creates: cellCreates,
      destroys: cellDestroys,
      stateOn: marked?.textContent,
    };
  }

  const roundTrip = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

  test("a refetch of the whole grid keeps every cell", async () => {
    // Every object at both levels is new, and nothing is lost.
    const r = await operateGrid(roundTrip);
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "d" });
  });

  test("editing one cell touches one cell", async () => {
    const r = await operateGrid((rows) =>
      rows.map((row) =>
        row.id !== 2 ? row : { ...row, cells: row.cells.map((c) => (c.id === 21 ? { ...c, label: "C!" } : c)) },
      ),
    );
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "d" });
  });

  test("reordering rows carries their cells", async () => {
    const r = await operateGrid((rows) => [...rows].reverse());
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "d" });
  });

  test("reordering cells within a row", async () => {
    const r = await operateGrid((rows) =>
      rows.map((row) => (row.id !== 2 ? row : { ...row, cells: [...row.cells].reverse() })),
    );
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "d" });
  });

  test("adding a column to every row", async () => {
    // Every ROW object changes, which is what made an earlier version rebuild the
    // lot and cost every cell its state.
    const r = await operateGrid((rows) =>
      rows.map((row) => ({ ...row, cells: [...row.cells, { id: row.id * 10 + 9, label: "new" }] })),
    );
    expect(r).toMatchObject({ kept: 4, total: 6, creates: 2, destroys: 0, stateOn: "d" });
  });

  test("removing the first row", async () => {
    const r = await operateGrid((rows) => rows.slice(1));
    expect(r).toMatchObject({ kept: 2, total: 2, creates: 0, destroys: 2, stateOn: "d" });
  });

  test("a refetch whose only change is deep", async () => {
    const r = await operateGrid((rows) => {
      const copy = roundTrip(rows);
      copy[1].cells[0].label = "C!";
      return copy;
    });
    expect(r).toMatchObject({ kept: 4, total: 4, creates: 0, destroys: 0, stateOn: "d" });
  });

  test("a different grid inherits nothing", async () => {
    const r = await operateGrid(() => [{ id: 90, name: "x", cells: [{ id: 91, label: "z" }] }]);
    expect(r).toMatchObject({ kept: 0, total: 1, creates: 1, destroys: 4, stateOn: undefined });
  });
});
