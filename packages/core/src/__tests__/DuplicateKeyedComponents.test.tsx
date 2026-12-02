import { describe, test, expect, beforeEach, vi } from "vitest";
import { getDOM } from "../test/setup";
import { state, destroyed } from "../base/decorators";
import { Component } from "../base/Component";
import { componentsIn } from "../core/DiffAndMerge";
import { list } from "../index";
import { resetDiagnostics } from "../debug/diagnostics";

/**
 * Two sibling components answering the SAME key.
 *
 * User error, and reported as `RMD002` — but the page has to survive it, and survive it on every
 * render rather than once. A region is matched by its owner, which IS the key when the parent wrote
 * one, so two of them collide in the index the diff builds of what was there last time. One entry
 * per owner means the loser is not in the index at all: nothing claims it, and the teardown at the
 * end only walks the index — so its nodes stay in the DOM forever and its `@destroyed` never runs.
 * Once per render, for as long as the mistake is in the source.
 */

let gone: string[] = [];

beforeEach(() => {
  resetDiagnostics();
  gone = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("two components with the same key", () => {
  test("the parent's re-render neither grows the DOM nor loses a teardown", async () => {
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

    for (let pass = 1; pass <= 3; pass++) {
      table.pass = pass;
      await settle();

      // Two rows are rendered, so two are on the page — however many passes have run.
      expect(rows.children).toHaveLength(2);
      expect([...rows.children].map((el) => el.textContent)).toEqual([`first-${pass}`, `second-${pass}`]);

      // And the instance that is no longer on the page was torn down, once per pass. A component with
      // a subscription, a timer or an event listener in `@destroyed` is otherwise still holding them.
      expect(gone).toHaveLength(pass);
      expect(componentsIn(container).filter((c) => c.constructor.name === "Row")).toHaveLength(2);
    }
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
