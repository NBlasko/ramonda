import { afterEach, describe, expect, test } from "vitest";
import { Component, bootstrap, list, state, unmount } from "../index";
import { flushSync } from "../testing";
import { renderToString } from "../hydration/ssr";
import { hydrateRoot } from "../hydration/hydrate";
import { getDOM, servedMarkup } from "../test/setup";
import { configureDev } from "../config";
import { resetDiagnostics } from "../debug/diagnostics";

/**
 * `list(items, this.row, { matchKey })` — each row is handed whether its own `key` is `matchKey`, and a
 * change of `matchKey` runs only the rows whose answer changed. The list compares in the render that
 * hands it the new value; nothing is written, and a row reads nothing it shares with the others.
 */

interface Row {
  id: number;
  label: string;
}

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

function rowsOf(count: number): Row[] {
  return Array.from({ length: count }, (_, n) => ({ id: n + 1, label: `row ${n + 1}` }));
}

function marked(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("li.on"), (li) => li.textContent ?? "");
}

/** Codes of the development reports made while `run` runs. */
function reportsDuring(run: () => void): string[] {
  resetDiagnostics();
  const codes: string[] = [];
  const listen = (event: Event) => {
    const code = ((event as CustomEvent).detail as { message: string }).message.match(/^\[(RMD\d+)\]/)?.[1];
    if (code) codes.push(code);
  };
  window.addEventListener("ramonda:dev-log", listen);
  try {
    run();
  } finally {
    window.removeEventListener("ramonda:dev-log", listen);
  }
  return codes;
}

describe("list's matchKey", () => {
  test("a move runs the row it left and the row it reached, and no other", () => {
    let table!: Table;
    let ran: number[] = [];
    class Table extends Component {
      @state rows = rowsOf(100);
      @state selected = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row, selected: boolean) {
        ran.push(row.id);
        return (
          <li key={row.id} className={selected ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row, { matchKey: this.selected })}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(ran).toHaveLength(100);
    expect(marked(container)).toEqual([]);

    ran = [];
    table.selected = 5;
    flushSync();
    expect(marked(container)).toEqual(["row 5"]);
    expect(ran).toEqual([5]);

    ran = [];
    table.selected = 7;
    flushSync();
    expect(marked(container)).toEqual(["row 7"]);
    expect(ran).toEqual([5, 7]);
  });

  test("answers what `===` against the row's own key answers, for every value", () => {
    let table!: Table;
    class Table extends Component {
      // A row whose key is NaN, and one with no key of its own: neither ever matches.
      @state rows: { id: unknown; label: string }[] = [
        ...rowsOf(3),
        { id: Number.NaN, label: "nan" },
        { id: undefined, label: "keyless" },
      ];
      @state selected: unknown = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: { id: unknown; label: string }, selected: boolean) {
        return (
          <li key={row.id as string} className={selected ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row, { matchKey: this.selected })}</ul>;
      }
    }
    const container = mount(<Table />);
    for (const value of [2, 2, "2", 99, Number.NaN, undefined, null, 1, 3]) {
      table.selected = value;
      flushSync();
      const expected = table.rows.filter((row) => row.id != null && row.id === value).map((row) => row.label);
      expect(marked(container), String(value)).toEqual(expected);
    }
  });

  test("an array of keys runs the rows that entered or left it, and an equal array runs none", () => {
    let table!: Table;
    let ran: number[] = [];
    class Table extends Component {
      @state rows = rowsOf(10);
      @state chosen: number[] = [2, 4];
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row, chosen: boolean) {
        ran.push(row.id);
        return (
          <li key={row.id} className={chosen ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row, { matchKey: this.chosen })}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(marked(container)).toEqual(["row 2", "row 4"]);

    ran = [];
    table.chosen = [4, 6, 8];
    flushSync();
    expect(marked(container)).toEqual(["row 4", "row 6", "row 8"]);
    expect(ran).toEqual([2, 6, 8]);

    ran = [];
    table.chosen = [8, 6, 4];
    flushSync();
    expect(ran).toEqual([]);
  });

  /**
   * An array built in the render that hands it over is new every time; holding the same keys, it is no
   * change, and the list is skipped whole — no row is even looked at.
   */
  test("an equal array of keys built in the render keeps the whole-list skip", () => {
    let table!: Table;
    let looked = 0;
    const rows = new Proxy(rowsOf(50), {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) looked++;
        return Reflect.get(target, property, receiver);
      },
    });
    class Table extends Component {
      @state tick = 0;
      @state first = 2;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row, chosen: boolean) {
        return (
          <li key={row.id} className={chosen ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul data-tick={this.tick}>{list(rows, this.row, { matchKey: [this.first, this.first + 2] })}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(marked(container)).toEqual(["row 2", "row 4"]);
    looked = 0;
    table.tick = 1;
    flushSync();
    expect(container.querySelector("ul")?.getAttribute("data-tick")).toBe("1");
    expect(looked).toBe(0);
  });

  test("a row of components hands the answer down, and only the two rows that changed render", () => {
    let table!: Table;
    let rendered: number[] = [];
    class Line extends Component<{ id: number; on: boolean }> {
      render() {
        rendered.push(this.props.id);
        return <li className={this.props.on ? "on" : ""}>{`row ${this.props.id}`}</li>;
      }
    }
    class Table extends Component {
      @state rows = rowsOf(50);
      @state selected = 1;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row, selected: boolean) {
        return <Line key={row.id} id={row.id} on={selected} />;
      }
      render() {
        return <ul>{list(this.rows, this.row, { matchKey: this.selected })}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(marked(container)).toEqual(["row 1"]);
    rendered = [];
    table.selected = 30;
    flushSync();
    expect(marked(container)).toEqual(["row 30"]);
    expect(rendered.sort((a, b) => a - b)).toEqual([1, 30]);
  });

  /**
   * A grid: the selected row, and the selected cell inside it. Only the selected row reads `selectedCell`,
   * so a move of the cell runs that row and its two cells, and a move of the row runs two rows.
   */
  test("nested: a cell move runs one row and two cells, a row move runs two rows", () => {
    interface Cell {
      id: string;
    }
    interface Line {
      id: number;
      cells: Cell[];
    }
    let grid!: Grid;
    let rowRuns: number[] = [];
    let cellRuns: string[] = [];
    class Grid extends Component {
      @state lines: Line[] = Array.from({ length: 20 }, (_, r) => ({
        id: r,
        cells: Array.from({ length: 5 }, (_, c) => ({ id: `${r}:${c}` })),
      }));
      @state selectedRow = 0;
      @state selectedCell = "0:0";
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        grid = this;
      }
      cell(cell: Cell, focused: boolean) {
        cellRuns.push(cell.id);
        return <td key={cell.id} className={focused ? "focus" : ""} />;
      }
      line(line: Line, selected: boolean) {
        rowRuns.push(line.id);
        return (
          <tr key={line.id} className={selected ? "selected" : ""}>
            {list(line.cells, this.cell, { matchKey: selected ? this.selectedCell : undefined })}
          </tr>
        );
      }
      render() {
        return (
          <table>
            <tbody>{list(this.lines, this.line, { matchKey: this.selectedRow })}</tbody>
          </table>
        );
      }
    }
    const container = mount(<Grid />);
    const focus = () => Array.from(container.querySelectorAll("td.focus"), (td) => td.parentElement?.className);
    expect(container.querySelectorAll("td.focus")).toHaveLength(1);

    rowRuns = [];
    cellRuns = [];
    grid.selectedCell = "0:3";
    flushSync();
    expect(rowRuns).toEqual([0]);
    expect(cellRuns.sort()).toEqual(["0:0", "0:3"]);
    expect(focus()).toEqual(["selected"]);

    rowRuns = [];
    cellRuns = [];
    grid.selectedRow = 7;
    grid.selectedCell = "7:1";
    flushSync();
    expect(rowRuns.sort((a, b) => a - b)).toEqual([0, 7]);
    expect(container.querySelector("tr.selected td.focus")).not.toBeNull();
    expect(container.querySelectorAll("td.focus")).toHaveLength(1);
  });

  test("a row added with the matching key is built matching", () => {
    let table!: Table;
    class Table extends Component {
      @state rows = rowsOf(3);
      @state selected = 9;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row, selected: boolean) {
        return (
          <li key={row.id} className={selected ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row, { matchKey: this.selected })}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(marked(container)).toEqual([]);
    table.rows = [...table.rows, { id: 9, label: "row 9" }];
    flushSync();
    expect(marked(container)).toEqual(["row 9"]);
  });

  test("a row whose key changes is answered for its new key", () => {
    let table!: Table;
    class Table extends Component {
      @state rows = rowsOf(3);
      @state selected = 2;
      @state shift = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row, selected: boolean) {
        return (
          <li key={row.id + this.shift} className={selected ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row, { matchKey: this.selected })}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(marked(container)).toEqual(["row 2"]);
    table.shift = 1;
    flushSync();
    expect(marked(container)).toEqual(["row 1"]);
  });

  test("a list that stops being given matchKey marks nothing", () => {
    let table!: Table;
    class Table extends Component {
      @state rows = rowsOf(3);
      @state matching = true;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row, selected: boolean) {
        return (
          <li key={row.id} className={selected ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{this.matching ? list(this.rows, this.row, { matchKey: 2 }) : list(this.rows, this.row)}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(marked(container)).toEqual(["row 2"]);
    table.matching = false;
    flushSync();
    expect(marked(container)).toEqual([]);
  });

  test("a server render marks the matching row", async () => {
    class Table extends Component {
      @state rows = rowsOf(3);
      @state selected = 2;
      row(row: Row, selected: boolean) {
        return (
          <li key={row.id} className={selected ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row, { matchKey: this.selected })}</ul>;
      }
    }
    const html = await renderToString(<Table />);
    expect(html).toMatch(/<li class="on"[^>]*>row 2<\/li>/);
    expect(html.match(/class="on"/g)).toHaveLength(1);
  });

  test("after hydration, with the value the server sent, and every move after", async () => {
    let table!: Table;
    class Table extends Component {
      @state rows = rowsOf(4);
      @state selected = 1;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row, selected: boolean) {
        return (
          <li key={row.id} className={selected ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row, { matchKey: this.selected })}</ul>;
      }
    }
    const server = await getDOM<Table>(<Table />);
    server.instance.selected = 3;
    flushSync();
    await server.settle();
    const html = servedMarkup(server.container);
    server.unmount();

    const container = document.createElement("div");
    document.body.appendChild(container);
    containers.push(container);
    container.innerHTML = html;
    hydrateRoot(<Table />, container);
    flushSync();
    expect(table.selected).toBe(3);
    expect(marked(container)).toEqual(["row 3"]);

    table.selected = 2;
    flushSync();
    expect(marked(container)).toEqual(["row 2"]);
  });

  test("strict render builds a matching row twice with the same answer, and reports nothing", () => {
    configureDev({ strictRender: true });
    try {
      let table!: Table;
      class Table extends Component {
        @state rows = rowsOf(3);
        @state selected = 1;
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          table = this;
        }
        row(row: Row, selected: boolean) {
          return (
            <li key={row.id} className={selected ? "on" : ""}>
              {row.label}
            </li>
          );
        }
        render() {
          return <ul>{list(this.rows, this.row, { matchKey: this.selected })}</ul>;
        }
      }
      let container!: HTMLElement;
      const codes = reportsDuring(() => {
        container = mount(<Table />);
        table.selected = 2;
        flushSync();
      });
      expect(codes).toEqual([]);
      expect(marked(container)).toEqual(["row 2"]);
    } finally {
      configureDev({ strictRender: false });
    }
  });
});
