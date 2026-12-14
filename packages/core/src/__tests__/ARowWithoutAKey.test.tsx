import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Component, bootstrap, catchError, list, state, unmount } from "../index";
import { flushSync } from "../testing";
import { resetDiagnostics } from "../debug/diagnostics";

/**
 * A list row whose element carries no key — RMD067, thrown in every build.
 *
 * A row's key is what the DOM match finds its node by once a new object stands for its item, so a row without one
 * has no answer to give, and the list refuses it rather than guessing. The throw is the row's, caught as a row's
 * callback throwing is: in the list's first pass the list is not kept, and each render of its owner builds it
 * again; in a later one the row shows what it showed, and is built again once what it read moves.
 */
type Row = { id: number };

const containers: HTMLElement[] = [];
function container(): HTMLElement {
  const element = document.createElement("div");
  document.body.appendChild(element);
  containers.push(element);
  return element;
}

beforeEach(() => {
  resetDiagnostics();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  for (const element of containers.splice(0)) {
    unmount(element);
    element.remove();
  }
  vi.restoreAllMocks();
});

describe("a list row whose key is an object", () => {
  /**
   * `key={item}` — the item, not a value of it. Every row's key then reads "[object Object]": one key for all the
   * rows, which no row can be found by. TypeScript rejects it; a cast or plain JavaScript does not, so the list does.
   */
  test("throws RMD067, as a row without a key does", () => {
    const messages: string[] = [];
    const collector = globalThis.__RAMONDA_DIAGNOSTICS__;
    globalThis.__RAMONDA_DIAGNOSTICS__ = (record) => {
      messages.push(`${record.code} ${record.message}`);
    };
    class Table extends Component {
      rows: Row[] = [{ id: 1 }, { id: 2 }];
      row(row: Row) {
        return <li key={row as unknown as string}>{row.id}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    try {
      expect(() => bootstrap(<Table />, container())).toThrow(
        /^\[RMD067\] A row rendered by Table has an object for its key/,
      );
    } finally {
      globalThis.__RAMONDA_DIAGNOSTICS__ = collector;
    }
    expect(messages.find((message) => message.startsWith("RMD067") && message.includes("item 0"))).toBeDefined();
  });

  test('a symbol is no key either: each reads "Symbol()"', () => {
    class Table extends Component {
      rows: Row[] = [{ id: 1 }, { id: 2 }];
      row(row: Row) {
        return <li key={Symbol() as unknown as string}>{row.id}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    expect(() => bootstrap(<Table />, container())).toThrow(
      /^\[RMD067\] A row rendered by Table has a symbol for its key/,
    );
  });

  /**
   * A key is a string or a number, as its type says. A boolean reads as one of two keys for every row; a date reads
   * differently per row but is an object all the same — `key={event.at.getTime()}` is its number.
   */
  test("a boolean and a date are no key either: a key is a string or a number", () => {
    class Flags extends Component {
      rows: Row[] = [{ id: 1 }];
      row(row: Row) {
        return <li key={(row.id === 1) as unknown as string}>{row.id}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    class Dates extends Component {
      rows: Row[] = [{ id: 1 }];
      row(row: Row) {
        return <li key={new Date(row.id) as unknown as string}>{row.id}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    expect(() => bootstrap(<Flags />, container())).toThrow(
      /^\[RMD067\] A row rendered by Flags has a boolean for its key: a key is a string or a number/,
    );
    expect(() => bootstrap(<Dates />, container())).toThrow(
      /^\[RMD067\] A row rendered by Dates has an object for its key/,
    );
  });

  test("a function is no key either", () => {
    class Table extends Component {
      rows: Row[] = [{ id: 1 }];
      row(row: Row) {
        return <li key={this.row as unknown as string}>{row.id}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    expect(() => bootstrap(<Table />, container())).toThrow(
      /^\[RMD067\] A row rendered by Table has a function for its key/,
    );
  });
});

describe("a list row without a key", () => {
  test("throws RMD067, naming the owner, and development names the row", () => {
    const codes: string[] = [];
    const messages: string[] = [];
    const collector = globalThis.__RAMONDA_DIAGNOSTICS__;
    globalThis.__RAMONDA_DIAGNOSTICS__ = (record) => {
      codes.push(record.code);
      messages.push(record.message);
    };
    class Table extends Component {
      rows: Row[] = [{ id: 1 }];
      row(row: Row) {
        return <li>{row.id}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    try {
      expect(() => bootstrap(<Table />, container())).toThrow(/^\[RMD067\] A row rendered by Table has no key/);
    } finally {
      globalThis.__RAMONDA_DIAGNOSTICS__ = collector;
    }
    expect(codes).toContain("RMD067");
    expect(messages.find((message) => message.includes("item 0"))).toBeDefined();
  });

  test("in the first pass, keeps no list: each render throws again, until the row has its key", async () => {
    const held = { table: undefined as unknown as Table, caught: [] as string[] };
    class Table extends Component {
      @state rows: Row[] = [{ id: 1 }, { id: 2 }, { id: 3 }];
      @state keyed = false;
      @state other = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.table = this;
      }
      @catchError caught(error: unknown): boolean {
        held.caught.push((error as Error).message.slice(0, 8));
        return true;
      }
      row(row: Row) {
        return <li key={row.id === 2 && !this.keyed ? undefined : row.id}>{row.id}</li>;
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
    const element = container();
    bootstrap(<Table />, element);
    flushSync();
    const shown = () => Array.from(element.querySelectorAll("li"), (li) => li.textContent).join(",");
    const first = shown();
    held.table.other++;
    flushSync();
    const next = shown();
    held.table.keyed = true;
    flushSync();
    expect({ caught: held.caught, first, next, keyed: shown() }).toEqual({
      caught: ["[RMD067]", "[RMD067]"],
      first: "",
      next: "",
      keyed: "1,2,3",
    });
  });

  test("in a later pass, is the row's error: it shows what it showed, and is built again once it has its key", () => {
    const held = { table: undefined as unknown as Table, caught: [] as string[] };
    class Table extends Component {
      @state rows: Row[] = [{ id: 1 }, { id: 2 }, { id: 3 }];
      @state keyless = false;
      @state label = "a";
      @state other = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.table = this;
      }
      @catchError caught(error: unknown): boolean {
        held.caught.push((error as Error).message.slice(0, 8));
        return true;
      }
      row(row: Row) {
        const label = this.label;
        return <li key={row.id === 2 && this.keyless ? undefined : row.id}>{`${row.id}${label}`}</li>;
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
    const element = container();
    bootstrap(<Table />, element);
    flushSync();
    const shown = () => Array.from(element.querySelectorAll("li"), (li) => li.textContent).join(",");
    held.table.keyless = true;
    held.table.label = "b";
    flushSync();
    const after = shown();
    held.table.other++;
    flushSync();
    const next = shown();
    held.table.keyless = false;
    flushSync();
    expect({ caught: held.caught, after, next, keyed: shown() }).toEqual({
      caught: ["[RMD067]"],
      after: "1a,2a,3a",
      next: "1b,2a,3b",
      keyed: "1b,2b,3b",
    });
  });
});
