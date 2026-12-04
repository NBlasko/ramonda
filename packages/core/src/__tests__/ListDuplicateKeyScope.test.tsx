import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { getDOM } from "../test/setup";
import { Component, list, state } from "../index";
import { State } from "../reactivity/State";
import { stampIdentity } from "../helpers/itemIdentity";

/**
 * Two items under one identity.
 *
 * Each row is found by its item's id, and an id travels on the item: a refetch, in this list or another,
 * carries it onto the new object that replaces the item. So two items of one array can answer the same id —
 * two objects a refetch carried one identity onto, or an item and an object carrying its identity from another
 * list. One id is one row in a pass: the second item gets an id of its own, and so a row of its own, which
 * listens to what its callback read and is let go when the item leaves.
 *
 * The collision is forced here by stamping one identity on both items.
 *
 * The signal is a raw `State` rather than the component's own `@state` on
 * purpose: a component subscribes its own state at construction, so writing to it
 * re-renders the owner whatever the list does, and the test would prove nothing.
 */
describe("a list with two items under one key", () => {
  beforeEach(() => vi.spyOn(console, "log").mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  test("gives each item a row that hears what it read, and lets it go when the item leaves", async () => {
    const first = new State(0);
    const second = new State(0);
    let ownerRenders = 0;

    type Row = { id: number };

    const rows: Row[] = [{ id: 1 }, { id: 2 }];
    for (const row of rows) stampIdentity(row, "f-same");

    class L extends Component {
      @state rows: Row[] = rows;

      render() {
        ownerRenders++;
        return (
          <ul>
            {list(this.rows, (r: Row) => (
              <li>
                {r.id}:{r.id === 1 ? first.get() : second.get()}
              </li>
            ))}
          </ul>
        );
      }
    }

    const app = await getDOM<L>(<L />);
    await app.settle();
    expect(app.container.textContent).toBe("1:02:0");

    ownerRenders = 0;
    first.set(1);
    await app.settle();
    second.set(2);
    await app.settle();

    expect({ ownerRenders, text: app.container.textContent }).toEqual({ ownerRenders: 2, text: "1:12:2" });

    // The first item leaves, and its row with it: nothing on the page reads `first` now.
    app.instance.rows = [rows[1]];
    await app.settle();
    ownerRenders = 0;
    first.set(2);
    await app.settle();
    expect({ ownerRenders, text: app.container.textContent }).toEqual({ ownerRenders: 0, text: "2:2" });
  });

  test("a signal the surviving item reads still re-renders the list", async () => {
    const watched = new State(0);
    let ownerRenders = 0;

    type Row = { id: number };

    class L extends Component {
      @state rows: Row[] = [{ id: 1 }, { id: 2 }];

      render() {
        ownerRenders++;
        return (
          <ul>
            {list(this.rows, (r: Row) => {
              if (r.id === 2) watched.get();
              return <li>{r.id}</li>;
            })}
          </ul>
        );
      }
    }

    const app = await getDOM<L>(<L />);
    await app.settle();

    // The control: with distinct keys nothing is shadowed, and the item's
    // subscription is live — so the release above must not be a blanket detach.
    ownerRenders = 0;
    watched.set(1);
    await app.settle();

    expect(ownerRenders).toBe(1);
  });
});
