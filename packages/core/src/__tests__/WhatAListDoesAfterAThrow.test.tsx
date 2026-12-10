import { expect, test, vi } from "vitest";
import { Component, bootstrap, catchError, list, state, unmount } from "../index";
import { flushSync } from "../testing";
import { State } from "../reactivity/State";
import { resetDiagnostics } from "../debug/diagnostics";

/**
 * What a list does after a row throws, every way a row can throw: over the array the list had, over a new one
 * — in a row it had or in a row new to it, or before any row, reading a refetched object — and in the list's
 * first pass; in the row's callback, or after it, writing the key onto its element; under an owner that
 * renders the list from its `@catchError`, and under one without.
 *
 * Rows 1 to 3 each show a value of their own. In one tick, row 3's value moves and the row named breaks. Each
 * cell reads: how many errors reached the owner (and RMD009, if it stopped rendering), the page after the
 * throw, after the owner renders for another reason, and after the row is fixed and every value moves; and how
 * many values are still listened to once the list is unmounted.
 *
 * One rule answers every cell but the first pass, over the array the list had and over a new one: the row that
 * threw shows what it showed — nothing, if it is new — and runs again once what it read moves; the list draws
 * every other row of the array on the next render. Reading a refetched object that throws, the list carries no
 * identity across, and draws the array.
 */
const EXPECTED: Record<string, string> = {
  "same callback boundary": "errors 1 | after 1:0,2:0,3:1 | next 1:0,2:0,3:1 | fixed 1:10,2:11,3:11 | heard 0",
  "same callback none": "errors 1 | after 1:0,2:0,3:0 | next 1:0,2:0,3:1 | fixed 1:10,2:11,3:11 | heard 0",
  "same after boundary": "errors 1 | after 1:0,2:0,3:1 | next 1:0,2:0,3:1 | fixed 1:10,2:11,3:11 | heard 0",
  "same after none": "errors 1 | after 1:0,2:0,3:0 | next 1:0,2:0,3:1 | fixed 1:10,2:11,3:11 | heard 0",
  "new, a row it had callback boundary":
    "errors 1 | after 1:0,2:0,3:1,4:0 | next 1:0,2:0,3:1,4:0 | fixed 1:10,2:11,3:11,4:10 | heard 0",
  "new, a row it had callback none":
    "errors 1 | after 1:0,2:0,3:0 | next 1:0,2:0,3:1,4:0 | fixed 1:10,2:11,3:11,4:10 | heard 0",
  "new, a row it had after boundary":
    "errors 1 | after 1:0,2:0,3:1,4:0 | next 1:0,2:0,3:1,4:0 | fixed 1:10,2:11,3:11,4:10 | heard 0",
  "new, a row it had after none":
    "errors 1 | after 1:0,2:0,3:0 | next 1:0,2:0,3:1,4:0 | fixed 1:10,2:11,3:11,4:10 | heard 0",
  "new, a new row callback boundary":
    "errors 1 | after 1:0,2:0,3:1 | next 1:0,2:0,3:1 | fixed 1:10,2:10,3:11,4:10 | heard 0",
  "new, a new row callback none":
    "errors 1 | after 1:0,2:0,3:0 | next 1:0,2:0,3:1 | fixed 1:10,2:10,3:11,4:10 | heard 0",
  "new, a new row after boundary":
    "errors 1 | after 1:0,2:0,3:1 | next 1:0,2:0,3:1 | fixed 1:10,2:10,3:11,4:10 | heard 0",
  "new, a new row after none": "errors 1 | after 1:0,2:0,3:0 | next 1:0,2:0,3:1 | fixed 1:10,2:10,3:11,4:10 | heard 0",
  "new, before any row callback boundary":
    "errors 1 | after 1:0,2:0,3:1,4:0 | next 1:0,2:0,3:1,4:0 | fixed 1:10,2:10,3:11,4:10 | heard 0",
  "new, before any row callback none":
    "errors 1 | after 1:0,2:0,3:0 | next 1:0,2:0,3:1,4:0 | fixed 1:10,2:10,3:11,4:10 | heard 0",
  // A list whose first build throws is not kept: each render of its owner builds a new one, which throws again —
  // this owner gives up at its 61st error — and an owner whose first render threw renders no more.
  "first callback boundary": "errors 63 | after  | next  | fixed  | heard 0",
  "first callback none": "errors 1 | after  | next  | fixed  | heard 0",
  "first after boundary": "errors 63 | after  | next  | fixed  | heard 0",
  "first after none": "errors 1 | after  | next  | fixed  | heard 0",
};

type Row = { id: number; label?: string };
type Kind = "same" | "new, a row it had" | "new, a new row" | "new, before any row" | "first";
type Where = "callback" | "after";

const listening = (signal: State<number>) => {
  const held = signal as unknown as { _listener?: unknown; _listeners?: Map<unknown, unknown> };
  return held._listeners?.size ?? (held._listener === undefined ? 0 : 1);
};

function operate(kind: Kind, where: Where, boundary: boolean): string {
  resetDiagnostics();
  const said: string[] = [];
  const record = (...args: unknown[]) => said.push(args.map(String).join(" "));
  vi.spyOn(console, "error").mockImplementation(record);
  vi.spyOn(console, "warn").mockImplementation(record);
  vi.spyOn(console, "log").mockImplementation(() => {});
  const values = new Map<number, State<number>>();
  const valueOf = (id: number) => {
    let value = values.get(id);
    if (value === undefined) values.set(id, (value = new State(0)));
    return value;
  };
  let broken: number | undefined;
  const held = { table: undefined as unknown as Table, errors: 0 };
  class Table extends Component {
    @state rows: Row[] = [{ id: 1 }, { id: 2 }, { id: 3 }];
    @state other = 0;
    @state failures = 0;
    constructor(...args: ConstructorParameters<typeof Component>) {
      super(...args);
      held.table = this;
    }
    row(row: Row) {
      const read = valueOf(row.id).get();
      if (row.id === broken && where === "callback") throw new Error(`row ${row.id}`);
      const element = <li>{`${row.id}:${read}`}</li>;
      // The key is written onto the element after the callback, and a frozen one refuses it.
      if (row.id === broken && where === "after")
        Object.freeze((element as unknown as { attributes: object }).attributes);
      return element;
    }
    render() {
      return (
        <div>
          <b>{this.failures + this.other}</b>
          <ul>{list(this.rows, this.row)}</ul>
        </div>
      );
    }
  }
  class Caught extends Table {
    @catchError caught(): boolean {
      held.errors++;
      if (held.errors > 60) return false;
      this.failures++;
      return true;
    }
  }
  const Owner = boundary ? Caught : Table;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const flush = () => {
    try {
      flushSync();
    } catch {
      held.errors++;
    }
  };
  const shown = () => Array.from(container.querySelectorAll("li"), (li) => li.textContent).join(",");

  if (kind === "first") broken = 2;
  try {
    bootstrap(<Owner />, container);
  } catch {
    held.errors++;
  }
  flush();
  if (kind !== "first") {
    valueOf(3).set(1);
    if (kind === "same") {
      broken = 2;
      valueOf(2).set(1);
    } else if (kind === "new, a row it had") {
      broken = 2;
      valueOf(2).set(1);
      held.table.rows = [...held.table.rows, { id: 4 }];
    } else if (kind === "new, a new row") {
      broken = 4;
      held.table.rows = [...held.table.rows, { id: 4 }];
    } else {
      // A refetched object the list reads, to find which row it is, before it builds any.
      const unreadable = Object.defineProperty({ id: 4 }, "label", {
        enumerable: true,
        get() {
          if (broken === -1) throw new Error("unreadable");
          return "x";
        },
      }) as Row;
      broken = -1;
      held.table.rows = [...held.table.rows.map((row) => ({ ...row })), unreadable];
    }
    flush();
  }
  const after = shown();
  held.table.other++;
  flush();
  const next = shown();
  const errors = held.errors;
  broken = undefined;
  for (const value of values.values()) value.set(value.get() + 10);
  flush();
  const fixed = shown();
  const stopped = said.some((line) => line.includes("RMD009")) ? " RMD009" : "";
  unmount(container);
  container.remove();
  const heard = [...values.values()].filter((value) => listening(value) > 0).length;
  vi.restoreAllMocks();
  return `errors ${errors}${stopped} | after ${after} | next ${next} | fixed ${fixed} | heard ${heard}`;
}

for (const kind of ["same", "new, a row it had", "new, a new row", "new, before any row", "first"] as Kind[]) {
  for (const where of ["callback", "after"] as Where[]) {
    if (kind === "new, before any row" && where === "after") continue;
    for (const boundary of [true, false]) {
      const name = `${kind} ${where} ${boundary ? "boundary" : "none"}`;
      test(name, () => {
        expect(operate(kind, where, boundary)).toBe(EXPECTED[name]);
      });
    }
  }
}
