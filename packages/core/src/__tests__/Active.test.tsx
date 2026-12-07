import { afterEach, describe, expect, test } from "vitest";
import {
  Active,
  Component,
  Hook,
  bootstrap,
  catchError,
  compute,
  created,
  deferHydration,
  ErrorBoundary,
  destroyed,
  list,
  memoized,
  mounted,
  state,
  unmount,
  watchProp,
} from "../index";
import { flushSync } from "../testing";
import { renderToString } from "../hydration/ssr";
import { hydrateRoot } from "../hydration/hydrate";
import { getDOM, servedMarkup } from "../test/setup";
import { resetDiagnostics } from "../debug/diagnostics";
import { trackerContainer } from "../reactivity/tracker";
import { HOOK_RUNTIME } from "../core/runtime";
import { effectLike } from "../test/effectLike";
import { configureDev } from "../config";
import { scanComponentTree } from "../debug/inspector";

const afterTheWork = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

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
    // Devtools shows a hook's props from here.
    expect((table.active as unknown as { [HOOK_RUNTIME]: { rawProps: unknown } })[HOOK_RUNTIME].rawProps).toEqual({
      value: 7,
    });
  });

  test("devtools shows the value of an Active no row has asked, and reading it records nothing", () => {
    let table!: Table;
    class Table extends Component {
      @state selected = 1;
      active = this.use(Active, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      render() {
        return <p>{this.active.is(1) ? "one" : "other"}</p>;
      }
    }
    mount(<Table />);
    table.selected = 2;
    flushSync();
    const runtime = (table.active as unknown as { [HOOK_RUNTIME]: { rawProps: Record<string, unknown> } })[
      HOOK_RUNTIME
    ];
    const read: unknown[] = [];
    const outer = trackerContainer.current;
    trackerContainer.current = { addDep: (signal) => read.push(signal) };
    let shown: Record<string, unknown>;
    try {
      shown = { ...runtime.rawProps };
    } finally {
      trackerContainer.current = outer;
    }
    expect(shown).toEqual({ value: 2 });
    expect(read).toEqual([]);
  });

  /**
   * The key's type is the value's, as `===` between them is checked: a row asking with a key of another type is
   * a compile error rather than a row that is never selected. `check-types` runs over this file.
   */
  test("a row asks with a key of the value's type", () => {
    class Table extends Component {
      @state rows = rowsOf(3);
      @state selectedId = 2;
      @state chosen: Row | undefined = undefined;
      byId = this.use(Active, () => ({ value: this.selectedId }));
      byRow = this.use(Active, () => ({ value: this.chosen }));
      row(row: Row) {
        // @ts-expect-error a label is a string, and the value a number: never equal
        const never = this.byId.is(row.label);
        return (
          <li key={row.id} className={this.byId.is(row.id) && !this.byRow.is(row) && !never ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(marked(container)).toEqual(["row 2"]);
  });

  test("a string key against a literal union takes a type that holds both", () => {
    interface Tab {
      id: string;
      label: string;
    }
    let shelf!: Shelf;
    class Shelf extends Component {
      @state mode: "list" | "grid" = "list";
      tabs: Tab[] = [
        { id: "list", label: "List" },
        { id: "grid", label: "Grid" },
        { id: "map", label: "Map" },
      ];
      // `tab.id` is a string, which `"list" | "grid"` is not: the type is named, as `===` would allow.
      shown = this.use(Active<string>, () => ({ value: this.mode }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        shelf = this;
      }
      tab(tab: Tab) {
        return (
          <li key={tab.id} className={this.shown.is(tab.id) ? "on" : ""}>
            {tab.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.tabs, this.tab)}</ul>;
      }
    }
    const container = mount(<Shelf />);
    expect(marked(container)).toEqual(["List"]);
    shelf.mode = "grid";
    flushSync();
    expect(marked(container)).toEqual(["Grid"]);
  });

  test("an optional id against a number takes a type that holds both", () => {
    interface Item {
      id?: number;
      label: string;
    }
    let picker!: Picker;
    class Picker extends Component {
      @state selected = 2;
      items: Item[] = [{ id: 1, label: "one" }, { id: 2, label: "two" }, { label: "draft" }];
      // `item.id` may be undefined, which `number` is not: the type that holds both is named.
      chosen = this.use(Active<number | undefined>, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        picker = this;
      }
      item(item: Item) {
        return (
          <li key={item.label} className={this.chosen.is(item.id) ? "on" : ""}>
            {item.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.items, this.item)}</ul>;
      }
    }
    const container = mount(<Picker />);
    expect(marked(container)).toEqual(["two"]);
    picker.selected = 1;
    flushSync();
    expect(marked(container)).toEqual(["one"]);
  });

  test("a class that extends Active throws when it is used (RMD065)", () => {
    class Selection extends Active {
      get chosen(): unknown {
        return this.props.value;
      }
    }
    class Table extends Component {
      @state selected = 1;
      selection = this.use(Selection, () => ({ value: this.selected }));
      render() {
        return <p>{String(this.selection.chosen)}</p>;
      }
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    containers.push(container);
    expect(() => bootstrap(<Table />, container)).toThrow(/^\[RMD065\] Selection extends Active/);
  });

  test("devtools runs no app code to show the value", () => {
    interface Item {
      id: number;
    }
    class Table extends Component {
      @state items: Item[] = [];
      @state selected: Item | null = null;
      // Readable only once something is selected, which only a row can do.
      active = this.use(Active, () => ({ value: (this.selected as Item).id }));
      row(item: Item) {
        return (
          <li key={item.id} className={this.active.is(item.id) ? "on" : ""}>
            {item.id}
          </li>
        );
      }
      render() {
        return <ul>{list(this.items, this.row)}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(() => scanComponentTree(container)).not.toThrow();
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
  test("keeps a key while a row reads it, and none after", async () => {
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
    await afterTheWork();
    expect([...keys().keys()].sort()).toEqual([1, 2, 3, 4]);

    table.rows = [];
    flushSync();
    await afterTheWork();
    expect(keys().size).toBe(0);

    // A row that comes back reads the value as it is now.
    table.selected = 6;
    table.rows = rowsOf(8);
    flushSync();
    expect(marked(container)).toEqual(["row 6"]);
    expect(keys().size).toBe(8);

    unmount(container);
    await afterTheWork();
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

  /**
   * Outside a list row `is` is the comparison itself, read from the source at the moment it is asked for:
   * a handler, a `@watchProp`, another hook's props or a server render sees the value as it is now.
   */
  describe("answers with the value as it is now", () => {
    test("a handler that writes the value and then asks", () => {
      let table!: Table;
      class Table extends Component {
        @state rows = rowsOf(5);
        @state selected = 1;
        active = this.use(Active, () => ({ value: this.selected }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          table = this;
        }
        pick(id: number): boolean {
          this.selected = id;
          return this.active.is(id);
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
      expect(table.pick(3)).toBe(true);
      expect(table.active.is(1)).toBe(false);
      flushSync();
      expect(marked(container)).toEqual(["row 3"]);
    });

    test("before anything rendered, and from a handler before any row asked", () => {
      let table!: Table;
      class Table extends Component {
        @state selected = 1;
        active = this.use(Active, () => ({ value: this.selected }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          table = this;
        }
        render() {
          return <p />;
        }
      }
      mount(<Table />);
      table.selected = 4;
      expect(table.active.is(4)).toBe(true);
      expect(table.active.is(1)).toBe(false);
    });

    test("the owner's own @watchProp, which runs before any hook of it", () => {
      const seen: boolean[] = [];
      let parent!: Parent;
      class Owner extends Component<{ sel: number }> {
        active = this.use(Active, (self: Owner) => ({ value: self.props.sel }));
        @watchProp((props: { sel: number }) => props.sel)
        moved(): void {
          seen.push(this.active.is(this.props.sel));
        }
        render() {
          return <p>{this.props.sel}</p>;
        }
      }
      class Parent extends Component {
        @state sel = 1;
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          parent = this;
        }
        render() {
          return <Owner sel={this.sel} />;
        }
      }
      mount(<Parent />);
      parent.sel = 2;
      flushSync();
      parent.sel = 3;
      flushSync();
      expect(seen).toEqual([true, true]);
    });

    test("another hook's props", () => {
      let page!: Page;
      class Shows extends Hook<{ on: boolean }> {
        get on(): boolean {
          return this.props.on;
        }
      }
      class Page extends Component {
        @state selected = 1;
        active = this.use(Active, () => ({ value: this.selected }));
        shows = this.use(Shows, () => ({ on: this.active.is(3) }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          page = this;
        }
        render() {
          return <p>{this.shows.on ? "three" : "not"}</p>;
        }
      }
      const container = mount(<Page />);
      expect(container.textContent).toBe("not");
      page.selected = 3;
      flushSync();
      expect(container.textContent).toBe("three");
    });

    test("a server render after a @created write", async () => {
      class Table extends Component {
        @state rows = rowsOf(4);
        @state selected = 1;
        active = this.use(Active, () => ({ value: this.selected }));
        @created init(): void {
          this.selected = 3;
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
      expect(html).toMatch(/<li class="on"[^>]*>row 3<\/li>/);
      expect(html.match(/class="on"/g)).toHaveLength(1);
    });

    test("after hydration, with the value the server sent", async () => {
      let table!: Table;
      class Table extends Component {
        @state rows = rowsOf(4);
        @state selected = 1;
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
      await afterTheWork();
      expect(table.selected).toBe(3);
      expect(table.active.is(3)).toBe(true);
      expect(marked(container)).toEqual(["row 3"]);

      table.selected = 2;
      flushSync();
      expect(marked(container)).toEqual(["row 2"]);
    });
  });

  /**
   * A key a reader took and has not attached yet survives a moment with nobody listening, and a key a
   * reader took and never attached to leaves.
   */
  describe("the keys it keeps", () => {
    test("a @compute that lets a key go while a row is taking it", async () => {
      let table!: Table;
      class Table extends Component {
        @state rows = [1, 3].map((id) => ({ id, label: `row ${id}` }));
        @state selected = 1;
        @state tick = 0;
        active = this.use(Active, () => ({ value: this.selected }));
        @compute get twoOn(): boolean {
          return this.tick % 2 === 0 ? this.active.is(2) : false;
        }
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          table = this;
        }
        row(row: Row) {
          const on = this.active.is(row.id) ? "on" : "";
          const mark = row.id === 2 && this.twoOn ? "!" : "";
          return (
            <li key={row.id} className={on}>
              {row.label}
              {mark}
            </li>
          );
        }
        // Only the compute listens to key 2 until row 2 arrives: the render never reads it.
        @mounted look(): void {
          void this.twoOn;
        }
        render() {
          return <ul>{list(this.rows, this.row)}</ul>;
        }
      }
      const container = mount(<Table />);
      // Row 2 takes key 2, then reads the compute, which runs again and lets key 2 go before the row
      // has attached to it.
      table.tick++;
      table.rows = [1, 2, 3].map((id) => ({ id, label: `row ${id}` }));
      flushSync();
      await afterTheWork();
      table.selected = 2;
      flushSync();
      expect(marked(container)).toEqual(["row 2"]);
    });

    test("a row that throws after asking leaves no key behind", async () => {
      let table!: Table;
      class Table extends Component {
        @state rows = rowsOf(2);
        @state selected = 1;
        @state broken = false;
        active = this.use(Active, () => ({ value: this.selected }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          table = this;
        }
        row(row: Row) {
          // A key only the broken row reads: nothing else ever listens to it.
          const on = this.active.is(this.broken ? row.id + 500 : row.id);
          if (this.broken) throw new Error("the row broke");
          return (
            <li key={row.id} className={on ? "on" : ""}>
              {row.label}
            </li>
          );
        }
        render() {
          return <ul>{list(this.rows, this.row)}</ul>;
        }
      }
      mount(<Table />);
      const keys = () => (table.active as unknown as { keys: Map<unknown, unknown> }).keys;
      table.broken = true;
      table.rows = [{ id: 1, label: "row 1" }];
      expect(() => flushSync()).toThrow(/the row broke/);
      table.broken = false;
      table.rows = [];
      flushSync();
      await afterTheWork();
      expect(keys().size).toBe(0);
    });
  });

  test("stops listening when its owner is gone, to a source that outlives it", () => {
    let page!: Page;
    let reads = 0;
    class Child extends Component {
      active = this.use(Active, () => {
        reads++;
        return { value: page.selected };
      });
      row(row: Row) {
        return (
          <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(rowsOf(3), this.row)}</ul>;
      }
    }
    class Page extends Component {
      @state selected = 1;
      @state shown = true;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        page = this;
      }
      render() {
        return <div>{this.shown ? <Child /> : null}</div>;
      }
    }
    mount(<Page />);
    page.selected = 2;
    flushSync();
    const before = reads;
    expect(before).toBeGreaterThan(0);
    page.shown = false;
    flushSync();
    page.selected = 3;
    flushSync();
    expect(reads).toBe(before);
  });

  /**
   * A write only asks for the owner's update; the value is read there, once the writes are done, so it is
   * never asked halfway through a handler, and every compute and memo on the way has heard them.
   */
  describe("reads the callback once the writes are done", () => {
    test("a handler that writes two fields the callback reads together", () => {
      let table!: Table;
      class Table extends Component {
        @state items = rowsOf(3);
        @state index = 2;
        active = this.use(Active, () => ({ value: this.items[this.index].id }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          table = this;
        }
        reset(): void {
          this.items = [{ id: 9, label: "row 9" }];
          this.index = 0;
        }
        row(row: Row) {
          return (
            <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
              {row.label}
            </li>
          );
        }
        render() {
          return <ul>{list(this.items, this.row)}</ul>;
        }
      }
      const container = mount(<Table />);
      expect(marked(container)).toEqual(["row 3"]);
      table.reset();
      flushSync();
      expect(marked(container)).toEqual(["row 9"]);
    });

    test("a @compute on the way runs once per change, as it would without Active", () => {
      let table!: Table;
      let sorts = 0;
      class Table extends Component {
        @state rows = rowsOf(5);
        @state cursor = 0;
        @compute get visible(): Row[] {
          sorts++;
          return [...this.rows].sort((a, b) => b.id - a.id);
        }
        @compute get cursorId(): number | undefined {
          return this.visible[this.cursor]?.id;
        }
        active = this.use(Active, () => ({ value: this.cursorId }));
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
          return <ul>{list(this.visible, this.row)}</ul>;
        }
      }
      const container = mount(<Table />);
      expect(marked(container)).toEqual(["row 5"]);
      const sorted = sorts;
      for (const cursor of [1, 2, 3, 4, 0]) {
        table.cursor = cursor;
        flushSync();
      }
      expect(marked(container)).toEqual(["row 5"]);
      expect(sorts).toBe(sorted);
    });

    test("a @memoized on the way", () => {
      let table!: Table;
      class Table extends Component {
        @state rows = [
          { id: 1, label: "a" },
          { id: 2, label: "b" },
          { id: 3, label: "c" },
        ];
        @state wanted = "a";
        active = this.use(Active, () => ({ value: this.idOf(this.wanted) }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          table = this;
        }
        @memoized idOf(label: string): number | undefined {
          return this.rows.find((row) => row.label === label)?.id;
        }
        row(row: Row) {
          return (
            <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
              {String(row.id)}
            </li>
          );
        }
        render() {
          return <ul>{list(this.rows, this.row)}</ul>;
        }
      }
      const container = mount(<Table />);
      expect(marked(container)).toEqual(["1"]);
      table.rows = table.rows.map((row) => ({ ...row, label: row.id === 2 ? "a" : row.id === 1 ? "x" : row.label }));
      flushSync();
      expect(marked(container)).toEqual(["2"]);
      table.rows = table.rows.map((row) => ({ ...row, label: row.id === 3 ? "a" : row.id === 2 ? "y" : row.label }));
      flushSync();
      expect(marked(container)).toEqual(["3"]);
      expect(table.active.is(3)).toBe(true);
    });

    test("a handler asking about a value no signal backs reads it as it is now", () => {
      let table!: Table;
      class Table extends Component {
        plain = 1;
        get chosen(): number {
          return this.plain;
        }
        active = this.use(Active, () => ({ value: this.chosen }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          table = this;
        }
        row(row: Row) {
          return <li key={row.id}>{this.active.is(row.id) ? "on" : ""}</li>;
        }
        render() {
          return <ul>{list(rowsOf(2), this.row)}</ul>;
        }
      }
      mount(<Table />);
      table.plain = 2;
      expect(table.active.is(2)).toBe(true);
      expect(table.active.is(1)).toBe(false);
    });

    test("once its owner is gone it only compares, and listens to nothing again", () => {
      let page!: Page;
      let reads = 0;
      class Child extends Component {
        active = this.use(Active, () => {
          reads++;
          return { value: page.selected };
        });
        @compute get first(): boolean {
          return this.active.is(1);
        }
        @destroyed bye(): void {
          void this.first;
        }
        row(row: Row) {
          return <li key={row.id}>{this.active.is(row.id) ? "on" : ""}</li>;
        }
        render() {
          return <ul>{list(rowsOf(2), this.row)}</ul>;
        }
      }
      class Page extends Component {
        @state selected = 1;
        @state shown = true;
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          page = this;
        }
        render() {
          return <div>{this.shown ? <Child /> : null}</div>;
        }
      }
      const container = mount(<Page />);
      // The value is the parent's: a write of it brings the child's rows up to date.
      page.selected = 2;
      flushSync();
      expect(Array.from(container.querySelectorAll("li"), (li) => li.textContent)).toEqual(["", "on"]);
      page.shown = false;
      flushSync();
      const before = reads;
      page.selected = 2;
      flushSync();
      page.selected = 3;
      flushSync();
      expect(reads).toBe(before);
    });
  });

  /**
   * A `@watchProp` writing the value: the owner's update reads it after the `@watchProp`s, so the rows
   * show it in the render the write lands in, and nothing is reported.
   */
  test("a value written by the owner's @watchProp is read in the same render, and nothing is reported", () => {
    resetDiagnostics();
    const codes: string[] = [];
    const listen = (event: Event) => {
      const code = ((event as CustomEvent).detail as { message: string }).message.match(/^\[(RMD\d+)\]/)?.[1];
      if (code) codes.push(code);
    };
    window.addEventListener("ramonda:dev-log", listen);
    let parent!: { sel: number };
    try {
      class Owner extends Component<{ sel: number }> {
        @state selected = 1;
        active = this.use(Active, () => ({ value: this.selected }));
        @watchProp((props: { sel: number }) => props.sel)
        follow(): void {
          this.selected = this.props.sel;
        }
        @compute get firstOn(): boolean {
          return this.active.is(1);
        }
        render() {
          return <p>{this.firstOn ? "first" : "other"}</p>;
        }
      }
      class Parent extends Component {
        @state sel = 1;
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          parent = this;
        }
        render() {
          return <Owner sel={this.sel} />;
        }
      }
      const container = mount(<Parent />);
      expect(container.textContent).toBe("first");
      parent.sel = 2;
      flushSync();
      expect(container.textContent).toBe("other");
      parent.sel = 1;
      flushSync();
      expect(container.textContent).toBe("first");
    } finally {
      window.removeEventListener("ramonda:dev-log", listen);
    }
    expect(codes).toEqual([]);
  });

  test("a @compute read for the first time right after the write asks the value as it is now", () => {
    let table!: Table;
    class Table extends Component {
      @state selected = 1;
      active = this.use(Active, () => ({ value: this.selected }));
      @compute get threeOn(): boolean {
        return this.active.is(3);
      }
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        return <li key={row.id}>{this.active.is(row.id) ? "on" : ""}</li>;
      }
      render() {
        return <ul>{list(rowsOf(3), this.row)}</ul>;
      }
    }
    mount(<Table />);
    table.selected = 3;
    expect(table.threeOn).toBe(true);
  });

  /**
   * Once its owner is torn down nothing it listened to holds it — a source that outlives the owner, a
   * parent's field here, would otherwise keep the hook and its owner alive — and a recorded read after
   * that point, from the owner's own `@destroyed`, listens to nothing again.
   */
  test("lets go of every source when its owner is gone, and takes none again", () => {
    let page!: Page;
    let child!: Child;
    class Child extends Component {
      active = this.use(Active, () => ({ value: page.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        child = this;
      }
      row(row: Row) {
        return <li key={row.id}>{this.active.is(row.id) ? "on" : ""}</li>;
      }
      render() {
        return <ul>{list(rowsOf(2), this.row)}</ul>;
      }
    }
    class Page extends Component {
      @state selected = 1;
      @state shown = true;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        page = this;
      }
      render() {
        return <div>{this.shown ? <Child /> : null}</div>;
      }
    }
    type Inside = {
      sources: Set<{ _listenerId?: unknown; _listeners?: Map<unknown, unknown> }> | undefined;
      listener: { id: number };
    };
    mount(<Page />);
    const inside = child.active as unknown as Inside;
    const sources = [...(inside.sources ?? [])];
    const id = inside.listener.id;
    const holds = () => sources.filter((signal) => signal._listenerId === id || signal._listeners?.has(id) === true);
    expect(sources.length).toBeGreaterThan(0);
    expect(holds()).toHaveLength(sources.length);

    page.shown = false;
    flushSync();
    expect(holds()).toEqual([]);

    // A read something records, after the owner is gone.
    const tracker = trackerContainer.current;
    trackerContainer.current = { addDep: () => {} };
    try {
      expect(child.active.is(1)).toBe(true);
    } finally {
      trackerContainer.current = tracker;
    }
    expect(holds()).toEqual([]);
    expect(inside.sources).toBeUndefined();
  });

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

  /**
   * An effect or a `@compute` asking `is` gets the comparison itself, so it follows the value as it follows
   * `===`, and nothing is reported.
   */
  describe("a stale value read inside another reader", () => {
    test("an effect that asks first after a write keeps following its answer", () => {
      const seen: boolean[] = [];
      let owner!: Owner;
      class Owner extends Component {
        @state selected = 1;
        active = this.use(Active, () => ({ value: this.selected }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          owner = this;
        }
        @mounted own(): void {
          this.selected = 3;
        }
        @effectLike()
        follow(): void {
          seen.push(this.active.is(3));
        }
        row(row: Row) {
          return (
            <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
              {row.label}
            </li>
          );
        }
        render() {
          return <ul>{list(rowsOf(3), this.row)}</ul>;
        }
      }
      mount(<Owner />);
      owner.selected = 2;
      flushSync();
      owner.selected = 3;
      flushSync();
      expect(seen.at(-1)).toBe(true);
      expect(seen).toContain(false);
    });

    test("a @compute read for the first time after the write moves the keys without a report", () => {
      let table!: Table;
      class Table extends Component {
        @state selected = 1;
        active = this.use(Active, () => ({ value: this.selected }));
        @compute get threeOn(): boolean {
          return this.active.is(3);
        }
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
          return <ul>{list(rowsOf(3), this.row)}</ul>;
        }
      }
      const container = mount(<Table />);
      const codes = reportsDuring(() => {
        table.selected = 3;
        expect(table.threeOn).toBe(true);
        flushSync();
      });
      expect(codes).toEqual([]);
      expect(marked(container)).toEqual(["row 3"]);
    });
  });

  /**
   * A write made while the owner is still being hydrated asks for an update the scheduler drops; the value is
   * read once its hydration ends, so the rows show it then, and so do its rows comparing with `===`, built again
   * in that render. Every write after it reaches them.
   */
  test("a write made while the owner is being hydrated, and every write after it", async () => {
    const store = { page: undefined as unknown as Page };
    class Child extends Component {
      @created({ env: "client" }) init(): void {
        store.page.selected = 3;
      }
      render() {
        return <i />;
      }
    }
    class Table extends Component {
      active = this.use(Active, () => ({ value: store.page.selected }));
      row(row: Row) {
        return (
          <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      compares(row: Row) {
        return (
          <li key={row.id} className={store.page.selected === row.id ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return (
          <div>
            <ul>{list(rowsOf(4), this.row)}</ul>
            <ol>{list(rowsOf(4), this.compares)}</ol>
            <Child />
          </div>
        );
      }
    }
    class Page extends Component {
      @state selected = 1;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        store.page = this;
      }
      render() {
        return <Table />;
      }
    }
    const html = await renderToString(<Page />);
    const container = document.createElement("div");
    document.body.appendChild(container);
    containers.push(container);
    container.innerHTML = html;
    hydrateRoot(<Page />, container);
    flushSync();
    await afterTheWork();
    flushSync();
    const asks = container.querySelector("ul") as HTMLElement;
    const compares = container.querySelector("ol") as HTMLElement;
    expect(marked(asks)).toEqual(["row 3"]);
    expect(marked(compares)).toEqual(["row 3"]);
    store.page.selected = 2;
    flushSync();
    expect(marked(asks)).toEqual(["row 2"]);
    expect(marked(compares)).toEqual(["row 2"]);
    store.page.selected = 4;
    flushSync();
    expect(marked(asks)).toEqual(["row 4"]);
    expect(marked(compares)).toEqual(["row 4"]);
  });

  test("on a hydrated page the first move builds the row it left and the row it reached, and no other", async () => {
    const held = { table: undefined as unknown as Table, built: [] as number[] };
    const TWENTY = rowsOf(20);
    class Table extends Component {
      @state selected = 1;
      active = this.use(Active, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.table = this;
      }
      row(row: Row) {
        held.built.push(row.id);
        return (
          <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(TWENTY, this.row)}</ul>;
      }
    }
    const html = await renderToString(<Table />);
    const container = document.createElement("div");
    document.body.appendChild(container);
    containers.push(container);
    container.innerHTML = html;
    hydrateRoot(<Table />, container);
    flushSync();
    await afterTheWork();
    flushSync();
    held.built = [];
    held.table.selected = 5;
    flushSync();
    expect(marked(container)).toEqual(["row 5"]);
    expect([...new Set(held.built)].sort((a, b) => a - b)).toEqual([1, 5]);
  });

  /**
   * A value that cannot be read once the owner's hydration ends — a child cleared what it reads — fails as it
   * fails in an update: the boundary above shows its fallback in the owner's place, and what follows is
   * hydrated once.
   */
  test("a value that throws when the owner's hydration ends reaches the boundary above", async () => {
    const held = { table: undefined as unknown as Table };
    class Clears extends Component {
      @created({ env: "client" }) init(): void {
        held.table.pick = undefined;
      }
      render() {
        return <i />;
      }
    }
    class Table extends Component {
      @state pick: { id: number } | undefined = { id: 1 };
      active = this.use(Active, () => ({ value: (this.pick as { id: number }).id }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.table = this;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return (
          <div>
            <ul>{list(TWO, this.row)}</ul>
            <Clears />
          </div>
        );
      }
    }
    class Page extends Component {
      failed() {
        return <p>fallback</p>;
      }
      render() {
        return (
          <section>
            <ErrorBoundary fallback={this.failed}>
              <Table />
            </ErrorBoundary>
            <footer>after</footer>
          </section>
        );
      }
    }
    const TWO = rowsOf(2);
    const html = await renderToString(<Page />);
    const container = document.createElement("div");
    document.body.appendChild(container);
    containers.push(container);
    container.innerHTML = html;
    hydrateRoot(<Page />, container);
    flushSync();
    await afterTheWork();
    flushSync();
    const section = container.querySelector("section") as HTMLElement;
    expect(Array.from(section.children, (child) => child.outerHTML)).toEqual([
      "<p>fallback</p>",
      "<footer>after</footer>",
    ]);
  });

  /**
   * While the owner is still being hydrated its updates are dropped, so no walk would read a write made then: a
   * row of a child already hydrated compares where it reads, as `===` does, and shows the write.
   */
  test("a write while the owner is being hydrated reaches the rows of a child already hydrated", async () => {
    const held = { table: undefined as unknown as Table };
    class Rows extends Component {
      asks(row: Row) {
        return (
          <li key={row.id} className={held.table.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      compares(row: Row) {
        return (
          <li key={row.id} className={held.table.selected === row.id ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return (
          <div>
            <ul id="asks">{list(FOUR, this.asks)}</ul>
            <ul id="compares">{list(FOUR, this.compares)}</ul>
          </div>
        );
      }
    }
    class Writes extends Component {
      @created({ env: "client" }) init(): void {
        held.table.selected = 3;
      }
      render() {
        return <i />;
      }
    }
    class Table extends Component {
      @state selected = 1;
      active = this.use(Active, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.table = this;
      }
      render() {
        return (
          <div>
            <Rows />
            <Writes />
          </div>
        );
      }
    }
    const FOUR = rowsOf(4);
    const html = await renderToString(<Table />);
    const container = document.createElement("div");
    document.body.appendChild(container);
    containers.push(container);
    container.innerHTML = html;
    hydrateRoot(<Table />, container);
    flushSync();
    await afterTheWork();
    flushSync();
    expect(marked(container.querySelector("#compares") as HTMLElement)).toEqual(["row 3"]);
    expect(marked(container.querySelector("#asks") as HTMLElement)).toEqual(["row 3"]);
    held.table.selected = 2;
    flushSync();
    expect(marked(container.querySelector("#compares") as HTMLElement)).toEqual(["row 2"]);
    expect(marked(container.querySelector("#asks") as HTMLElement)).toEqual(["row 2"]);
  });

  /**
   * An owner whose hydration is deferred, asked by the rows of a component already hydrated: what the deferral
   * writes is the value its own rows show once it resumes, and the other component's rows show it too.
   */
  test("a deferred owner resumes with the value its deferral wrote", async () => {
    const held = { owner: undefined as unknown as Owner };
    let release!: () => void;
    let gate = Promise.resolve();
    class Owner extends Component {
      @state selected = 1;
      active = this.use(Active, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.owner = this;
      }
      @deferHydration wait() {
        return gate.then(this.choose);
      }
      choose(): void {
        this.selected = 3;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul id="own">{list(rowsOf(4), this.row)}</ul>;
      }
    }
    class Other extends Component {
      row(row: Row) {
        return (
          <li key={row.id} className={held.owner.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul id="other">{list(rowsOf(4), this.row)}</ul>;
      }
    }
    class Page extends Component {
      render() {
        return (
          <div>
            <Owner />
            <Other />
          </div>
        );
      }
    }
    const html = await renderToString(<Page />);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    containers.push(container);
    container.innerHTML = html;
    hydrateRoot(<Page />, container);
    flushSync();
    await afterTheWork();
    const own = container.querySelector("#own") as HTMLElement;
    const other = container.querySelector("#other") as HTMLElement;
    expect(marked(other)).toEqual(["row 1"]);
    release();
    await afterTheWork();
    flushSync();
    await afterTheWork();
    flushSync();
    expect(held.owner.selected).toBe(3);
    expect(marked(own)).toEqual(["row 3"]);
    expect(marked(other)).toEqual(["row 3"]);
  });

  /**
   * A write while the owner still waits in `@deferHydration`: rows of a component already hydrated show it
   * at once, as a row comparing with `===` does — not when the deferral ends.
   */
  test("a write while the owner waits in its deferral reaches the rows of a hydrated component", async () => {
    const held = { owner: undefined as unknown as Owner };
    let release!: () => void;
    let gate = Promise.resolve();
    class Owner extends Component {
      @state selected = 1;
      active = this.use(Active, () => ({ value: this.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.owner = this;
      }
      @deferHydration wait() {
        return gate;
      }
      render() {
        return <p>owner</p>;
      }
    }
    class Other extends Component {
      asks(row: Row) {
        return (
          <li key={row.id} className={held.owner.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      compares(row: Row) {
        return (
          <li key={row.id} className={held.owner.selected === row.id ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return (
          <div>
            <ul id="asks">{list(rowsOf(4), this.asks)}</ul>
            <ul id="compares">{list(rowsOf(4), this.compares)}</ul>
          </div>
        );
      }
    }
    class Page extends Component {
      render() {
        return (
          <div>
            <Owner />
            <Other />
          </div>
        );
      }
    }
    const html = await renderToString(<Page />);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    containers.push(container);
    container.innerHTML = html;
    hydrateRoot(<Page />, container);
    flushSync();
    await afterTheWork();
    const asks = container.querySelector("#asks") as HTMLElement;
    const compares = container.querySelector("#compares") as HTMLElement;
    expect(marked(asks)).toEqual(["row 1"]);

    held.owner.selected = 2;
    flushSync();
    expect(marked(compares)).toEqual(["row 2"]);
    expect(marked(asks)).toEqual(["row 2"]);

    release();
    await afterTheWork();
    flushSync();
    await afterTheWork();
    flushSync();
    held.owner.selected = 4;
    flushSync();
    expect(marked(compares)).toEqual(["row 4"]);
    expect(marked(asks)).toEqual(["row 4"]);
  });

  /**
   * While the owner waits in `@deferHydration`, a write reads nothing: a handler that passes through a state the
   * value cannot be read in finishes, and an effect that writes depends on no more than it read itself.
   */
  describe("a write while the owner waits in its deferral reads nothing", () => {
    interface Item {
      id: number;
    }
    const held = { owner: undefined as unknown as Owner, other: undefined as unknown as Other, effectRuns: 0 };
    let gate = Promise.resolve();
    class Owner extends Component {
      @state items: Item[] = [{ id: 1 }, { id: 2 }, { id: 3 }];
      @state index = 2;
      @state extra = 0;
      active = this.use(Active, () => ({ value: this.items[this.index].id + this.extra }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.owner = this;
      }
      @deferHydration wait() {
        return gate;
      }
      replace(): void {
        this.items = [{ id: 7 }];
        this.index = 0;
      }
      render() {
        return <p>owner</p>;
      }
    }
    class Other extends Component {
      @state moved = false;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.other = this;
      }
      @effectLike()
      move(): void {
        if (!this.moved) return;
        held.effectRuns++;
        held.owner.index = 1;
      }
      asks(id: number) {
        return (
          <li key={id} className={held.owner.active.is(id) ? "on" : ""}>
            {id}
          </li>
        );
      }
      compares(id: number) {
        const owner = held.owner;
        return (
          <li key={id} className={owner.items[owner.index].id + owner.extra === id ? "on" : ""}>
            {id}
          </li>
        );
      }
      render() {
        return (
          <div>
            <ul id="asks">{list(IDS, this.asks)}</ul>
            <ul id="compares">{list(IDS, this.compares)}</ul>
          </div>
        );
      }
    }
    const IDS = [1, 2, 3, 7];
    class Page extends Component {
      render() {
        return (
          <div>
            <Owner />
            <Other />
          </div>
        );
      }
    }
    async function hydrateWaiting(): Promise<HTMLElement> {
      const html = await renderToString(<Page />);
      gate = new Promise<void>(() => {});
      const container = document.createElement("div");
      document.body.appendChild(container);
      containers.push(container);
      container.innerHTML = html;
      hydrateRoot(<Page />, container);
      flushSync();
      await afterTheWork();
      return container;
    }

    test("a handler whose first write leaves the value unreadable", async () => {
      const container = await hydrateWaiting();
      expect(() => held.owner.replace()).not.toThrow();
      flushSync();
      expect(held.owner.index).toBe(0);
      expect(marked(container.querySelector("#compares") as HTMLElement)).toEqual(["7"]);
      expect(marked(container.querySelector("#asks") as HTMLElement)).toEqual(["7"]);
    });

    test("an effect that writes the value", async () => {
      const container = await hydrateWaiting();
      held.effectRuns = 0;
      // Start the effect: it writes `index` once.
      held.other.moved = true;
      flushSync();
      expect(held.effectRuns).toBe(1);
      // `extra` is read by the value, never by the effect.
      held.owner.extra = 1;
      flushSync();
      expect(held.effectRuns).toBe(1);
      expect(marked(container.querySelector("#asks") as HTMLElement)).toEqual(["3"]);
      expect(marked(container.querySelector("#compares") as HTMLElement)).toEqual(["3"]);
    });
  });

  test("an effect that writes the value from its own answer runs as often as it would with `===`", () => {
    let runs = 0;
    class Owner extends Component {
      @state selected = 1;
      active = this.use(Active, () => ({ value: this.selected }));
      @effectLike()
      toggle(): void {
        runs++;
        this.selected = this.active.is(1) ? 2 : 1;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={this.active.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(rowsOf(3), this.row)}</ul>;
      }
    }
    let container!: HTMLElement;
    const codes = reportsDuring(() => {
      container = mount(<Owner />);
      flushSync();
    });
    // With `this.selected === 1 ? 2 : 1` the effect runs once: it does not depend on what it wrote.
    expect(runs).toBe(1);
    expect(codes).toEqual([]);
    expect(marked(container)).toEqual(["row 2"]);
  });

  /**
   * An effect and its own writes, held against the same effect written with `===`: it does not run
   * again for what its own write moved, and it goes on following every other source of the value.
   */
  describe("an effect that writes what the value is made of", () => {
    test("goes on following the sources it did not write", () => {
      const seen: boolean[] = [];
      let owner!: Owner;
      class Owner extends Component {
        @state base = 1;
        @state offset = 2;
        active = this.use(Active, () => ({ value: this.base + this.offset }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          owner = this;
        }
        @effectLike()
        follow(): void {
          seen.push(this.active.is(1));
          if (this.offset > 0) this.offset = 0;
        }
        row(row: Row) {
          return <li key={row.id}>{this.active.is(row.id) ? "on" : ""}</li>;
        }
        render() {
          return <ul>{list(rowsOf(3), this.row)}</ul>;
        }
      }
      mount(<Owner />);
      owner.base = 2;
      flushSync();
      owner.base = 1;
      flushSync();
      // With `this.base + this.offset === 1`: [false, false, true].
      expect(seen.at(-1)).toBe(true);
    });

    test("over another Active, does not run again for what its write moved", () => {
      let runs = 0;
      class Owner extends Component {
        @state selected = 1;
        a = this.use(Active, () => ({ value: this.selected }));
        b = this.use(Active, (self: Owner) => ({ value: self.a.is(1) ? 1 : 0 }));
        @effectLike()
        toggle(): void {
          runs++;
          this.selected = this.b.is(1) ? 2 : 1;
        }
        row(row: Row) {
          return <li key={row.id}>{this.a.is(row.id) && this.b.is(0) ? "on" : ""}</li>;
        }
        render() {
          return <ul>{list(rowsOf(3), this.row)}</ul>;
        }
      }
      const codes = reportsDuring(() => {
        mount(<Owner />);
        flushSync();
      });
      expect(runs).toBe(1);
      expect(codes).toEqual([]);
    });

    test("that writes and then asks does not depend on the answer, and leaves a later write alone", () => {
      let runs = 0;
      let owner!: Owner;
      class Owner extends Component {
        @state selected = 0;
        active = this.use(Active, () => ({ value: this.selected }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          owner = this;
        }
        @effectLike()
        pick(): void {
          runs++;
          this.selected = 2;
          void this.active.is(2);
        }
        row(row: Row) {
          return <li key={row.id}>{this.active.is(row.id) ? "on" : ""}</li>;
        }
        render() {
          return <ul>{list(rowsOf(3), this.row)}</ul>;
        }
      }
      mount(<Owner />);
      owner.selected = 3;
      flushSync();
      // With `this.selected = 2; this.selected === 2`: one run, and the handler's 3 stays.
      expect(runs).toBe(1);
      expect(owner.selected).toBe(3);
    });

    /**
     * The same effect, and a write of the other source by someone else before the keys move — a
     * parent's `@mounted`, then a parent's effect, both after the child's effect in the same commit. The
     * move is not the effect's alone, so it runs again, as it would with `===`.
     */
    test.each(["@mounted", "an effect"])("runs again when %s also wrote a source before the keys moved", (by) => {
      const seen: boolean[] = [];
      const holder = { owner: undefined as unknown as Owner };
      class Owner extends Component {
        @state base = 3;
        @state offset = 2;
        active = this.use(Active, () => ({ value: this.base + this.offset }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          holder.owner = this;
        }
        @effectLike()
        follow(): void {
          seen.push(this.active.is(1));
          if (this.offset > 0) this.offset = 0;
        }
        row(row: Row) {
          return <li key={row.id}>{this.active.is(row.id) ? "on" : ""}</li>;
        }
        render() {
          return <ul>{list(rowsOf(3), this.row)}</ul>;
        }
      }
      class ByMount extends Component {
        @mounted ready(): void {
          holder.owner.base = 1;
        }
        render() {
          return <Owner />;
        }
      }
      class ByEffect extends Component {
        @effectLike()
        write(): void {
          holder.owner.base = 1;
        }
        render() {
          return <Owner />;
        }
      }
      mount(by === "@mounted" ? <ByMount /> : <ByEffect />);
      flushSync();
      // With `this.base + this.offset === 1`: [false, true] — the effect depends on `base`.
      expect(seen).toEqual([false, true]);
    });
  });

  /** One Active over another, in either order of declaration: the rows end right, and nothing is reported. */
  describe("an Active over another", () => {
    test("is silent for an Active over another Active declared after it", () => {
      configureDev({ strictRender: true });
      try {
        let table!: Table;
        class Table extends Component {
          @state rows = rowsOf(3);
          @state selected = 1;
          b = this.use(Active, (self: Table) => ({ value: self.a.is(3) ? 3 : 0 }));
          a = this.use(Active, () => ({ value: this.selected }));
          constructor(...args: ConstructorParameters<typeof Component>) {
            super(...args);
            table = this;
          }
          row(row: Row) {
            const a = this.a.is(row.id) ? "a" : "";
            const b = this.b.is(row.id) ? "b" : "";
            return (
              <li key={row.id} className={`${a}${b}` === "ab" ? "on" : ""}>
                {row.label}
              </li>
            );
          }
          render() {
            return <ul>{list(this.rows, this.row)}</ul>;
          }
        }
        const container = mount(<Table />);
        const codes = reportsDuring(() => {
          table.selected = 3;
          flushSync();
        });
        expect(codes).toEqual([]);
        expect(marked(container)).toEqual(["row 3"]);
      } finally {
        configureDev({ strictRender: false });
      }
    });

    test("is silent for a chain of Actives a @watchProp moves, declared top first", () => {
      configureDev({ strictRender: true });
      try {
        let parent!: { sel: number };
        class Table extends Component<{ sel: number }> {
          @state rows = rowsOf(3);
          @state selected = 1;
          c = this.use(Active, (self: Table) => ({ value: self.b.is(3) ? 3 : 0 }));
          b = this.use(Active, (self: Table) => ({ value: self.a.is(3) ? 3 : 0 }));
          a = this.use(Active, () => ({ value: this.selected }));
          @watchProp((props: { sel: number }) => props.sel)
          follow(): void {
            this.selected = this.props.sel;
          }
          row(row: Row) {
            return (
              <li key={row.id} className={this.c.is(row.id) ? "on" : ""}>
                {row.label}
              </li>
            );
          }
          render() {
            return <ul>{list(this.rows, this.row)}</ul>;
          }
        }
        class Parent extends Component {
          @state sel = 1;
          constructor(...args: ConstructorParameters<typeof Component>) {
            super(...args);
            parent = this;
          }
          render() {
            return <Table sel={this.sel} />;
          }
        }
        const container = mount(<Parent />);
        const codes = reportsDuring(() => {
          parent.sel = 3;
          flushSync();
        });
        expect(codes).toEqual([]);
        expect(marked(container)).toEqual(["row 3"]);
      } finally {
        configureDev({ strictRender: false });
      }
    });
  });

  /**
   * A value that cannot be read while the render builds no row reads nothing, as `===` in the row reads nothing:
   * the render that guards it is shown, and the rows come back when the value can be read again.
   */
  describe("a value that cannot be read is read where the rows read it", () => {
    interface Doc {
      rows: Row[];
      pick: number;
    }
    function tableOf(asks: boolean) {
      const held = { table: undefined as unknown as Table };
      class Table extends Component {
        @state doc: Doc | undefined = { rows: rowsOf(3), pick: 2 };
        @state hasError = false;
        active = this.use(Active, () => ({ value: (this.doc as Doc).pick }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          held.table = this;
        }
        @catchError failed(): boolean {
          if (this.hasError) return false;
          this.hasError = true;
          return true;
        }
        row(row: Row) {
          const on = asks ? this.active.is(row.id) : (this.doc as Doc).pick === row.id;
          return (
            <li key={row.id} className={on ? "on" : ""}>
              {row.label}
            </li>
          );
        }
        render() {
          if (this.hasError) return <p>own fallback</p>;
          if (this.doc === undefined) return <p>no document</p>;
          return <ul>{list(this.doc.rows, this.row)}</ul>;
        }
      }
      return { held, Table };
    }

    test.each([
      ["asks", true],
      ["compares", false],
    ])("a render that guards the value (%s)", (_, asks) => {
      const { held, Table } = tableOf(asks);
      const container = mount(<Table />);
      expect(marked(container)).toEqual(["row 2"]);
      held.table.doc = undefined;
      flushSync();
      expect(container.textContent).toBe("no document");
      held.table.doc = { rows: rowsOf(3), pick: 3 };
      flushSync();
      expect(marked(container)).toEqual(["row 3"]);
      held.table.doc = { rows: rowsOf(3), pick: 1 };
      flushSync();
      expect(marked(container)).toEqual(["row 1"]);
    });

    test.each([
      ["asks", true],
      ["compares", false],
    ])("a row that reads it throws, and the owner's own fallback is shown (%s)", (_, asks) => {
      const { held, Table } = tableOf(asks);
      const container = mount(<Table />);
      // The rows stay, the value goes: every row that is built reads it and throws.
      held.table.doc = Object.defineProperty({ rows: rowsOf(3) }, "pick", { get: failingRead }) as Doc;
      flushSync();
      expect(container.textContent).toBe("own fallback");
    });

    function failingRead(): number {
      throw new Error("unreadable");
    }

    function rowsTable(asks: boolean) {
      const held = { table: undefined as unknown as Table, errors: 0 };
      class Table extends Component {
        @state rows = rowsOf(3);
        @state index = 0;
        active = this.use(Active, () => ({ value: this.rows[this.index].id }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          held.table = this;
        }
        @catchError caught(): boolean {
          held.errors++;
          return true;
        }
        row(row: Row) {
          const on = asks ? this.active.is(row.id) : this.rows[this.index].id === row.id;
          return (
            <li key={row.id} className={on ? "on" : ""}>
              {row.label}
            </li>
          );
        }
        render() {
          return <ul>{list(this.rows, this.row)}</ul>;
        }
      }
      return { held, Table };
    }

    test.each([
      ["asks", true],
      ["compares", false],
    ])("every write that leaves it unreadable throws in a row, and the move after is shown (%s)", (_, asks) => {
      const { held, Table } = rowsTable(asks);
      const container = mount(<Table />);
      const errors: number[] = [];
      for (const index of [9, 8, 7]) {
        held.table.index = index;
        flushSync();
        errors.push(held.errors);
      }
      expect(errors).toEqual([1, 2, 3]);
      held.table.index = 1;
      flushSync();
      expect(marked(container)).toEqual(["row 2"]);
      held.table.index = 2;
      flushSync();
      expect(marked(container)).toEqual(["row 3"]);
    });

    function countingTable(asks: boolean) {
      const held = { table: undefined as unknown as Table, caught: 0, built: 0 };
      class Table extends Component {
        @state pick: { id: number } = { id: 1 };
        @state failures = 0;
        @state other = 0;
        active = this.use(Active, () => ({ value: this.pick.id }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          held.table = this;
        }
        @catchError caught(): boolean {
          held.caught++;
          if (held.caught > 100) return false;
          this.failures++;
          return true;
        }
        row(row: Row) {
          held.built++;
          const on = asks ? this.active.is(row.id) : this.pick.id === row.id;
          return (
            <li key={row.id} className={on ? "on" : ""}>
              {row.label}
            </li>
          );
        }
        render() {
          return (
            <div>
              <b>
                {this.failures}/{this.other}
              </b>
              <ul>{list(FOUR, this.row)}</ul>
            </div>
          );
        }
      }
      const FOUR = rowsOf(4);
      return { held, Table };
    }

    test.each([
      ["asks", true],
      ["compares", false],
    ])(
      "an unreadable value and an owner that renders for its own reasons settle after one error a row (%s)",
      (_, asks) => {
        const { held, Table } = countingTable(asks);
        mount(<Table />);
        held.caught = 0;
        held.built = 0;
        held.table.pick = Object.defineProperty({}, "id", { get: failingRead }) as { id: number };
        flushSync();
        // Each of the four rows reads it and throws once: the boundary's own write renders the owner again, and the
        // rows the throw kept from the page run then. No source of the value moved, so no row that threw runs again.
        expect([held.caught, held.built]).toEqual([4, 4]);
        held.table.other = 1;
        flushSync();
        expect([held.caught, held.built]).toEqual([4, 4]);
      },
    );

    test.each([
      ["asks", true],
      ["compares", false],
    ])("readable again on a key no row has, the row that threw is not left marked (%s)", (_, asks) => {
      const held = { table: undefined as unknown as Table };
      class Table extends Component {
        @state pick: { id: number } | undefined = { id: 1 };
        active = this.use(Active, () => ({ value: (this.pick as { id: number }).id }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          held.table = this;
        }
        @catchError caught(): boolean {
          return true;
        }
        row(row: Row) {
          const on = asks ? this.active.is(row.id) : (this.pick as { id: number }).id === row.id;
          return (
            <li key={row.id} className={on ? "on" : ""}>
              {row.label}
            </li>
          );
        }
        render() {
          return <ul>{list(THREE, this.row)}</ul>;
        }
      }
      const THREE = rowsOf(3);
      const container = mount(<Table />);
      expect(marked(container)).toEqual(["row 1"]);
      held.table.pick = undefined;
      flushSync();
      held.table.pick = { id: 99 };
      flushSync();
      expect(marked(container)).toEqual([]);
    });
  });

  /**
   * A value whose read failed on a branch it had not read before: a write on that branch reaches the owner, which
   * reads it again, and from then on a move builds two rows.
   */
  test("unreadable on a new branch, a write there makes it readable again", () => {
    const held = { page: undefined as unknown as Page, picker: undefined as unknown as Picker, built: [] as number[] };
    class Picker extends Component {
      sel = this.use(Active, () => ({ value: held.page.useB ? (held.page.b as { id: number }).id : held.page.a }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.picker = this;
      }
      render() {
        return <i />;
      }
    }
    class Page extends Component {
      @state a = 1;
      @state useB = false;
      @state b: { id: number } | null = null;
      @state ready = true;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.page = this;
      }
      row(row: Row) {
        held.built.push(row.id);
        return (
          <li key={row.id} className={this.ready && held.picker.sel.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return (
          <div>
            <Picker />
            <ul>{list(TWENTY, this.row)}</ul>
          </div>
        );
      }
    }
    const TWENTY = rowsOf(20);
    const container = mount(<Page />);
    expect(marked(container)).toEqual(["row 1"]);
    held.page.ready = false;
    held.page.useB = true;
    flushSync();
    held.page.b = { id: 2 };
    flushSync();
    held.page.ready = true;
    flushSync();
    expect(marked(container)).toEqual(["row 2"]);
    held.page.b = { id: 5 };
    flushSync();
    held.built = [];
    held.page.b = { id: 9 };
    flushSync();
    expect(marked(container)).toEqual(["row 9"]);
    expect([...new Set(held.built)].sort((x, y) => x - y)).toEqual([5, 9]);
  });

  /** A value callback that throws once: the owner renders again on the next write, as with `===` in the row. */
  test("a value callback that throws leaves the owner able to render again", () => {
    let table!: Table;
    class Table extends Component {
      @state rows = rowsOf(3);
      @state index = 0;
      @state note = "a";
      selection = this.use(Active, () => ({ value: this.rows[this.index].id }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={this.selection.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return (
          <div>
            <p>{this.note}</p>
            <ul>{list(this.rows, this.row)}</ul>
          </div>
        );
      }
    }
    const container = mount(<Table />);
    expect(marked(container)).toEqual(["row 1"]);
    table.index = 9;
    expect(() => flushSync()).toThrow();
    table.index = 1;
    table.note = "b";
    flushSync();
    expect(container.querySelector("p")?.textContent).toBe("b");
    expect(marked(container)).toEqual(["row 2"]);
  });

  /**
   * An Active handed to rows of another component, whose owner is then torn down: the rows still get the
   * comparison, and the gone owner's hook listens to nothing again.
   */
  test("rows asking an Active whose owner is gone compare, and the hook listens to nothing", () => {
    let page!: Page;
    const held: { selection: Active | undefined } = { selection: undefined };
    class Picker extends Component {
      selection = this.use(Active, () => ({ value: page.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.selection = this.selection;
      }
      render() {
        return <i />;
      }
    }
    class Page extends Component {
      @state rows = rowsOf(2);
      @state selected = 1;
      @state shown = true;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        page = this;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={held.selection?.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return (
          <div>
            {this.shown ? <Picker /> : null}
            <ul>{list(this.rows, this.row)}</ul>
          </div>
        );
      }
    }
    const container = mount(<Page />);
    page.shown = false;
    flushSync();
    page.rows = rowsOf(3);
    flushSync();
    expect(marked(container)).toEqual(["row 1"]);
    expect((held.selection as unknown as { sources: unknown }).sources).toBeUndefined();
  });

  /**
   * Rows of a list in one component asking an Active of a component that updates later in the same drain:
   * a row built before that update answers as its strict second build does, nothing is reported, and the
   * update marks it again, so the rows end right.
   */
  test("a row built before its Active's owner updates is reported for nothing and ends right", () => {
    configureDev({ strictRender: true });
    try {
      let host!: Host;
      const held: { selection: Active | undefined } = { selection: undefined };
      class Deep extends Component {
        selection = this.use(Active, () => ({ value: host.selected }));
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          held.selection = this.selection;
        }
        render() {
          return <i />;
        }
      }
      class Host extends Component {
        @state rows = rowsOf(3);
        @state selected = 1;
        @state tick = 0;
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          host = this;
        }
        row(row: Row) {
          return (
            <li key={row.id} className={held.selection?.is(row.id) ? "on" : ""} data-tick={this.tick}>
              {row.label}
            </li>
          );
        }
        render() {
          return (
            <div>
              <ul>{list(this.rows, this.row)}</ul>
              <Deep />
            </div>
          );
        }
      }
      let container!: HTMLElement;
      container = mount(<Host />);
      // The rows are built once more, now that Deep exists, and ask its Active.
      host.tick = 1;
      flushSync();
      expect(marked(container)).toEqual(["row 1"]);
      const codes = reportsDuring(() => {
        host.selected = 2;
        host.tick = 2;
        flushSync();
      });
      expect(codes).toEqual([]);
      expect(marked(container)).toEqual(["row 2"]);
    } finally {
      configureDev({ strictRender: false });
    }
  });

  test("a value that stays NaN builds no row again", () => {
    let table!: Table;
    let ran: number[] = [];
    class Table extends Component {
      @state rows = [...rowsOf(2), { id: Number.NaN, label: "nan" }];
      @state value = Number.NaN;
      @state other = 0;
      selection = this.use(Active, () => ({ value: this.value }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        ran.push(row.id);
        return (
          <li key={String(row.id)} className={this.selection.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul data-other={this.other}>{list(this.rows, this.row)}</ul>;
      }
    }
    mount(<Table />);
    ran = [];
    table.other = 1;
    flushSync();
    expect(ran).toEqual([]);
  });

  /**
   * A list in one component asking an Active of a component that updates after it, the value moving twice
   * before that update — set by a handler, then reset or clamped by the owner's `@watchProp`. The rows end
   * as `===` would have them.
   */
  test.each([
    ["reset", 1, ["row 1"]],
    ["clamped", 2, ["row 2"]],
  ] as const)(
    "rows of another component, the value moved twice before its owner updates (%s)",
    (_, bound, expected) => {
      let host!: Host;
      let deep!: Deep;
      const held: { selection: Active | undefined } = { selection: undefined };
      class Deep extends Component<{ page: number }> {
        @state selected = 1;
        selection = this.use(Active, () => ({ value: this.selected }));
        constructor(...args: ConstructorParameters<typeof Component<{ page: number }>>) {
          super(...args);
          held.selection = this.selection;
          deep = this;
        }
        @watchProp((props: { page: number }) => props.page)
        turned(): void {
          if (this.selected > bound) this.selected = bound;
        }
        render() {
          return <i />;
        }
      }
      class Host extends Component {
        @state rows = rowsOf(3);
        @state page = 0;
        constructor(...args: ConstructorParameters<typeof Component>) {
          super(...args);
          host = this;
        }
        row(row: Row) {
          return (
            <li key={row.id} className={held.selection?.is(row.id) ? "on" : ""} data-page={this.page}>
              {row.label}
            </li>
          );
        }
        render() {
          return (
            <div>
              <ul>{list(this.rows, this.row)}</ul>
              <Deep page={this.page} />
            </div>
          );
        }
      }
      const container = mount(<Host />);
      host.page = 1;
      flushSync();
      expect(marked(container)).toEqual(["row 1"]);
      deep.selected = 3;
      host.page = 2;
      flushSync();
      expect(marked(container)).toEqual(expected);
    },
  );

  /**
   * Rows of another component that asked an Active before its owner went: from then on they follow the
   * value by comparing, as `===` would — whether the owner was removed or rebuilt under a new key.
   */
  test.each(["removed", "rebuilt"])("rows of another component follow the value once its owner is %s", (how) => {
    let page!: Page;
    const held: { selection: Active | undefined } = { selection: undefined };
    class Picker extends Component {
      selection = this.use(Active, () => ({ value: page.selected }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.selection = this.selection;
      }
      render() {
        return <i />;
      }
    }
    class Page extends Component {
      @state rows = rowsOf(3);
      @state selected = 1;
      @state shown = true;
      @state generation = 0;
      @state tick = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        page = this;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={held.selection?.is(row.id) ? "on" : ""} data-tick={this.tick}>
            {row.label}
          </li>
        );
      }
      render() {
        return (
          <div>
            {this.shown ? <Picker key={this.generation} /> : null}
            <ul>{list(this.rows, this.row)}</ul>
          </div>
        );
      }
    }
    const container = mount(<Page />);
    page.tick = 1;
    flushSync();
    expect(marked(container)).toEqual(["row 1"]);
    if (how === "removed") page.shown = false;
    else page.generation = 1;
    flushSync();
    page.selected = 2;
    flushSync();
    expect(marked(container)).toEqual(["row 2"]);
  });

  test("creating a thousand rows reads the value once, not once a row", () => {
    let reads = 0;
    class Table extends Component {
      @state rows = rowsOf(1000);
      @state selected = 5;
      selection = this.use(Active, () => {
        reads++;
        return { value: this.selected };
      });
      row(row: Row) {
        return (
          <li key={row.id} className={this.selection.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const container = mount(<Table />);
    expect(marked(container)).toEqual(["row 5"]);
    expect(reads).toBe(1);
  });

  /** A `@compute` a row reads, asking `is` itself: it gets the comparison and follows the value. */
  test("a @compute asking is inside a row follows the value", () => {
    let table!: Table;
    class Table extends Component {
      @state rows = rowsOf(3);
      @state selected = 1;
      selection = this.use(Active, () => ({ value: this.selected }));
      @compute get firstOn(): boolean {
        return this.selection.is(1);
      }
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={this.selection.is(row.id) ? "on" : ""} data-first={String(this.firstOn)}>
            {row.label}
          </li>
        );
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const container = mount(<Table />);
    const first = () => Array.from(container.querySelectorAll("li"), (li) => li.getAttribute("data-first"));
    expect(first()).toEqual(["true", "true", "true"]);
    table.selected = 3;
    flushSync();
    expect(first()).toEqual(["false", "false", "false"]);
    expect(marked(container)).toEqual(["row 3"]);
  });

  /** A value that reads one source or another: the source it stopped reading no longer reaches the owner. */
  test("a value that stops reading a source lets go of it", () => {
    let table!: Table;
    let store!: Store;
    let renders = 0;
    class Store extends Component {
      @state a = 1;
      @state b = 2;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        store = this;
      }
      render() {
        return <i />;
      }
    }
    class Table extends Component {
      @state rows = rowsOf(3);
      @state useA = true;
      selection = this.use(Active, () => ({ value: this.useA ? store.a : store.b }));
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        table = this;
      }
      row(row: Row) {
        return (
          <li key={row.id} className={this.selection.is(row.id) ? "on" : ""}>
            {row.label}
          </li>
        );
      }
      render() {
        renders++;
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    mount(<Store />);
    const container = mount(<Table />);
    expect(marked(container)).toEqual(["row 1"]);
    table.useA = false;
    flushSync();
    expect(marked(container)).toEqual(["row 2"]);
    const rendered = renders;
    store.a = 3;
    flushSync();
    expect(renders).toBe(rendered);
    store.b = 3;
    flushSync();
    expect(marked(container)).toEqual(["row 3"]);
  });
});
