import { describe, test, expect } from "vitest";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { getDOM, instanceOf } from "../test/setup";
import { renderToString } from "../hydration/ssr";
import { hydrateRoot } from "../hydration/hydrate";
import { state } from "../base/decorators";
import { Component } from "../base/Component";
import { componentsIn } from "../core/DiffAndMerge";
import { list } from "../index";

/**
 * A row whose item is the same object, with nothing it read changed, is claimed and left alone: its node is
 * taken as it is, without a pass over its attributes or its children. Text written into such a row by hand
 * stays, which is what shows the row was not entered — a pass over its children would write the row's own
 * text back.
 */

type Item = { id: number; label: string };

async function table(items: Item[]) {
  class Table extends Component {
    @state items = items;

    row(entry: Item) {
      return <li key={entry.id}>{entry.label}</li>;
    }

    render() {
      return <ul id="rows">{list(this.items, this.row)}</ul>;
    }
  }

  const { container, settle } = await getDOM(<Table />);
  const rows = container.querySelector("#rows")!;
  const owner = componentsIn(container).find((c) => c.constructor.name === "Table") as unknown as Table;
  return {
    rows,
    settle,
    set(next: Item[]) {
      owner.items = next;
    },
    labels: () => Array.from(rows.children).map((li) => li.textContent),
  };
}

describe("a clean row is not entered", () => {
  test("where it stood", async () => {
    const a = { id: 1, label: "a" };
    const b = { id: 2, label: "b" };
    const page = await table([a, b]);
    (page.rows.children[0].firstChild as Text).data = "by hand";

    page.set([a, { id: 2, label: "b2" }]);
    await page.settle();

    expect(page.labels()).toEqual(["by hand", "b2"]);
  });

  test("when it moved", async () => {
    const a = { id: 1, label: "a" };
    const b = { id: 2, label: "b" };
    const page = await table([a, b]);
    (page.rows.children[0].firstChild as Text).data = "by hand";

    page.set([{ id: 3, label: "c" }, b, a]);
    await page.settle();

    expect(page.labels()).toEqual(["c", "b", "by hand"]);
  });
  /**
   * Hydration adopts the server's rows by a path of its own, and a row it adopted is found the same way on the
   * first pass after it.
   */
  test("on a page that was served and hydrated", async () => {
    const a = { id: 1, label: "a" };
    const b = { id: 2, label: "b" };

    class Table extends Component {
      @state items: Item[] = [a, b];

      row(entry: Item) {
        return <li key={entry.id}>{entry.label}</li>;
      }

      render() {
        return <ul id="rows">{list(this.items, this.row)}</ul>;
      }
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = await renderToString(<Table />);
    hydrateRoot(<Table />, container);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const owner = instanceOf<Table>(container.firstChild);
    const rows = container.querySelector("#rows")!;
    (rows.children[0].firstChild as Text).data = "by hand";

    owner.items = [owner.items[0], { id: 2, label: "b2" }];
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(Array.from(rows.children).map((li) => li.textContent)).toEqual(["by hand", "b2"]);
    container.remove();
  });
});

/**
 * The row's element is how a clean row is found again: it holds the vnode it was written from. A row taken
 * away lets go of it, and the element, which app code or the browser may hold a while longer, no longer
 * keeps the row's vnode — its handlers and its children — alive. Asked of the collector itself, with `gc()`
 * reached through V8's flag, since vitest starts its workers without it.
 */
describe("a row taken away", () => {
  test("does not keep the vnode it was written from", async () => {
    setFlagsFromString("--expose_gc");
    const gc = runInNewContext("gc") as () => void;
    let written: WeakRef<object> | undefined;

    class Rows extends Component {
      // Two rows, and the first one is asked about: the list holds on to the last row it built.
      @state items: Item[] = [
        { id: 1, label: "a" },
        { id: 2, label: "b" },
      ];

      row(entry: Item) {
        const vnode = <li key={entry.id}>{entry.label}</li>;
        written ??= new WeakRef(vnode as object);
        return vnode;
      }

      render() {
        return <ul id="rows">{list(this.items, this.row)}</ul>;
      }
    }

    const { container, settle } = await getDOM(<Rows />);
    const kept = container.querySelector("li")!;
    const rows = componentsIn(container).find((c) => c.constructor.name === "Rows") as unknown as Rows;
    rows.items = [];
    await settle();

    expect(kept.isConnected).toBe(false);
    for (let round = 0; round < 5; round++) {
      gc();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(written?.deref()).toBeUndefined();
  });
});
