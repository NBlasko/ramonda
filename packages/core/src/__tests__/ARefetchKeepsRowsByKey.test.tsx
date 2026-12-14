import { describe, test, expect, beforeEach } from "vitest";
import { getDOM } from "../test/setup";
import { Component, list, state } from "../index";
import { mounted } from "../base/decorators";

/**
 * A refetch: every row a fresh object meaning the same entity as before — a `fetch`, a `JSON.parse`, a deserialize.
 *
 * A row's key is what carries it across. Each new object is a new item to the list, so its callback runs and
 * whatever changed is rendered; the element it returns carries the item's key, and the DOM match finds the node
 * that key had — the same node, and for a component row the same instance, with its state.
 */

interface Row {
  id: number;
  t: string;
}

let mapperCalls = 0;
let rowMounts = 0;

beforeEach(() => {
  mapperCalls = 0;
  rowMounts = 0;
});

/** A row that can prove it was not re-created: its state only survives if it did. */
class RowView extends Component<{ item: Row }> {
  @state seen = 0;

  @mounted
  count(): void {
    rowMounts++;
    this.seen = 1;
  }

  render() {
    return (
      <li data-seen={String(this.seen)} data-t={this.props.item.t}>
        {this.props.item.t}
      </li>
    );
  }
}

class App extends Component {
  @state rows: Row[] = [
    { id: 1, t: "a" },
    { id: 2, t: "b" },
    { id: 3, t: "c" },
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

class Plain extends Component {
  @state rows: Row[] = [
    { id: 1, t: "a" },
    { id: 2, t: "b" },
    { id: 3, t: "c" },
  ];
  /**
   * A METHOD, not an inline arrow, and that is now load-bearing for the fast path below.
   *
   * A fresh closure per render could have captured anything from that render, and nothing can look
   * inside one — so the engine rebuilds every row for it. A method cannot capture a render's locals,
   * so its reference is stable and the reuse checks apply. See `listEngine.ts`'s `lastBuilder`, and
   * `ListCallbackIdentity.test.tsx` for both halves.
   */
  row(r: Row) {
    mapperCalls++;
    return <li key={r.id}>{r.t}</li>;
  }

  render() {
    return (
      <div>
        <ul>{list(this.rows, this.row)}</ul>
      </div>
    );
  }
}

const texts = (c: Element) =>
  Array.from(c.querySelectorAll("li"))
    .map((li) => li.textContent)
    .join(",");

/**
 * The rows, compared by IDENTITY.
 *
 * `toEqual` on DOM nodes compares them structurally, so two freshly built
 * `<li>a</li>` elements satisfy it — which is exactly what a rebuilt list
 * produces, and exactly what these tests exist to catch. Three of them passed
 * against unmodified code before this was noticed.
 */
function sameRows(container: Element, expected: Element[]): void {
  const actual = Array.from(container.querySelectorAll("li"));
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i]).toBe(expected[i]);
}

describe("a refetch keeps each row by its key", () => {
  test("same data, all-new objects: the rows are the same nodes", async () => {
    const app = await getDOM<Plain>(<Plain />);
    await app.settle();
    const before = [...app.container.querySelectorAll("li")];

    app.instance.rows = [
      { id: 1, t: "a" },
      { id: 2, t: "b" },
      { id: 3, t: "c" },
    ];
    await app.settle();

    sameRows(app.container, before);
    expect(texts(app.container)).toBe("a,b,c");
  });

  test("a refetched row that CHANGED still renders its new value", async () => {
    // A new object is a new item: its callback runs, and what changed is rendered.
    const app = await getDOM<Plain>(<Plain />);
    await app.settle();
    const before = [...app.container.querySelectorAll("li")];

    app.instance.rows = [
      { id: 1, t: "a" },
      { id: 2, t: "B!" },
      { id: 3, t: "c" },
    ];
    await app.settle();

    expect(texts(app.container)).toBe("a,B!,c");
    // Row 2 kept its node — it is the same entity, changed.
    expect(app.container.querySelectorAll("li")[1]).toBe(before[1]);
  });

  test("a refetch that also REORDERS moves the rows", async () => {
    const app = await getDOM<Plain>(<Plain />);
    await app.settle();
    const [a, b, c] = [...app.container.querySelectorAll("li")];

    app.instance.rows = [
      { id: 3, t: "c" },
      { id: 1, t: "a" },
      { id: 2, t: "b" },
    ];
    await app.settle();

    expect(texts(app.container)).toBe("c,a,b");
    sameRows(app.container, [c, a, b]);
  });

  test("per-row component state survives a refetch", async () => {
    // Each row is a component, found by its key: none is destroyed, so none loses what it holds.
    const app = await getDOM<App>(<App />);
    await app.settle();
    expect(rowMounts).toBe(3);
    const before = [...app.container.querySelectorAll("li")];
    expect(before.map((li) => li.getAttribute("data-seen"))).toEqual(["1", "1", "1"]);

    rowMounts = 0;
    app.instance.rows = [
      { id: 1, t: "a" },
      { id: 2, t: "b" },
      { id: 3, t: "c" },
    ];
    await app.settle();

    // Not one row was re-created.
    expect(rowMounts).toBe(0);
    sameRows(app.container, before);
  });

  test("rows of other keys are not given each other's nodes", async () => {
    const app = await getDOM<Plain>(<Plain />);
    await app.settle();
    const before = [...app.container.querySelectorAll("li")];

    app.instance.rows = [
      { id: 7, t: "x" },
      { id: 8, t: "y" },
    ];
    await app.settle();

    expect(texts(app.container)).toBe("x,y");
    const now = [...app.container.querySelectorAll("li")];
    // Other keys, so other nodes.
    expect(now[0]).not.toBe(before[0]);
    expect(now[1]).not.toBe(before[1]);
  });

  test("an update that keeps references still skips the untouched rows", async () => {
    // An unchanged row is the same object, so nothing about it can differ, and its callback does not run.
    const app = await getDOM<Plain>(<Plain />);
    await app.settle();

    mapperCalls = 0;
    app.instance.rows = [app.instance.rows[0], { id: 2, t: "B" }, app.instance.rows[2]];
    await app.settle();

    expect(mapperCalls).toBe(1);
    expect(texts(app.container)).toBe("a,B,c");
  });
});

describe("what a refetch does not keep", () => {
  test("a page of different rows gets its own components", async () => {
    // Page 2 shares no key with page 1, so no component of page 1 — nor what it holds — reaches page 2.
    const app = await getDOM<App>(<App />);
    await app.settle();
    const before = [...app.container.querySelectorAll("li")];
    rowMounts = 0;

    app.instance.rows = [
      { id: 9, t: "x" },
      { id: 10, t: "y" },
      { id: 11, t: "z" },
    ];
    await app.settle();

    expect(rowMounts).toBe(3);
    const now = [...app.container.querySelectorAll("li")];
    for (let i = 0; i < 3; i++) expect(now[i]).not.toBe(before[i]);
  });

  test("a row inserted at the front is new, and the rows below keep theirs", async () => {
    const app = await getDOM<App>(<App />);
    await app.settle();
    const before = [...app.container.querySelectorAll("li")];
    rowMounts = 0;

    app.instance.rows = [
      { id: 0, t: "new" },
      { id: 1, t: "a" },
      { id: 2, t: "b" },
      { id: 3, t: "c" },
    ];
    await app.settle();

    // Exactly one row is new; the three that existed kept their components.
    expect(rowMounts).toBe(1);
    const now = [...app.container.querySelectorAll("li")];
    expect(now[0]).not.toBe(before[0]);
    expect(now[1]).toBe(before[0]);
    expect(now[2]).toBe(before[1]);
    expect(now[3]).toBe(before[2]);
  });

  test("a frozen item renders", async () => {
    // Nothing is written onto an item: a frozen one is an item as any other.
    const app = await getDOM<Plain>(<Plain />);
    await app.settle();

    app.instance.rows = [Object.freeze({ id: 1, t: "frozen" }) as Row];
    await app.settle();

    expect(texts(app.container)).toBe("frozen");
  });
});
