import { afterEach, describe, expect, test } from "vitest";
import { Active, Component, bootstrap, compute, list, state, unmount } from "../index";
import { flushSync } from "../testing";
import { renderToString } from "../hydration/ssr";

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

describe("Active", () => {
  test("a move runs the row it left and the row it reached, and no other", () => {
    let table!: Table;
    let ran: number[] = [];
    class Table extends Component {
      @state rows = rowsOf(100);
      @state selected = 0;
      active = this.use(Active, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        ran.push(row.id);
        return (
          <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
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
    expect(ran.sort((a, b) => a - b)).toEqual([5, 7]);
  });

  /**
   * Every answer is the one `===` gives, through a sequence that moves the value onto a key no row
   * has, off it again, onto NaN, and back.
   */
  test("answers what `===` answers, for every value the field takes", () => {
    let table!: Table;
    class Table extends Component {
      // A row whose key is NaN: `===` matches it with nothing, NaN included.
      @state rows = [...rowsOf(5), { id: Number.NaN, label: "not a number" }];
      @state selected: unknown = 0;
      active = this.use(Active, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const container = mount(<Table />);
    for (const value of [2, 2, 99, 3, Number.NaN, "3", 4, undefined, 1, null, 5]) {
      table.selected = value;
      flushSync();
      const expected = table.rows.filter((row) => row.id === value).map((row) => row.label);
      expect(marked(container), String(value)).toEqual(expected);
    }
  });

  test("a value read off an object, through a @compute, and an object as the key", () => {
    let table!: Table;
    class Table extends Component {
      @state rows = rowsOf(4);
      @state picked: Row | undefined = undefined;
      @compute get pickedId(): number | undefined {
        return this.picked?.id;
      }
      byId = this.use(Active, () => ({ value: this.pickedId }));
      byRow = this.use(Active, () => ({ value: this.picked }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        const on = this.byId.is(row.id) ? "on" : "";
        const same = this.byRow.is(row) ? "same" : "";
        return (
          <li key={row.id} className={`${on} ${same}`.trim()}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const container = mount(<Table />);
    table.picked = table.rows[2];
    flushSync();
    expect(marked(container)).toEqual(["row 3"]);
    expect(container.querySelectorAll("li.same")).toHaveLength(1);

    // An equal object is a different key: `===` compares identity.
    table.picked = { ...table.rows[1] };
    flushSync();
    expect(marked(container)).toEqual(["row 2"]);
    expect(container.querySelectorAll("li.same")).toHaveLength(0);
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
      active = this.use(Active, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        return <Line key={row.id} id={row.id} on={this.active.is(row.id)} />;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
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
   * The table holds the keys rows read now. A read nothing records makes none, and a list that is
   * cleared or torn down leaves none behind.
   */
  test("keeps a key while a row reads it, and none after", () => {
    let table!: Table;
    class Table extends Component {
      @state rows = rowsOf(10);
      @state selected = 3;
      active = this.use(Active, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const keys = () => (table.active as unknown as { keys: Map<unknown, unknown> }).keys;
    const container = mount(<Table />);
    expect(keys().size).toBe(10);

    // A read from a handler is recorded by nothing.
    expect(table.active.is(3)).toBe(true);
    expect(table.active.is(77)).toBe(false);
    expect(keys().has(77)).toBe(false);

    table.rows = table.rows.slice(0, 4);
    flushSync();
    expect([...keys().keys()].sort()).toEqual([1, 2, 3, 4]);

    table.rows = [];
    flushSync();
    expect(keys().size).toBe(0);

    // A row that comes back reads the value as it is now.
    table.selected = 6;
    table.rows = rowsOf(8);
    flushSync();
    expect(marked(container)).toEqual(["row 6"]);
    expect(keys().size).toBe(8);

    unmount(container);
    expect(keys().size).toBe(0);
  });

  test("a server render compares, and makes no signal", async () => {
    let table!: Table;
    class Table extends Component {
      @state rows = rowsOf(3);
      @state selected = 2;
      active = this.use(Active, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const html = await renderToString(<Table />);
    expect(html).toMatch(/<li class="on"[^>]*>row 2<\/li>/);
    expect((table.active as unknown as { keys: Map<unknown, unknown> }).keys.size).toBe(0);
  });
});
