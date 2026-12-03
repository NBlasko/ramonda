import { describe, test, expect, beforeEach } from "vitest";
import { getDOM, instanceOf } from "../test/setup";
import { Component, list, state } from "../index";
import { created, destroyed } from "../base/decorators";
import { State } from "../reactivity/State";
import { CHILD_RECORD } from "../helpers/constants";
import { ListEngine } from "../helpers/listEngine";

/**
 * Every way a list finds a row's last render, against every kind of list — one table.
 *
 * `ListEngine.build` answers "which row was this item last pass" through several doors: the whole-list
 * skip (the same array, nothing read moved), the same array with a row invalidated, an item found by
 * the object it is, an object new to the list carrying an identity from a refetch, a minted id for a
 * row that is new, and a callback that is not last pass's. Each door has to put a row's state on the
 * same item, build what changed and nothing else, keep each live row subscribed once, and let go of
 * what left — the item, its id and its scope.
 *
 * A row here is a component that counts itself in as it is created, so `rows` says which instance is
 * on which line: `1,2,3,4` is the four rows the list started with, in order, and a `5` is a row built
 * this pass. `listeners` counts the subscriptions on a signal every row reads, and `held` the items
 * and scopes the engine still holds: each has to equal the live rows, or a row that left is kept.
 *
 * Every operation runs on a fresh list, then the same array is handed back once more, so a pass that
 * leaves the engine's memory wrong shows on the pass after it.
 */

let serial = 0;
let creates = 0;
let destroys = 0;
/** How many times the row callback ran. */
let renders = 0;
const shared = new State(0);

beforeEach(() => {
  serial = 0;
  creates = 0;
  destroys = 0;
  renders = 0;
});

interface Item {
  id: number;
  title: string;
  tags?: string[];
}

const make = (id: number, title: string, tags?: string[]): Item => (tags ? { id, title, tags } : { id, title });

class RowView extends Component<{ item: Item | string }> {
  /** Which row this is: the order it was created in. */
  n = 0;

  @created
  c(): void {
    this.n = ++serial;
    creates++;
  }

  @destroyed
  d(): void {
    destroys++;
  }

  tag(tag: string) {
    return <i>{tag}</i>;
  }

  render() {
    const item = this.props.item;
    const title = typeof item === "string" ? item : item.title;
    const tags = typeof item === "string" ? undefined : item.tags;
    return (
      <li data-n={this.n}>
        {title}
        {tags ? <b>{list(tags, this.tag)}</b> : null}
      </li>
    );
  }
}

type Kind = "objects" | "keyed" | "strings" | "twice" | "empty" | "nested";

class App extends Component<{ kind: Kind; start: (Item | string)[] }> {
  @state rows: (Item | string)[] = this.props.start;
  @state other = 0;
  /** Swapped to hand the list a callback it did not have last pass. */
  @state second = false;

  row(item: Item | string) {
    renders++;
    shared.get();
    const kind = this.props.kind;
    if (kind === "empty" && typeof item !== "string" && item.title === "c") return null;
    if (kind === "keyed" && typeof item !== "string") return <RowView key={item.id} item={item} />;
    return <RowView item={item} />;
  }

  again(item: Item | string) {
    return this.row(item);
  }

  render() {
    return (
      <div data-other={this.other}>
        <ul>{list(this.rows, (this.second ? this.again : this.row) as never)}</ul>
      </div>
    );
  }
}

const listeners = () => {
  const s = shared as unknown as { _listeners?: Map<unknown, unknown>; _listener?: unknown };
  return s._listeners?.size ?? (s._listener !== undefined ? 1 : 0);
};

function startOf(kind: Kind): (Item | string)[] {
  if (kind === "strings") return ["a", "b", "c", "d"];
  if (kind === "nested") return [make(1, "a", ["x"]), make(2, "b", ["y"]), make(3, "c", ["z"]), make(4, "d", ["w"])];
  const items = [make(1, "a"), make(2, "b"), make(3, "c"), make(4, "d")];
  // The same object twice: `a` at 0 and at 2.
  if (kind === "twice") return [items[0], items[1], items[0], items[3]];
  return items;
}

/** A copy of an item that is a new object — what a refetch or an immutable edit hands over. */
function copy(item: Item | string, title?: string): Item | string {
  if (typeof item === "string") return title ?? `${item}`;
  return { ...item, title: title ?? item.title, ...(item.tags ? { tags: [...item.tags] } : {}) };
}

function fresh(id: number, kind: Kind): Item | string {
  if (kind === "strings") return `n${id}`;
  return make(id, `n${id}`, kind === "nested" ? ["q"] : undefined);
}

type Op = (app: App, kind: Kind) => void;

/** A second step, run after the first has rendered. */
const pending: (() => void)[] = [];
function then(_app: App, step: () => void): void {
  pending.push(step);
}

const OPS: Record<string, Op> = {
  "the same array, an unrelated render": (app) => {
    app.other++;
  },
  "the same array, a signal every row read": () => {
    shared.set(shared.get() + 1);
  },
  "the same array, the callback changed": (app) => {
    app.second = true;
  },
  "a new array, the same objects": (app) => {
    app.rows = [...app.rows];
  },
  "a new array, the callback changed": (app) => {
    app.rows = [...app.rows];
    app.second = true;
  },
  "one item replaced by its edited copy": (app) => {
    const rows = [...app.rows];
    rows[1] = copy(rows[1], "B");
    app.rows = rows;
  },
  "every second item edited": (app) => {
    app.rows = app.rows.map((item, i) =>
      i % 2 === 0 ? copy(item, `${typeof item === "string" ? item : item.title}!`) : item,
    );
  },
  reversed: (app) => {
    app.rows = [...app.rows].reverse();
  },
  "first and last swapped": (app) => {
    const rows = [...app.rows];
    const first = rows[0];
    rows[0] = rows[rows.length - 1];
    rows[rows.length - 1] = first;
    app.rows = rows;
  },
  "the first removed": (app) => {
    app.rows = app.rows.slice(1);
  },
  "a middle one removed": (app) => {
    app.rows = app.rows.filter((_, i) => i !== 1);
  },
  "one appended": (app, kind) => {
    app.rows = [...app.rows, fresh(5, kind)];
  },
  "one prepended": (app, kind) => {
    app.rows = [fresh(5, kind), ...app.rows];
  },
  "one inserted in the middle": (app, kind) => {
    const rows = [...app.rows];
    rows.splice(2, 0, fresh(5, kind));
    app.rows = rows;
  },
  "the first item put in once more, at the front": (app) => {
    app.rows = [app.rows[0], ...app.rows];
  },
  "the second put over the first, so it stands twice": (app) => {
    app.rows = [app.rows[1], ...app.rows.slice(1)];
  },
  "the last put in once more, at the front": (app) => {
    app.rows = [app.rows[app.rows.length - 1], ...app.rows];
  },
  "the first two swapped": (app) => {
    app.rows = [app.rows[1], app.rows[0], ...app.rows.slice(2)];
  },
  "one replaced by a different entity": (app, kind) => {
    const rows = [...app.rows];
    rows[1] = fresh(5, kind);
    app.rows = rows;
  },
  "a refetch of the same data": (app) => {
    app.rows = app.rows.map((item) => copy(item));
  },
  "a page of other entities": (app, kind) => {
    app.rows = [fresh(6, kind), fresh(7, kind)];
  },
  emptied: (app) => {
    app.rows = [];
  },
  "a copy of the first added at the end": (app) => {
    app.rows = [...app.rows, copy(app.rows[0])];
  },
  "reversed in place": (app) => {
    // In place — reported in development (RMD005) — so the list is handed the array it already holds.
    app.rows.reverse();
    app.other++;
  },
  "the first removed in place": (app) => {
    // In place, as above: the array the list held last pass no longer says what it held.
    app.rows.shift();
    app.other++;
  },
  "a refetch, then the first removed": (app) => {
    app.rows = app.rows.map((item) => copy(item));
    then(app, () => (app.rows = app.rows.slice(1)));
  },
  "a refetch, then reversed": (app) => {
    app.rows = app.rows.map((item) => copy(item));
    then(app, () => (app.rows = [...app.rows].reverse()));
  },
  "a refetch, then the first put in once more at the end": (app) => {
    app.rows = app.rows.map((item) => copy(item));
    then(app, () => (app.rows = [...app.rows, app.rows[0]]));
  },
  "a refetch, then the third put in front": (app) => {
    app.rows = app.rows.map((item) => copy(item));
    then(app, () => (app.rows = [app.rows[2], ...app.rows]));
  },
  "a nested list changed in one row": (app) => {
    const rows = [...app.rows];
    const item = rows[0];
    rows[0] = typeof item === "string" ? item : { ...item, tags: [...(item.tags ?? []), "t"] };
    app.rows = rows;
  },
};

interface Engine {
  ids: Map<unknown, unknown>;
  scopes: Map<unknown, unknown>;
}

function engineOf(ul: Element): Engine {
  const record = (ul as unknown as { [CHILD_RECORD]: { engine?: Engine }[] })[CHILD_RECORD];
  return record.find((entry) => entry.engine !== undefined)?.engine as Engine;
}

async function operate(kind: Kind, op: Op) {
  const app = await getDOM<App>(<App kind={kind} start={startOf(kind)} />);
  await app.settle();
  creates = 0;
  destroys = 0;
  renders = 0;

  op(app.instance, kind);
  await app.settle();
  for (const step of pending.splice(0)) {
    step();
    await app.settle();
  }
  // And once more with nothing changed: a pass that left the engine's memory wrong shows here.
  app.instance.other++;
  await app.settle();
  app.instance.rows = [...app.instance.rows];
  await app.settle();

  const ul = app.container.querySelector("ul") as Element;
  const lines = [...ul.querySelectorAll(":scope > li")];
  const engine = engineOf(ul);
  return [
    `text ${lines.map((li) => li.textContent).join(" ")}`,
    `rows ${lines.map((li) => instanceOf<RowView>(li).n).join(",")}`,
    `created ${creates} destroyed ${destroys} rendered ${renders}`,
    `listeners ${listeners()} ids ${engine.ids.size} scopes ${engine.scopes.size}`,
  ].join(" | ");
}

const KINDS: Kind[] = ["objects", "keyed", "strings", "twice", "empty", "nested"];

/** What each cell gives on main be184e33 — the contract. A cell that moves is the change asking to be justified. */
const EXPECTED: Record<Kind, Record<string, string>> = {
  objects: {
    "the same array, an unrelated render":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the same array, a signal every row read":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "the same array, the callback changed":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a new array, the same objects":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "a new array, the callback changed":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "one item replaced by its edited copy":
      "text a B c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 1 | listeners 4 ids 4 scopes 4",
    "every second item edited":
      "text a! b c! d | rows 1,2,3,4 | created 0 destroyed 0 rendered 2 | listeners 4 ids 4 scopes 4",
    reversed: "text d c b a | rows 4,3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "first and last swapped":
      "text d b c a | rows 4,2,3,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the first removed": "text b c d | rows 2,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a middle one removed": "text a c d | rows 1,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "one appended": "text a b c d n5 | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "one prepended": "text n5 a b c d | rows 5,1,2,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "one inserted in the middle":
      "text a b n5 c d | rows 1,2,5,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "the first item put in once more, at the front":
      "text a a b c d | rows 1,5,2,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "the second put over the first, so it stands twice":
      "text b b c d | rows 2,5,3,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 3 scopes 4",
    "the last put in once more, at the front":
      "text d a b c d | rows 4,1,2,3,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "the first two swapped":
      "text b a c d | rows 2,1,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "one replaced by a different entity":
      "text a n5 c d | rows 1,5,3,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 4 scopes 4",
    "a refetch of the same data":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a page of other entities": "text n6 n7 | rows 5,6 | created 2 destroyed 4 rendered 2 | listeners 2 ids 2 scopes 2",
    emptied: "text  | rows  | created 0 destroyed 4 rendered 0 | listeners 0 ids 0 scopes 0",
    "a copy of the first added at the end":
      "text a b c d a | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "reversed in place": "text d c b a | rows 4,3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the first removed in place":
      "text b c d | rows 2,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a refetch, then the first removed":
      "text b c d | rows 2,3,4 | created 0 destroyed 1 rendered 4 | listeners 3 ids 3 scopes 3",
    "a refetch, then reversed":
      "text d c b a | rows 4,3,2,1 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a refetch, then the first put in once more at the end":
      "text a b c d a | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 5 | listeners 5 ids 4 scopes 5",
    "a refetch, then the third put in front":
      "text c a b c d | rows 3,1,2,5,4 | created 1 destroyed 0 rendered 5 | listeners 5 ids 4 scopes 5",
    "a nested list changed in one row":
      "text at b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 1 | listeners 4 ids 4 scopes 4",
  },
  keyed: {
    "the same array, an unrelated render":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the same array, a signal every row read":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "the same array, the callback changed":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a new array, the same objects":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "a new array, the callback changed":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "one item replaced by its edited copy":
      "text a B c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 1 | listeners 4 ids 4 scopes 4",
    "every second item edited":
      "text a! b c! d | rows 1,2,3,4 | created 0 destroyed 0 rendered 2 | listeners 4 ids 4 scopes 4",
    reversed: "text d c b a | rows 4,3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "first and last swapped":
      "text d b c a | rows 4,2,3,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the first removed": "text b c d | rows 2,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a middle one removed": "text a c d | rows 1,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "one appended": "text a b c d n5 | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "one prepended": "text n5 a b c d | rows 5,1,2,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "one inserted in the middle":
      "text a b n5 c d | rows 1,2,5,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "the first item put in once more, at the front":
      "text a a b c d | rows 5,6,2,3,4 | created 2 destroyed 1 rendered 1 | listeners 5 ids 4 scopes 5",
    "the second put over the first, so it stands twice":
      "text b b c d | rows 5,6,3,4 | created 2 destroyed 2 rendered 1 | listeners 4 ids 3 scopes 4",
    "the last put in once more, at the front":
      "text d a b c d | rows 5,1,2,3,6 | created 2 destroyed 1 rendered 1 | listeners 5 ids 4 scopes 5",
    "the first two swapped":
      "text b a c d | rows 2,1,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "one replaced by a different entity":
      "text a n5 c d | rows 1,5,3,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 4 scopes 4",
    "a refetch of the same data":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a page of other entities": "text n6 n7 | rows 5,6 | created 2 destroyed 4 rendered 2 | listeners 2 ids 2 scopes 2",
    emptied: "text  | rows  | created 0 destroyed 4 rendered 0 | listeners 0 ids 0 scopes 0",
    "a copy of the first added at the end":
      "text a b c d a | rows 5,2,3,4,6 | created 2 destroyed 1 rendered 1 | listeners 5 ids 5 scopes 5",
    "reversed in place": "text d c b a | rows 4,3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the first removed in place":
      "text b c d | rows 2,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a refetch, then the first removed":
      "text b c d | rows 2,3,4 | created 0 destroyed 1 rendered 4 | listeners 3 ids 3 scopes 3",
    "a refetch, then reversed":
      "text d c b a | rows 4,3,2,1 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a refetch, then the first put in once more at the end":
      "text a b c d a | rows 5,2,3,4,6 | created 2 destroyed 1 rendered 5 | listeners 5 ids 4 scopes 5",
    "a refetch, then the third put in front":
      "text c a b c d | rows 5,1,2,6,4 | created 2 destroyed 1 rendered 5 | listeners 5 ids 4 scopes 5",
    "a nested list changed in one row":
      "text at b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 1 | listeners 4 ids 4 scopes 4",
  },
  strings: {
    "the same array, an unrelated render":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the same array, a signal every row read":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "the same array, the callback changed":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a new array, the same objects":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "a new array, the callback changed":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "one item replaced by its edited copy":
      "text a B c d | rows 1,5,3,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 4 scopes 4",
    "every second item edited":
      "text a! b c! d | rows 5,2,6,4 | created 2 destroyed 2 rendered 2 | listeners 4 ids 4 scopes 4",
    reversed: "text d c b a | rows 4,3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "first and last swapped":
      "text d b c a | rows 4,2,3,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the first removed": "text b c d | rows 2,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a middle one removed": "text a c d | rows 1,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "one appended": "text a b c d n5 | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "one prepended": "text n5 a b c d | rows 5,1,2,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "one inserted in the middle":
      "text a b n5 c d | rows 1,2,5,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "the first item put in once more, at the front":
      "text a a b c d | rows 1,5,2,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "the second put over the first, so it stands twice":
      "text b b c d | rows 2,5,3,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 3 scopes 4",
    "the last put in once more, at the front":
      "text d a b c d | rows 4,1,2,3,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "the first two swapped":
      "text b a c d | rows 2,1,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "one replaced by a different entity":
      "text a n5 c d | rows 1,5,3,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 4 scopes 4",
    "a refetch of the same data":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "a page of other entities": "text n6 n7 | rows 5,6 | created 2 destroyed 4 rendered 2 | listeners 2 ids 2 scopes 2",
    emptied: "text  | rows  | created 0 destroyed 4 rendered 0 | listeners 0 ids 0 scopes 0",
    "a copy of the first added at the end":
      "text a b c d a | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "reversed in place": "text d c b a | rows 4,3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the first removed in place":
      "text b c d | rows 2,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a refetch, then the first removed":
      "text b c d | rows 2,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a refetch, then reversed":
      "text d c b a | rows 4,3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "a refetch, then the first put in once more at the end":
      "text a b c d a | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "a refetch, then the third put in front":
      "text c a b c d | rows 3,1,2,5,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "a nested list changed in one row":
      "text a b c d | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
  },
  twice: {
    "the same array, an unrelated render":
      "text a b a d | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 3 scopes 4",
    "the same array, a signal every row read":
      "text a b a d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 3 scopes 4",
    "the same array, the callback changed":
      "text a b a d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 3 scopes 4",
    "a new array, the same objects":
      "text a b a d | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 3 scopes 4",
    "a new array, the callback changed":
      "text a b a d | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 3 scopes 4",
    "one item replaced by its edited copy":
      "text a B a d | rows 1,2,3,4 | created 0 destroyed 0 rendered 1 | listeners 4 ids 3 scopes 4",
    "every second item edited":
      "text a! b a! d | rows 5,2,6,4 | created 2 destroyed 2 rendered 2 | listeners 4 ids 4 scopes 4",
    reversed: "text d a b a | rows 4,1,2,3 | created 0 destroyed 0 rendered 0 | listeners 4 ids 3 scopes 4",
    "first and last swapped":
      "text d b a a | rows 4,2,1,3 | created 0 destroyed 0 rendered 0 | listeners 4 ids 3 scopes 4",
    "the first removed": "text b a d | rows 2,1,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a middle one removed": "text a a d | rows 1,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 2 scopes 3",
    "one appended": "text a b a d n5 | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "one prepended": "text n5 a b a d | rows 5,1,2,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "one inserted in the middle":
      "text a b n5 a d | rows 1,2,5,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "the first item put in once more, at the front":
      "text a a b a d | rows 1,3,2,5,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 3 scopes 5",
    "the second put over the first, so it stands twice":
      "text b b a d | rows 2,5,1,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 3 scopes 4",
    "the last put in once more, at the front":
      "text d a b a d | rows 4,1,2,3,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 3 scopes 5",
    "the first two swapped":
      "text b a a d | rows 2,1,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 3 scopes 4",
    "one replaced by a different entity":
      "text a n5 a d | rows 1,5,3,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 3 scopes 4",
    // WRONG on main too, pinned as it is: a row subscribed to nothing — both copies of `a` carry its
    // identity, and the second shadows the first's scope. In the TODO.
    "a refetch of the same data":
      "text a b a d | rows 5,2,6,4 | created 2 destroyed 2 rendered 6 | listeners 3 ids 4 scopes 3",
    "a page of other entities": "text n6 n7 | rows 5,6 | created 2 destroyed 4 rendered 2 | listeners 2 ids 2 scopes 2",
    emptied: "text  | rows  | created 0 destroyed 4 rendered 0 | listeners 0 ids 0 scopes 0",
    "a copy of the first added at the end":
      "text a b a d a | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "reversed in place": "text d a b a | rows 4,1,2,3 | created 0 destroyed 0 rendered 0 | listeners 4 ids 3 scopes 4",
    "the first removed in place":
      "text b a d | rows 2,1,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a refetch, then the first removed":
      "text b a d | rows 2,5,4 | created 1 destroyed 2 rendered 4 | listeners 3 ids 3 scopes 3",
    // WRONG on main too, pinned as it is: a row subscribed to nothing — both copies of `a` carry its
    // identity, and the second shadows the first's scope. In the TODO.
    "a refetch, then reversed":
      "text d a b a | rows 4,6,2,7 | created 3 destroyed 3 rendered 7 | listeners 3 ids 4 scopes 3",
    // WRONG on main too, pinned as it is: a row subscribed to nothing — both copies of `a` carry its
    // identity, and the second shadows the first's scope. In the TODO.
    "a refetch, then the first put in once more at the end":
      "text a b a d a | rows 6,2,8,4,7 | created 4 destroyed 3 rendered 9 | listeners 4 ids 4 scopes 4",
    // WRONG on main too, pinned as it is: a row subscribed to nothing — both copies of `a` carry its
    // identity, and the second shadows the first's scope. In the TODO.
    "a refetch, then the third put in front":
      "text a a b a d | rows 6,8,2,7,4 | created 4 destroyed 3 rendered 8 | listeners 4 ids 4 scopes 4",
    "a nested list changed in one row":
      "text at b a d | rows 5,2,1,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 4 scopes 4",
  },
  empty: {
    "the same array, an unrelated render":
      "text a b d | rows 1,2,3 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the same array, a signal every row read":
      "text a b d | rows 1,2,3 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "the same array, the callback changed":
      "text a b d | rows 1,2,3 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a new array, the same objects":
      "text a b d | rows 1,2,3 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "a new array, the callback changed":
      "text a b d | rows 1,2,3 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "one item replaced by its edited copy":
      "text a B d | rows 1,2,3 | created 0 destroyed 0 rendered 1 | listeners 4 ids 4 scopes 4",
    "every second item edited":
      "text a! b c! d | rows 1,2,4,3 | created 1 destroyed 0 rendered 2 | listeners 4 ids 4 scopes 4",
    reversed: "text d b a | rows 3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "first and last swapped": "text d b a | rows 3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the first removed": "text b d | rows 2,3 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a middle one removed": "text a d | rows 1,3 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "one appended": "text a b d n5 | rows 1,2,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "one prepended": "text n5 a b d | rows 4,1,2,3 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "one inserted in the middle":
      "text a b n5 d | rows 1,2,4,3 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "the first item put in once more, at the front":
      "text a a b d | rows 1,4,2,3 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "the second put over the first, so it stands twice":
      "text b b d | rows 2,4,3 | created 1 destroyed 1 rendered 1 | listeners 4 ids 3 scopes 4",
    "the last put in once more, at the front":
      "text d a b d | rows 3,1,2,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "the first two swapped": "text b a d | rows 2,1,3 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "one replaced by a different entity":
      "text a n5 d | rows 1,4,3 | created 1 destroyed 1 rendered 1 | listeners 4 ids 4 scopes 4",
    "a refetch of the same data":
      "text a b d | rows 1,2,3 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a page of other entities": "text n6 n7 | rows 4,5 | created 2 destroyed 3 rendered 2 | listeners 2 ids 2 scopes 2",
    emptied: "text  | rows  | created 0 destroyed 3 rendered 0 | listeners 0 ids 0 scopes 0",
    "a copy of the first added at the end":
      "text a b d a | rows 1,2,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "reversed in place": "text d b a | rows 3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the first removed in place": "text b d | rows 2,3 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a refetch, then the first removed":
      "text b d | rows 2,3 | created 0 destroyed 1 rendered 4 | listeners 3 ids 3 scopes 3",
    "a refetch, then reversed":
      "text d b a | rows 3,2,1 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a refetch, then the first put in once more at the end":
      "text a b d a | rows 1,2,3,4 | created 1 destroyed 0 rendered 5 | listeners 5 ids 4 scopes 5",
    "a refetch, then the third put in front":
      "text a b d | rows 1,2,3 | created 0 destroyed 0 rendered 5 | listeners 5 ids 4 scopes 5",
    "a nested list changed in one row":
      "text at b d | rows 1,2,3 | created 0 destroyed 0 rendered 1 | listeners 4 ids 4 scopes 4",
  },
  nested: {
    "the same array, an unrelated render":
      "text ax by cz dw | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the same array, a signal every row read":
      "text ax by cz dw | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "the same array, the callback changed":
      "text ax by cz dw | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a new array, the same objects":
      "text ax by cz dw | rows 1,2,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "a new array, the callback changed":
      "text ax by cz dw | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "one item replaced by its edited copy":
      "text ax By cz dw | rows 1,2,3,4 | created 0 destroyed 0 rendered 1 | listeners 4 ids 4 scopes 4",
    "every second item edited":
      "text a!x by c!z dw | rows 1,2,3,4 | created 0 destroyed 0 rendered 2 | listeners 4 ids 4 scopes 4",
    reversed: "text dw cz by ax | rows 4,3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "first and last swapped":
      "text dw by cz ax | rows 4,2,3,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the first removed": "text by cz dw | rows 2,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a middle one removed":
      "text ax cz dw | rows 1,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "one appended":
      "text ax by cz dw n5q | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "one prepended":
      "text n5q ax by cz dw | rows 5,1,2,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "one inserted in the middle":
      "text ax by n5q cz dw | rows 1,2,5,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "the first item put in once more, at the front":
      "text ax ax by cz dw | rows 1,5,2,3,4 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "the second put over the first, so it stands twice":
      "text by by cz dw | rows 2,5,3,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 3 scopes 4",
    "the last put in once more, at the front":
      "text dw ax by cz dw | rows 4,1,2,3,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 4 scopes 5",
    "the first two swapped":
      "text by ax cz dw | rows 2,1,3,4 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "one replaced by a different entity":
      "text ax n5q cz dw | rows 1,5,3,4 | created 1 destroyed 1 rendered 1 | listeners 4 ids 4 scopes 4",
    "a refetch of the same data":
      "text ax by cz dw | rows 1,2,3,4 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a page of other entities":
      "text n6q n7q | rows 5,6 | created 2 destroyed 4 rendered 2 | listeners 2 ids 2 scopes 2",
    emptied: "text  | rows  | created 0 destroyed 4 rendered 0 | listeners 0 ids 0 scopes 0",
    "a copy of the first added at the end":
      "text ax by cz dw ax | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 1 | listeners 5 ids 5 scopes 5",
    "reversed in place":
      "text dw cz by ax | rows 4,3,2,1 | created 0 destroyed 0 rendered 0 | listeners 4 ids 4 scopes 4",
    "the first removed in place":
      "text by cz dw | rows 2,3,4 | created 0 destroyed 1 rendered 0 | listeners 3 ids 3 scopes 3",
    "a refetch, then the first removed":
      "text by cz dw | rows 2,3,4 | created 0 destroyed 1 rendered 4 | listeners 3 ids 3 scopes 3",
    "a refetch, then reversed":
      "text dw cz by ax | rows 4,3,2,1 | created 0 destroyed 0 rendered 4 | listeners 4 ids 4 scopes 4",
    "a refetch, then the first put in once more at the end":
      "text ax by cz dw ax | rows 1,2,3,4,5 | created 1 destroyed 0 rendered 5 | listeners 5 ids 4 scopes 5",
    "a refetch, then the third put in front":
      "text cz ax by cz dw | rows 3,1,2,5,4 | created 1 destroyed 0 rendered 5 | listeners 5 ids 4 scopes 5",
    "a nested list changed in one row":
      "text axt by cz dw | rows 1,2,3,4 | created 0 destroyed 0 rendered 1 | listeners 4 ids 4 scopes 4",
  },
};

describe("what a list finds, every way", () => {
  for (const kind of KINDS) {
    describe(kind, () => {
      for (const [name, op] of Object.entries(OPS)) {
        test(name, async () => {
          const got = await operate(kind, op);
          expect(got).toBe(EXPECTED[kind][name]);
        });
      }
    });
  }
});

/**
 * A pass that throws part-way — a row's callback throws — must leave nothing the next pass trusts. The
 * engine is driven directly here, so it outlives the throw as it does when an error boundary or a
 * `@catchError` above the list keeps the component on the page.
 */
describe("a pass that throws part-way", () => {
  test("leaves an item held twice to the maps, and on the list", () => {
    const x = make(1, "x");
    const y = make(2, "y");
    let boom = false;
    const engine = new ListEngine<Item>();
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item) => {
      if (boom && item === y) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const ids = () => (engine as unknown as Engine).ids;
    engine.build({ each: [x, x], builder }, host, undefined);
    boom = true;
    expect(() => engine.build({ each: [x, x, y], builder }, host, undefined)).toThrow("boom");
    boom = false;
    const node = engine.build({ each: [x, y], builder }, host, undefined) as unknown as { vnodes: unknown[] };
    expect({ rows: node.vnodes.length, holdsX: ids().has(x), holdsY: ids().has(y) }).toEqual({
      rows: 2,
      holdsX: true,
      holdsY: true,
    });
  });

  test("lets go of an item whose row it handed to a refetched copy, once the copy leaves", () => {
    const a = make(1, "a");
    const b = make(2, "b");
    const b2 = { ...b };
    const d = make(3, "d");
    let boom = false;
    const engine = new ListEngine<Item>();
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item) => {
      if (boom && item === d) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    engine.build({ each: [a, b], builder }, host, undefined);
    boom = true;
    expect(() => engine.build({ each: [a, b2, d], builder }, host, undefined)).toThrow("boom");
    boom = false;
    engine.build({ each: [a, b2], builder }, host, undefined);
    engine.build({ each: [a], builder }, host, undefined);
    expect([...(engine as unknown as Engine).ids.keys()]).toEqual([a]);
  });

  /**
   * Edits of every kind — copies, duplicates, moves, removals, a reverse — with the callback throwing on
   * one row in four passes. After each pass that finished, `ids` holds what the list shows: every item in
   * it, and nothing else.
   */
  test("leaves the map of items holding what the list shows, whatever it threw on", () => {
    let wrong = 0;
    let finished = 0;
    for (let seed = 1; seed <= 300; seed++) {
      let state = seed;
      const random = () => {
        state = (state * 1103515245 + 12345) & 0x7fffffff;
        return state / 0x7fffffff;
      };
      const keyed = random() < 0.4;
      let id = 0;
      const fresh = () => make(id++, "t");
      let boom: Item | undefined;
      const builder = (item: Item) => {
        if (item === boom) throw new Error("boom");
        return keyed ? <li key={item.id}>{item.title}</li> : <li>{item.title}</li>;
      };
      const engine = new ListEngine<Item>();
      const maps = engine as unknown as Engine;
      const host = { reBuild() {}, name: "Table" };
      let each = Array.from({ length: 1 + Math.floor(random() * 5) }, fresh);
      for (let step = 0; step < 12; step++) {
        if (step > 0) {
          const next = [...each];
          for (let edits = 1 + Math.floor(random() * 3); edits > 0; edits--) {
            const edit = Math.floor(random() * 7);
            const i = Math.floor(random() * Math.max(next.length, 1));
            if (edit === 0 && next.length > 0) next[i] = { ...next[i] };
            else if (edit === 1 && next.length > 0) next.splice(i, 1);
            else if (edit === 2) next.splice(i, 0, fresh());
            else if (edit === 3 && next.length > 0) next.splice(Math.floor(random() * (next.length + 1)), 0, next[i]);
            else if (edit === 4 && next.length > 1) {
              const j = Math.floor(random() * next.length);
              [next[i], next[j]] = [next[j], next[i]];
            } else if (edit === 5) next.reverse();
            else if (edit === 6 && next.length > 0) next[i] = next[Math.floor(random() * next.length)];
          }
          each = next;
        }
        boom = random() < 0.25 && each.length > 0 ? each[Math.floor(random() * each.length)] : undefined;
        try {
          engine.build({ each, builder }, host, undefined);
        } catch {
          continue;
        } finally {
          boom = undefined;
        }
        finished++;
        const items = new Set(maps.ids.keys());
        if (items.size !== new Set(each).size || each.some((item) => !items.has(item))) wrong++;
      }
    }
    expect({ wrong, finished: finished > 2500 }).toEqual({ wrong: 0, finished: true });
  });
});

/**
 * A row callback that flushes the queue can run a pass of the same list inside the one that called it. The
 * inner pass marks the rows it takes with its own number; the outer one still keeps its rows subscribed,
 * and still gives an item it holds twice two rows.
 */
describe("a pass of the list inside another", () => {
  // One listener is held in a field of its own; more, in a map.
  const listening = (signal: State<number>) => {
    const held = signal as unknown as { _listener?: unknown; _listeners?: Map<unknown, unknown> };
    return held._listeners?.size ?? (held._listener === undefined ? 0 : 1);
  };

  test("leaves the rows the outer pass kept listening", () => {
    const shared = new State(0);
    const [a, b, c, d] = [make(1, "a"), make(2, "b"), make(3, "c"), make(4, "d")];
    const engine = new ListEngine<Item>();
    const host = { reBuild() {}, name: "Table" };
    let inside = false;
    const builder = (item: Item) => {
      shared.get();
      if (inside && item === d) {
        inside = false;
        engine.build({ each: [a, b, c, d], builder }, host, undefined);
      }
      return <li key={item.id}>{item.title}</li>;
    };
    engine.build({ each: [a, b, c], builder }, host, undefined);
    inside = true;
    engine.build({ each: [a, b, c, d], builder }, host, undefined);
    expect(listening(shared)).toBe(4);
  });

  test("that finished does not hide that the outer one threw", () => {
    const [a, b, c, d, x] = [make(1, "a"), make(2, "b"), make(3, "c"), make(4, "d"), make(9, "x")];
    const engine = new ListEngine<Item>();
    const host = { reBuild() {}, name: "Table" };
    let inside = false;
    const builder = (item: Item) => {
      if (inside && item === x) {
        inside = false;
        engine.build({ each: [a, b, c], builder }, host, undefined);
      }
      if (item === d) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    engine.build({ each: [a, b, c], builder }, host, undefined);
    inside = true;
    expect(() => engine.build({ each: [a, x, c, d], builder }, host, undefined)).toThrow("boom");
    expect((engine as unknown as { unfinished: boolean }).unfinished).toBe(true);
  });

  test("over another array leaves a row it let go to be built again", () => {
    const [a, x, y] = [make(1, "a"), make(2, "x"), make(3, "y")];
    const signals = new Map([a, x, y].map((item) => [item, new State(0)]));
    const engine = new ListEngine<Item>();
    const host = { reBuild() {}, name: "Table" };
    let inside = false;
    const builder = (item: Item) => {
      (signals.get(item) as State<number>).get();
      if (inside && item === a) {
        inside = false;
        engine.build({ each: [a, y], builder }, host, undefined);
      }
      return <li key={item.id}>{item.title}</li>;
    };
    const each = [a, x, y];
    engine.build({ each, builder }, host, undefined);
    // `a`'s row is rebuilt in a pass over the same array, and builds the list without `x` inside it.
    inside = true;
    (signals.get(a) as State<number>).set(1);
    engine.build({ each, builder }, host, undefined);
    // `x` back where it was.
    engine.build({ each: [a, x, y], builder }, host, undefined);
    expect(listening(signals.get(x) as State<number>)).toBe(1);
  });

  test("gives an item held twice two rows", () => {
    const [a, b, c, x] = [make(1, "a"), make(2, "b"), make(3, "c"), make(9, "x")];
    const engine = new ListEngine<Item>();
    const host = { reBuild() {}, name: "Table" };
    let inside = false;
    const builder = (item: Item) => {
      if (inside && item === x) {
        inside = false;
        engine.build({ each: [a, b, c], builder }, host, undefined);
      }
      return <li>{item.title}</li>;
    };
    engine.build({ each: [a, b, c], builder }, host, undefined);
    inside = true;
    engine.build({ each: [c, x, c], builder }, host, undefined);
    const rows = (engine as unknown as { byIndex: unknown[] }).byIndex;
    expect({ rows: rows.length, apart: rows[0] !== rows[2] }).toEqual({ rows: 3, apart: true });
  });
});

/**
 * What the position rule is for: in a new array where one row changed, a row that did not move goes into
 * this pass's maps as it is, and last pass's maps are not read to find it. Counted as map reads, writes and
 * deletes made while the engine builds, per row, as the difference between a list of 1,000 rows and one of
 * 10: four for a row that stayed where it was, against seven for a row looked up — every row of a reversed
 * list.
 *
 * Keyed rows, as js-framework-benchmark's. A list whose rows carry no key also aligns the old array with
 * the new one when an object is new to it (`carryIdentity`, for a refetch), and that walks both arrays.
 */
describe("the rows that did not move", () => {
  test("cost the maps less than a row looked up", () => {
    const mapWork = (count: number, edit: (items: Item[]) => Item[]) => {
      const items = Array.from({ length: count }, (_, i) => make(i, `r${i}`));
      const engine = new ListEngine<Item>();
      const host = { reBuild() {}, name: "Table" };
      const builder = (item: Item) => <li key={item.id}>{item.title}</li>;
      engine.build({ each: items, builder }, host, undefined);
      const edited = edit(items);
      const { get, set, has, delete: remove } = Map.prototype;
      let calls = 0;
      Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
        calls++;
        return get.call(this, key);
      };
      Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
        calls++;
        return set.call(this, key, value);
      };
      Map.prototype.has = function (this: Map<unknown, unknown>, key: unknown) {
        calls++;
        return has.call(this, key);
      };
      Map.prototype.delete = function (this: Map<unknown, unknown>, key: unknown) {
        calls++;
        return remove.call(this, key);
      };
      try {
        engine.build({ each: edited, builder }, host, undefined);
      } finally {
        Map.prototype.get = get;
        Map.prototype.set = set;
        Map.prototype.has = has;
        Map.prototype.delete = remove;
      }
      return calls;
    };
    const oneEdited = (items: Item[]) => {
      const edited = [...items];
      edited[3] = { ...items[3], title: "edited" };
      return edited;
    };
    const reversed = (items: Item[]) => [...items].reverse();
    const perRow = (edit: (items: Item[]) => Item[]) => (mapWork(1000, edit) - mapWork(10, edit)) / 990;
    expect({ stayed: perRow(oneEdited), looked: perRow(reversed) }).toEqual({ stayed: 4, looked: 7 });
  });
});
