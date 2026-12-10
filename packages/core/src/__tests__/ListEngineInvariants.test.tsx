import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { ListEngine, enclosingRow } from "../helpers/listEngine";
import { State } from "../reactivity/State";
import { identityOf, stampIdentity } from "../helpers/itemIdentity";
import { Component, bootstrap, catchError, compute, list, state, unmount } from "../index";
import { flushSync } from "../testing";

/**
 * What a list holds after every pass, whatever came before it: edits, copies, an item held twice, a pass whose
 * callback threw, a pass that threw after a callback finished, the same array handed back, no array at all, a
 * row whose signal moved, and a row callback that builds the same list again — which throws (RMD066), and so
 * is a pass that threw too.
 *
 * - Every position of the array it was handed has a row, which holds the item there.
 * - `ids` holds the items of that array, and nothing else.
 * - It draws every row but an empty one, in order; only a row whose item threw is empty — and, after a pass that
 *   threw, a new row it built, which the page never showed and which runs on the next pass.
 * - Every row listens to what its callback read; nothing else listens — no row of an earlier pass. Only a row
 *   whose item threw listens to more: what it read for the item it showed before.
 * - No two rows share a key.
 *
 * A list whose first pass threw, or that was disposed from a row callback, leaves nothing listening once its
 * pass ends.
 *
 * Seeded, so a failure names the seed and the step that broke it.
 */
interface Item {
  readonly id: number;
  readonly title: string;
}

interface Row {
  item: Item;
  key?: string;
  empty: boolean;
  dirty: boolean;
}

interface Engine {
  ids: Map<Item, unknown>;
  byIndex: (Row | undefined)[] | undefined;
}

interface Node {
  vnodes: unknown[];
  rows: { item: unknown; key?: string }[];
}

const listening = (signal: State<number>) => {
  const held = signal as unknown as { _listener?: unknown; _listeners?: Map<unknown, unknown> };
  return held._listeners?.size ?? (held._listener === undefined ? 0 : 1);
};

/** Who listens to a signal: a row's listener is the row itself. */
const listenersOf = (signal: State<number>): unknown[] => {
  const held = signal as unknown as { _listener?: unknown; _listeners?: Map<unknown, unknown> };
  if (held._listeners !== undefined) return [...held._listeners.values()];
  return held._listener === undefined ? [] : [held._listener];
};

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/** One run: what broke first, or `undefined`. */
async function run(seed: number): Promise<string | undefined> {
  const next = random(seed);
  const keyed = next() < 0.4;
  let id = 0;
  const fresh = (): Item => ({ id: id++, title: "t" });
  const shared = new State(0);
  const own = new Map<Item, State<number>>();
  const signalOf = (item: Item) => {
    let signal = own.get(item);
    if (signal === undefined) own.set(item, (signal = new State(0)));
    return signal;
  };
  let boom: Item | undefined;
  /** Every item whose callback threw, or after whose callback the pass threw, in this run. */
  const threw = new Set<Item>();
  /** Its callback finishes, and the key written onto its element after it throws. */
  let late: Item | undefined;
  /** Its callback unmounts the list. */
  let doom: Item | undefined;
  let disposed = false;
  let nest: { at: Item; each: Item[] } | undefined;
  const engine = new ListEngine<Item>();
  const host = { reBuild() {}, name: "Table" };
  const builder = (item: Item) => {
    shared.get();
    signalOf(item).get();
    if (nest !== undefined && nest.at === item) {
      const inner = nest.each;
      nest = undefined;
      lastInner = inner;
      try {
        engine.build({ each: inner, builder }, host, undefined);
      } catch (error) {
        threw.add(item);
        throw error;
      }
    }
    if (item === boom) {
      threw.add(item);
      throw new Error("boom");
    }
    if (item === doom) {
      doom = undefined;
      disposed = true;
      engine.dispose();
    }
    const vnode = keyed ? <li key={item.id}>{item.title}</li> : <li>{item.title}</li>;
    if (item === late) {
      threw.add(item);
      Object.freeze((vnode as unknown as { attributes: object }).attributes);
    }
    return vnode;
  };
  let lastInner: Item[] | undefined;
  /** The node of the last pass that finished, and its array. */
  let last: Node | undefined;
  let lastEach: Item[] | undefined;
  let each: Item[] | undefined = Array.from({ length: 1 + Math.floor(next() * 5) }, fresh);
  const pick = (from: Item[]) => from[Math.floor(next() * from.length)];

  for (let step = 0; step < 30; step++) {
    const where = `seed ${seed} step ${step}${keyed ? " keyed" : ""}`;
    if (step > 0) {
      const choice = next();
      const current: Item[] = each ?? [];
      if (choice < 0.45) {
        const edited: Item[] = [...current];
        for (let edits = 1 + Math.floor(next() * 3); edits > 0; edits--) {
          const kind = Math.floor(next() * 7);
          const i = Math.floor(next() * Math.max(edited.length, 1));
          if (kind === 0 && edited.length > 0) edited[i] = { ...edited[i] };
          else if (kind === 1 && edited.length > 0) edited.splice(i, 1);
          else if (kind === 2) edited.splice(i, 0, fresh());
          else if (kind === 3 && edited.length > 0)
            edited.splice(Math.floor(next() * (edited.length + 1)), 0, edited[i]);
          else if (kind === 4 && edited.length > 1) {
            const j = Math.floor(next() * edited.length);
            [edited[i], edited[j]] = [edited[j], edited[i]];
          } else if (kind === 5) edited.reverse();
          else if (kind === 6 && edited.length > 0) edited[i] = pick(edited);
        }
        each = edited;
      } else if (choice < 0.6) {
        // The same array, a row's signal moved: that row's callback runs again.
        if (current.length > 0) signalOf(pick(current)).set(step);
      } else if (choice < 0.68) {
        each = undefined;
      } else if (choice < 0.76) {
        // The array a build refused inside another was handed, handed again.
        if (lastInner !== undefined) each = lastInner;
      } else if (choice < 0.84) {
        shared.set(step);
      }
      // The same array again stays the same array: a retry after a throw, a render for another reason.
    }
    const shown = each ?? [];
    if (shown.length > 0 && next() < 0.2) boom = pick(shown);
    if (!keyed && shown.length > 0 && next() < 0.1) {
      late = pick(shown);
      signalOf(late).set(step + 2000);
    }
    const dooming = shown.length > 0 && next() < 0.03;
    if (dooming) {
      doom = pick(shown);
      signalOf(doom).set(step + 3000);
    }
    if (shown.length > 0 && next() < 0.25) {
      const base = [...shown];
      const kind = next();
      // Another array, the outer pass's own array, or copies of some of its items.
      const inner =
        kind < 0.2
          ? base.filter(() => next() < 0.5)
          : kind < 0.35
            ? base.reverse()
            : kind < 0.5
              ? [...base, fresh()]
              : kind < 0.65
                ? shown
                : kind < 0.8
                  ? base.map((item) => (next() < 0.5 ? { ...item } : item))
                  : [];
      nest = { at: pick(shown), each: inner };
      // Its callback has to run in this pass for the build inside it to be tried.
      signalOf(nest.at).set(step + 1000);
    }

    let node: Node | undefined;
    let thrown: unknown;
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    } catch (error) {
      // Checked below.
      thrown = error;
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    // The first error is thrown, and each one unlike it and unlike any other is reported.
    const raised = (thrown === undefined ? reported : [thrown, ...reported]).map((error) =>
      error instanceof Error ? `${error.constructor.name}: ${error.message}` : error,
    );
    if (new Set(raised).size !== raised.length) return `${where}: raised two errors alike`;
    if (thrown === undefined && reported.length > 0) return `${where}: finished, and reported an error`;
    boom = undefined;
    late = undefined;
    doom = undefined;
    nest = undefined;

    if (disposed) {
      const heard = [shared, ...own.values()].filter((signal) => listening(signal) > 0).length;
      return heard === 0 ? undefined : `${where}: disposed, and ${heard} signals still listened to`;
    }
    const signals = [shared, ...own.values()];
    if (node === undefined && last === undefined) {
      // Its first pass threw: its caller drops it.
      const heard = signals.filter((signal) => listening(signal) > 0).length;
      if (heard > 0) return `${where}: its first pass threw, and ${heard} signals are still listened to`;
      continue;
    }
    if (node !== undefined) {
      if (node === last && each !== lastEach) return `${where}: shows the rows it had for another array`;
      last = node;
      lastEach = each;
    }
    const state = node === undefined ? `${where}, threw` : where;

    const maps = engine as unknown as Engine;
    const rows = maps.byIndex ?? [];
    if (rows.length !== shown.length || rows.some((row, i) => row === undefined || row.item !== shown[i])) {
      return `${state}: holds ${rows.length} rows for ${shown.length} items, or a row of another item`;
    }
    const held = new Set(maps.ids.keys());
    if (held.size !== new Set(shown).size || shown.some((item) => !held.has(item))) {
      return `${state}: ids holds ${held.size} items for ${new Set(shown).size}`;
    }
    const current = new Set(rows as Row[]);
    const keys = [...current].map((row) => row.key);
    if (new Set(keys).size !== keys.length) return `${state}: two rows share a key`;
    for (const row of current) {
      if (row.empty && !threw.has(row.item) && !(node === undefined && row.dirty)) {
        return `${state}: item ${row.item.id}'s row is empty, and never threw`;
      }
    }
    if (node !== undefined) {
      const drawn = (rows as Row[]).filter((row) => !row.empty);
      if (node.rows.length !== drawn.length || node.rows.some((row, i) => row !== drawn[i])) {
        return `${state}: draws ${node.rows.length} rows for ${drawn.length}`;
      }
    }
    for (const signal of signals) {
      if (listenersOf(signal).some((listener) => !current.has(listener as Row))) {
        return `${state}: a row it does not hold listens`;
      }
    }
    for (const row of current) {
      if (!listenersOf(shared).includes(row)) return `${state}: item ${row.item.id}'s row stopped listening`;
      if (!listenersOf(signalOf(row.item)).includes(row)) {
        return `${state}: item ${row.item.id}'s row stopped listening to its value`;
      }
      if (threw.has(row.item)) continue;
      for (const [item, signal] of own) {
        if (item !== row.item && listenersOf(signal).includes(row)) {
          return `${state}: item ${row.item.id}'s row listens to item ${item.id}'s value`;
        }
      }
    }
  }
  return undefined;
}

describe("a list after every pass", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  test("shows its array, holds its items, and only its rows listen", async () => {
    const broken: string[] = [];
    for (let seed = 1; seed <= 2000 && broken.length < 5; seed++) {
      const found = await run(seed);
      if (found !== undefined) broken.push(found);
    }
    expect(broken).toEqual([]);
  });
});

describe("a list after a pass that threw", () => {
  const host = { reBuild() {}, name: "Table" };
  const make = (id: number): Item => ({ id, title: `t${id}` });
  const items = (node: unknown) => (node as Node).rows.map((row) => row.item);

  test("handed the array it threw on again, draws every row but the one that threw until what it read moves", () => {
    const fixed = new State(0);
    const [a, b, c] = [make(1), make(2), make(3)];
    const engine = new ListEngine<Item>();
    let boom: Item | undefined = c;
    const builder = (item: Item) => {
      if (item === c) fixed.get();
      if (item === boom) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    engine.build({ each: [a], builder }, host, undefined);
    const each = [a, b, c];
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    // As an owner rendering the list from its `@catchError` renders it: `c` is new, and shows nothing.
    const again = items(engine.build({ each, builder }, host, undefined));
    boom = undefined;
    fixed.set(1);
    expect({ again, moved: items(engine.build({ each, builder }, host, undefined)) }).toEqual({
      again: [a, b],
      moved: each,
    });
  });

  test("draws the other rows with the callback it threw on, and the row that threw once what it read moves", () => {
    const [a, b, c] = [make(1), make(2), make(3)];
    const engine = new ListEngine<Item>();
    const each = [a, b, c];
    const first = engine.build({ each, builder: (item: Item) => <li>a:{item.title}</li> }, host, undefined);
    const fixed = new State(0);
    let boom: Item | undefined = b;
    const built: Item[] = [];
    const next = (item: Item) => {
      built.push(item);
      if (item === b) fixed.get();
      if (item === boom) throw new Error("boom");
      return <li>b:{item.title}</li>;
    };
    expect(() => engine.build({ each, builder: next }, host, undefined)).toThrow("boom");
    const again = engine.build({ each, builder: next }, host, undefined);
    // `b` shows what the first callback drew; the others what this one did.
    const shows = again.vnodes.map((vnode) => (vnode === first.vnodes[1] ? "old" : "new"));
    boom = undefined;
    built.length = 0;
    fixed.set(1);
    engine.build({ each, builder: next }, host, undefined);
    expect({ shows, built }).toEqual({ shows: ["new", "old", "new"], built: [b] });
  });

  test("leaves every row of its array listening, the one that threw too", () => {
    const signal = new State(0);
    const [a, b, c] = [make(1), make(2), make(3)];
    const engine = new ListEngine<Item>();
    const builder = (item: Item) => {
      signal.get();
      if (item === c) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    engine.build({ each: [a], builder }, host, undefined);
    expect(() => engine.build({ each: [a, b, c], builder }, host, undefined)).toThrow("boom");
    // `c`'s among them: what it read moving brings the next pass.
    expect(listening(signal)).toBe(3);
  });

  test("runs a row that threw on an item new to it again, though nothing it read moved", () => {
    const signal = new State(0);
    const [a, b] = [make(1), make(2)];
    const copy = { ...a, title: "copy" };
    const engine = new ListEngine<Item>();
    let boom: Item | undefined = copy;
    const builder = (item: Item) => {
      signal.get();
      if (item === boom) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    engine.build({ each: [a, b], builder }, host, undefined);
    // The copy carries `a`'s identity, so it is built in `a`'s row — and throws there.
    expect(() => engine.build({ each: [copy, b], builder }, host, undefined)).toThrow("boom");
    boom = undefined;
    // Handed `a` back, in a new array: its row runs again, and listens.
    engine.build({ each: [a, b], builder }, host, undefined);
    expect(listening(signal)).toBe(2);
  });
});

describe("a list with no array at all", () => {
  test("lets its rows go and holds no item", () => {
    const signal = new State(0);
    const engine = new ListEngine<Item>();
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item) => {
      signal.get();
      return <li>{item.title}</li>;
    };
    engine.build({ each: [{ id: 1, title: "a" }], builder }, host, undefined);
    engine.build({ each: undefined, builder }, host, undefined);
    expect({ listening: listening(signal), held: (engine as unknown as Engine).ids.size }).toEqual({
      listening: 0,
      held: 0,
    });
  });
});

describe("a list whose row threw over the array it had", () => {
  test("draws its other rows on the next render, and runs the row that threw once what it read moves", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const signals = new Map([a, b].map((item) => [item, new State(0)]));
    const built: Item[] = [];
    let boom: Item | undefined;
    const builder = (item: Item) => {
      built.push(item);
      (signals.get(item) as State<number>).get();
      if (item === boom) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    (signals.get(a) as State<number>).set(1);
    (signals.get(b) as State<number>).set(1);
    boom = b;
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    // The next render: `a`, whose new row never reached the page, runs again; `b` shows what it showed, and
    // throws no more — an owner rendering the list from its `@catchError` would render for ever.
    built.length = 0;
    engine.build({ each, builder }, host, undefined);
    const next = [...built];
    // What the row that threw read moves: it hears it.
    boom = undefined;
    built.length = 0;
    (signals.get(b) as State<number>).set(2);
    engine.build({ each, builder }, host, undefined);
    expect({ next, built, listening: listening(signals.get(b) as State<number>) }).toEqual({
      next: [a],
      built: [b],
      listening: 1,
    });
  });
});

describe("an item and a copy of it carrying its identity", () => {
  test("leaves the row to the item it was built for, wherever the copy stands", () => {
    const host = { reBuild() {}, name: "Table" };
    const a = { id: 1, title: "a" };
    const copy = { ...a, title: "copy" };
    const engine = new ListEngine<Item>();
    const builder = (item: Item) => <li>{item.title}</li>;
    engine.build({ each: [a], builder }, host, undefined);
    const row = (engine as unknown as { byIndex: unknown[] }).byIndex[0];
    // As a refetch in another list that showed `a` leaves it on the object that replaced `a` there.
    stampIdentity(copy, identityOf(a) as string);
    const node = engine.build({ each: [copy, a], builder }, host, undefined) as unknown as Node;
    expect(node.rows[1]).toBe(row);
  });
});

describe("an object shown in two lists", () => {
  test("keeps the identity its row in one list carries when the other gives it an id of its own", () => {
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item) => <li>{item.title}</li>;
    const a = { id: 1, title: "a" };
    const x = new ListEngine<Item>();
    const y = new ListEngine<Item>();
    x.build({ each: [a], builder }, host, undefined);
    const row = (x as unknown as { byIndex: unknown[] }).byIndex[0];
    // A refetch in `x`: the equal object carries `a`'s row there.
    const fetched = { ...a };
    x.build({ each: [fetched], builder }, host, undefined);
    expect((x as unknown as { byIndex: unknown[] }).byIndex[0]).toBe(row);
    // `y` shows both: `a` keeps its row there, and `fetched` gets one of its own.
    y.build({ each: [a], builder }, host, undefined);
    y.build({ each: [fetched, a], builder }, host, undefined);
    // The next refetch in `x` still finds the row.
    const node = x.build({ each: [{ ...fetched }], builder }, host, undefined) as unknown as Node;
    expect(node.rows[0]).toBe(row);
  });
});

describe("a refetch after a pass that threw", () => {
  test("is matched against the array of that pass, and keeps its rows", () => {
    const host = { reBuild() {}, name: "Table" };
    const x = { id: 1, title: "x" };
    const n = { id: 9, title: "n" };
    const builder = (item: Item) => {
      if (item === n) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [x], builder }, host, undefined);
    const row = (engine as unknown as { byIndex: unknown[] }).byIndex[0];
    // `x` fetched again, beside a new item that throws: the refetched object takes `x`'s row.
    const refetched = { ...x };
    expect(() => engine.build({ each: [refetched, n], builder }, host, undefined)).toThrow("boom");
    // And again: an equal object, matched with the one that pass held. `n` waits, and throws no more.
    const node = engine.build({ each: [{ ...refetched }, n], builder }, host, undefined) as unknown as Node;
    expect(node.rows).toEqual([row]);
  });
});

describe("a list after a pass over a new array threw", () => {
  test("takes the whole-list skip again once a pass finishes", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b, c] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
      { id: 3, title: "c" },
    ];
    const builder = (item: Item) => {
      if (item === c) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    expect(() => engine.build({ each: [a, b, c], builder }, host, undefined)).toThrow("boom");
    const back = engine.build({ each, builder }, host, undefined);
    expect(engine.build({ each, builder }, host, undefined)).toBe(back);
  });
});

describe("a list handed something falsy for its array", () => {
  test.each([[false], [0], [""], [null]])("handed %j, shows nothing, and its rows when they come back", (none) => {
    const host = { reBuild() {}, name: "Table" };
    const a = { id: 1, title: "a" };
    const builder = (item: Item) => <li>{item.title}</li>;
    const engine = new ListEngine<Item>();
    engine.build({ each: [a], builder }, host, undefined);
    const empty = engine.build({ each: none as unknown as Item[], builder }, host, undefined) as unknown as Node;
    const back = engine.build({ each: [a], builder }, host, undefined) as unknown as Node;
    expect({ empty: empty.rows.length, back: back.rows.map((row) => row.item) }).toEqual({ empty: 0, back: [a] });
  });
});

describe("a pass that throws after a row's callback finished", () => {
  test("shows what that row showed, and runs it again once what it read moves", () => {
    const host = { reBuild() {}, name: "Table" };
    const a = { id: 1, title: "a" };
    const signal = new State(0);
    const built: Item[] = [];
    let frozen = false;
    const builder = (item: Item) => {
      signal.get();
      built.push(item);
      const vnode = <li>{item.title}</li>;
      // The key is written onto the element after the callback returns, and a frozen one refuses it.
      if (frozen) Object.freeze((vnode as unknown as { attributes: object }).attributes);
      return vnode;
    };
    const engine = new ListEngine<Item>();
    const each = [a];
    const first = engine.build({ each, builder }, host, undefined) as unknown as { vnodes: unknown[] };
    frozen = true;
    // What `a`'s row read moved, so its callback runs again, and finishes, in the pass that throws.
    signal.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow();
    frozen = false;
    built.length = 0;
    const next = engine.build({ each, builder }, host, undefined) as unknown as { vnodes: unknown[] };
    const waited = [...built];
    signal.set(2);
    engine.build({ each, builder }, host, undefined);
    expect({ waited, shows: next.vnodes[0] === first.vnodes[0], built }).toEqual({
      waited: [],
      shows: true,
      built: [a],
    });
  });

  test("lets go of a row it made for an item new to the list", () => {
    const host = { reBuild() {}, name: "Table" };
    const signal = new State(0);
    const builder = (item: Item) => {
      signal.get();
      const vnode = <li>{item.title}</li>;
      Object.freeze((vnode as unknown as { attributes: object }).attributes);
      return vnode;
    };
    const engine = new ListEngine<Item>();
    expect(() => engine.build({ each: [{ id: 1, title: "a" }], builder }, host, undefined)).toThrow();
    expect(listening(signal)).toBe(0);
  });
});

describe("a pass that threw after building a row for an object carrying its identity", () => {
  test("leaves the row to that object, listening to what it read", () => {
    const host = { reBuild() {}, name: "Table" };
    const [x, z] = [
      { id: 1, title: "x" },
      { id: 2, title: "z" },
    ];
    const y = { ...x, title: "y" };
    const signals = new Map([x, y, z].map((item) => [item, new State(0)]));
    const builder = (item: Item) => {
      signals.get(item)?.get();
      if (item === z) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [x], builder }, host, undefined);
    const row = (engine as unknown as { byIndex: { item: Item }[] }).byIndex[0];
    // As a refetch in another list that showed `x` leaves it on the object that replaced `x` there.
    stampIdentity(y, identityOf(x) as string);
    expect(() => engine.build({ each: [y, z], builder }, host, undefined)).toThrow("boom");
    // The row is `y`'s, as the pass left it, and hears what `y`'s callback read.
    const heard = () => [x, y].map((item) => listening(signals.get(item) as State<number>));
    const threw = { item: row.item, heard: heard() };
    // `y` keeps it once `x` stands beside it, which gets a row of its own.
    const node = engine.build({ each: [y, x], builder }, host, undefined) as unknown as Node;
    expect({ threw, kept: node.rows[0] === row, later: heard() }).toEqual({
      threw: { item: y, heard: [0, 1] },
      kept: true,
      later: [1, 1],
    });
  });
});

describe("a list disposed while its pass runs", () => {
  test("lets go of every row once the pass ends", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const signal = new State(0);
    const engine = new ListEngine<Item>();
    let dispose = false;
    const builder = (item: Item) => {
      signal.get();
      // `b` is new to the list, so its callback runs.
      if (dispose && item === b) {
        dispose = false;
        engine.dispose();
      }
      return <li>{item.title}</li>;
    };
    engine.build({ each: [a], builder }, host, undefined);
    dispose = true;
    engine.build({ each: [b, a], builder }, host, undefined);
    expect(listening(signal)).toBe(0);
  });

  test("over the array it had, lets go of every row once the pass ends", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const signal = new State(0);
    const engine = new ListEngine<Item>();
    let dispose = false;
    const builder = (item: Item) => {
      signal.get();
      if (dispose && item === a) {
        dispose = false;
        engine.dispose();
      }
      return <li>{item.title}</li>;
    };
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    // Both rows read it, so both run again, `b` after the list was disposed.
    signal.set(1);
    dispose = true;
    engine.build({ each, builder }, host, undefined);
    expect(listening(signal)).toBe(0);
  });
});

describe("a pass that throws as it reads an item to find its row", () => {
  test("hands that item a row of its own, which waits as any row that threw", async () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const signal = new State(0);
    const builder = (item: Item) => {
      if (item === b) signal.get();
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [a, b], builder }, host, undefined);
    // `b`'s row runs in the next pass, just before the list reads an object that throws as it is read.
    signal.set(1);
    const unreadable = new Proxy({} as Item, {
      get() {
        throw new Error("unreadable");
      },
    });
    const each = [a, b, unreadable];
    // Read to pair the arrays and by its callback, it throws from two places: the second is reported.
    const report = (event: ErrorEvent) => event.preventDefault();
    window.addEventListener("error", report);
    let rows: (Row | undefined)[];
    try {
      expect(() => engine.build({ each, builder }, host, undefined)).toThrow("unreadable");
      rows = (engine as unknown as Engine).byIndex as (Row | undefined)[];
      // Handed that array again, it builds nothing: the row waits for what it read to move.
      engine.build({ each, builder }, host, undefined);
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    const node = engine.build({ each: [a, b], builder }, host, undefined) as unknown as Node;
    // By reference: a comparison would read it.
    const name = (item: unknown) => (item === a ? "a" : item === b ? "b" : item === unreadable ? "unreadable" : item);
    expect({ held: rows.map((row) => name(row?.item)), shown: node.rows.map((row) => name(row.item)) }).toEqual({
      held: ["a", "b", "unreadable"],
      shown: ["a", "b"],
    });
  });
});

describe("a list handed again an array a pass threw on, after another finished", () => {
  test("builds it", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b, c] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
      { id: 3, title: "c" },
    ];
    let boom: Item | undefined = c;
    const builder = (item: Item) => {
      if (item === boom) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [a], builder }, host, undefined);
    const failed = [a, c];
    expect(() => engine.build({ each: failed, builder }, host, undefined)).toThrow("boom");
    boom = undefined;
    engine.build({ each: [b], builder }, host, undefined);
    const node = engine.build({ each: failed, builder }, host, undefined) as unknown as Node;
    expect(node.rows.map((row) => row.item)).toEqual(failed);
  });
});

describe("a row that threw over the array it had, and moved since", () => {
  test("runs again on a pass that threw after another row's callback finished", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const signals = new Map([a, b].map((item) => [item, new State(0)]));
    const built: Item[] = [];
    let boom: Item | undefined;
    let late: Item | undefined;
    const builder = (item: Item) => {
      built.push(item);
      (signals.get(item) as State<number>).get();
      if (item === boom) throw new Error("boom");
      const vnode = <li>{item.title}</li>;
      // The key written onto it after the callback throws.
      if (item === late) Object.freeze((vnode as unknown as { attributes: object }).attributes);
      return vnode;
    };
    const engine = new ListEngine<Item>();
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    (signals.get(b) as State<number>).set(1);
    boom = b;
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    boom = undefined;
    // What `b` read moves, and `a`'s pass throws after its callback.
    (signals.get(b) as State<number>).set(2);
    (signals.get(a) as State<number>).set(1);
    late = a;
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow();
    late = undefined;
    built.length = 0;
    engine.build({ each, builder }, host, undefined);
    // `a` waits for what it read; `b`, whose row that pass built, is drawn.
    expect(built).toEqual([b]);
  });
});

describe("a row a pass over a new array ran before it threw", () => {
  test("runs again once the list is handed the array it had", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, c] = [
      { id: 1, title: "a" },
      { id: 3, title: "c" },
    ];
    const signal = new State(0);
    const built: Item[] = [];
    const builder = (item: Item) => {
      built.push(item);
      if (item === a) signal.get();
      if (item === c) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a];
    engine.build({ each, builder }, host, undefined);
    signal.set(1);
    expect(() => engine.build({ each: [a, c], builder }, host, undefined)).toThrow("boom");
    // What `a`'s row built in that pass never reached the page.
    built.length = 0;
    engine.build({ each, builder }, host, undefined);
    expect(built).toEqual([a]);
  });
});

describe("a row that threw before reading what it read last time", () => {
  test("listens to it no more once it is let go", () => {
    const host = { reBuild() {}, name: "Table" };
    const a = { id: 1, title: "a" };
    const before = new State(0);
    let boom = false;
    const builder = (item: Item) => {
      if (boom) throw new Error("boom");
      before.get();
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a];
    engine.build({ each, builder }, host, undefined);
    boom = true;
    before.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    engine.dispose();
    expect(listening(before)).toBe(0);
  });
});

describe("a list inside a row, whose row threw over the array it had", () => {
  test("draws its other rows on the next render of an owner that catches the error", () => {
    type Product = { name: string; price: State<number> };
    type Group = { name: string; products: Product[] };
    const milk = { name: "milk", price: new State(1) };
    const eggs = { name: "eggs", price: new State(1) };
    const groups: Group[] = [{ name: "food", products: [milk, eggs] }];
    const held = { caught: 0 };
    class Shop extends Component {
      @state failures = 0;
      @catchError caught(): boolean {
        held.caught++;
        if (held.caught > 50) return false;
        this.failures++;
        return true;
      }
      product(product: Product) {
        const price = product.price.get();
        if (product === milk && price > 1) throw new Error("milk");
        return (
          <li>
            {product.name} {price}
          </li>
        );
      }
      group(group: Group) {
        return <ul>{list(group.products, this.product)}</ul>;
      }
      render() {
        return (
          <div>
            <b>{this.failures}</b>
            {list(groups, this.group)}
          </div>
        );
      }
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    bootstrap(<Shop />, container);
    milk.price.set(2);
    eggs.price.set(2);
    flushSync();
    const shown = Array.from(container.querySelectorAll("li"), (li) => li.textContent);
    unmount(container);
    container.remove();
    expect({ caught: held.caught, shown }).toEqual({ caught: 1, shown: ["milk 1", "eggs 2"] });
  });
});

describe("a refetch after the array shown was changed in place", () => {
  test.each([
    ["an item put in front", (shown: Item[]) => shown.unshift({ id: 9, title: "z" })],
    ["an item replaced", (shown: Item[]) => (shown[0] = { id: 9, title: "z" })],
  ])("hands each copy of an item it held that item's row (%s)", (_, change) => {
    const host = { reBuild() {}, name: "Table" };
    const shown = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
      { id: 3, title: "c" },
    ];
    const builder = (item: Item) => <li>{item.title}</li>;
    const engine = new ListEngine<Item>();
    engine.build({ each: shown, builder }, host, undefined);
    const rowOf = new Map((engine as unknown as { byIndex: { item: Item }[] }).byIndex.map((row) => [row.item, row]));
    // Changed in place (RMD005), so nothing renders, and then refetched.
    change(shown);
    const fetched = shown.map((item) => ({ ...item }));
    const node = engine.build({ each: fetched, builder }, host, undefined) as unknown as Node;
    expect(node.rows.map((row, i) => (rowOf.has(shown[i]) ? row === rowOf.get(shown[i]) : "new"))).toEqual(
      shown.map((item) => (rowOf.has(item) ? true : "new")),
    );
  });
});

describe("a list whose every row reads a value that starts to throw", () => {
  test("throws one error, and draws every row once the value reads again", () => {
    type Row = { id: number };
    const rows: Row[] = Array.from({ length: 60 }, (_, id) => ({ id }));
    const value = new State(1);
    const held = { caught: 0 };
    class Table extends Component {
      @state failures = 0;
      @catchError caught(): boolean {
        held.caught++;
        if (held.caught > 100) return false;
        this.failures++;
        return true;
      }
      row(row: Row) {
        const read = value.get();
        if (read < 0) throw new Error("unreadable");
        return (
          <li>
            {row.id}:{read}
          </li>
        );
      }
      render() {
        return (
          <div>
            <b>{this.failures}</b>
            <ul>{list(rows, this.row)}</ul>
          </div>
        );
      }
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    bootstrap(<Table />, container);
    value.set(-1);
    flushSync();
    const caught = held.caught;
    value.set(2);
    flushSync();
    const drawn = Array.from(container.querySelectorAll("li"), (li) => li.textContent).filter((text) =>
      text?.endsWith(":2"),
    ).length;
    unmount(container);
    container.remove();
    expect({ caught, drawn }).toEqual({ caught: 1, drawn: 60 });
  });
});

describe("a row that threw over the array it had", () => {
  test("runs no more when another row throws, until what it read moves", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const signals = new Map([a, b].map((item) => [item, new State(0)]));
    const broken = new Set<Item>();
    const built: Item[] = [];
    const builder = (item: Item) => {
      built.push(item);
      (signals.get(item) as State<number>).get();
      if (broken.has(item)) throw new Error("broken");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    broken.add(a);
    (signals.get(a) as State<number>).set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("broken");
    engine.build({ each, builder }, host, undefined);
    broken.add(b);
    (signals.get(b) as State<number>).set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("broken");
    built.length = 0;
    engine.build({ each, builder }, host, undefined);
    expect(built).toEqual([]);
  });
});

describe("a list whose pass over a new array threw, once a pass finishes", () => {
  test("holds nothing of the row it made for the item it threw on", () => {
    const signal = new State(0);
    const host = { reBuild() {}, name: "Table" };
    const [a, c] = [
      { id: 1, title: "a" },
      { id: 3, title: "c" },
    ];
    const builder = (item: Item) => {
      if (item === c) {
        signal.get();
        throw new Error("boom");
      }
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [a], builder }, host, undefined);
    expect(() => engine.build({ each: [a, c], builder }, host, undefined)).toThrow("boom");
    engine.build({ each: [], builder }, host, undefined);
    const fields = engine as unknown as { thrown: unknown; lastScope: unknown };
    expect([fields.thrown, fields.lastScope, listening(signal)]).toEqual([undefined, undefined, 0]);
  });
});

describe("a list whose first pass throws", () => {
  test("leaves no row of it listening", () => {
    const host = { reBuild() {}, name: "Table" };
    const signal = new State(0);
    const a = { id: 1, title: "a" };
    const builder = (item: Item) => {
      signal.get();
      throw new Error(item.title);
    };
    // As DiffAndMerge drops a list whose first build threw.
    expect(() => new ListEngine<Item>().build({ each: [a], builder }, host, undefined)).toThrow("a");
    expect(listening(signal)).toBe(0);
  });
});

describe("a pass over the array the list had, whose rows throw twice", () => {
  test("throws the first error, and reports the second", async () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const signals = new Map([a, b].map((item) => [item, new State(0)]));
    let broken = false;
    const builder = (item: Item) => {
      (signals.get(item) as State<number>).get();
      if (broken && item === a) throw new Error("first");
      const vnode = <li>{item.title}</li>;
      // The key written onto it after the callback throws.
      if (broken && item === b) Object.freeze((vnode as unknown as { attributes: object }).attributes);
      return vnode;
    };
    const engine = new ListEngine<Item>();
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    broken = true;
    (signals.get(a) as State<number>).set(1);
    (signals.get(b) as State<number>).set(1);
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push(event.error?.constructor.name);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      expect(() => engine.build({ each, builder }, host, undefined)).toThrow("first");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    expect(reported).toEqual(["TypeError"]);
  });
});

describe("a row the page shows, whose read moved with a new array that threw", () => {
  test("is drawn on the next render, with every row of that array but the one that threw", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b, x] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
      { id: 9, title: "x" },
    ];
    const price = new State(1);
    const fixed = new State(0);
    const built: Item[] = [];
    const builder = (item: Item) => {
      built.push(item);
      if (item === a) price.get();
      if (item === x && fixed.get() === 0) throw new Error("x");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [a, b], builder }, host, undefined);
    price.set(5);
    const failed = [a, b, x];
    expect(() => engine.build({ each: failed, builder }, host, undefined)).toThrow("x");
    built.length = 0;
    const drawn = engine.build({ each: failed, builder }, host, undefined) as unknown as Node;
    const ran = [...built];
    const again = engine.build({ each: failed, builder }, host, undefined);
    // What the row that threw read moves: it is drawn too.
    fixed.set(1);
    const moved = engine.build({ each: failed, builder }, host, undefined) as unknown as Node;
    expect({
      ran,
      shown: drawn.rows.map((row) => row.item),
      again: again === (drawn as unknown),
      moved: moved.rows.map((row) => row.item),
    }).toEqual({ ran: [a], shown: [a, b], again: true, moved: failed });
  });

  test.each([
    ["reads again", false],
    ["throws too", true],
  ])("settles under an owner that renders it from its @catchError (the row %s)", (_, brokenToo) => {
    type Row = { id: number };
    const [a, b, x] = [{ id: 1 }, { id: 2 }, { id: 9 }];
    const price = new State(1);
    const held = { caught: 0, table: undefined as unknown as Table };
    class Table extends Component {
      @state rows: Row[] = [a, b];
      @state failures = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.table = this;
      }
      @catchError caught(): boolean {
        held.caught++;
        if (held.caught > 20) return false;
        this.failures++;
        return true;
      }
      row(row: Row) {
        // `@state` hands the rows over wrapped: they are told apart by their id.
        const read = row.id === a.id ? price.get() : 0;
        if (row.id === x.id || (brokenToo && read > 1)) throw new Error("row");
        return (
          <li>
            {row.id}:{read}
          </li>
        );
      }
      render() {
        return (
          <div>
            <b>{this.failures}</b>
            <ul>{list(this.rows, this.row)}</ul>
          </div>
        );
      }
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    bootstrap(<Table />, container);
    price.set(5);
    held.table.rows = [a, b, x];
    flushSync();
    const shown = Array.from(container.querySelectorAll("li"), (li) => li.textContent);
    unmount(container);
    container.remove();
    expect({ caught: held.caught, shown }).toEqual(
      brokenToo ? { caught: 1, shown: ["1:1", "2:0"] } : { caught: 1, shown: ["1:5", "2:0"] },
    );
  });
});

describe("a row callback that throws", () => {
  test("marks no row but the ones of its pass", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, x] = [
      { id: 1, title: "a" },
      { id: 2, title: "x" },
    ];
    const builder = (item: Item) => {
      if (item === x) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [a], builder }, host, undefined);
    const row = (engine as unknown as { byIndex: { dirty: boolean }[] }).byIndex[0];
    expect(() => engine.build({ each: [x], builder }, host, undefined)).toThrow("boom");
    expect(row.dirty).toBe(false);
  });
});

describe("a disposed list", () => {
  test("holds no item and no row", () => {
    const host = { reBuild() {}, name: "Table" };
    const engine = new ListEngine<Item>();
    engine.build({ each: [{ id: 1, title: "a" }], builder: (item: Item) => <li>{item.title}</li> }, host, undefined);
    engine.dispose();
    const held = engine as unknown as { ids: Map<unknown, unknown>; lastScope: unknown };
    expect({ items: held.ids.size, row: held.lastScope }).toEqual({ items: 0, row: undefined });
  });
});

describe("a list built again inside its own build", () => {
  test("throws RMD066, and is left as the last pass that finished left it", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const signal = new State(0);
    const engine = new ListEngine<Item>();
    let inside = false;
    const builder = (item: Item) => {
      signal.get();
      if (inside && item === a) {
        inside = false;
        engine.build({ each: [b], builder }, host, undefined);
      }
      return <li>{item.title}</li>;
    };
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    inside = true;
    signal.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow(/^\[RMD066\]/);
    const node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    expect({ items: node.rows.map((row) => row.item), listening: listening(signal) }).toEqual({
      items: each,
      listening: 2,
    });
  });
});

describe("flushSync from a row's callback", () => {
  test("throws RMD066", () => {
    class Table extends Component {
      @state rows = [1, 2];
      row(n: number) {
        flushSync();
        return <li>{n}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    try {
      expect(() => bootstrap(<Table />, container)).toThrow(/^\[RMD066\] flushSync\(\) ran from a list row/);
    } finally {
      unmount(container);
      container.remove();
    }
  });
});

describe("a list handed a new array on every render, whose new row throws", () => {
  test("settles under an owner that renders it from its @catchError, and draws its other rows", () => {
    type Row = { id: number; shown: boolean };
    const broken = new State(true);
    const held = { caught: 0, table: undefined as unknown as Table };
    class Table extends Component {
      @state rows: Row[] = [
        { id: 1, shown: true },
        { id: 2, shown: true },
        { id: 3, shown: false },
      ];
      @state all = false;
      @state failures = 0;
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.table = this;
      }
      @catchError caught(): boolean {
        held.caught++;
        if (held.caught > 20) return false;
        this.failures++;
        return true;
      }
      row(row: Row) {
        if (row.id === 3 && broken.get()) throw new Error("row");
        return <li>{row.id}</li>;
      }
      render() {
        return (
          <div>
            <b>{this.failures}</b>
            <ul>{list(this.visible(), this.row)}</ul>
          </div>
        );
      }
      visible() {
        return this.rows.filter((row) => row.shown || this.all);
      }
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const shown = () => Array.from(container.querySelectorAll("li"), (li) => li.textContent);
    bootstrap(<Table />, container);
    held.table.all = true;
    flushSync();
    const threw = { caught: held.caught, shown: shown() };
    broken.set(false);
    flushSync();
    const after = shown();
    unmount(container);
    container.remove();
    expect({ threw, after }).toEqual({ threw: { caught: 1, shown: ["1", "2"] }, after: ["1", "2", "3"] });
  });
});

describe("a row a pass over a new array built for an object carrying its identity, whose callback threw", () => {
  test("is that object's, and runs once what either object's callback read moves", () => {
    const host = { reBuild() {}, name: "Table" };
    const x = { id: 1, title: "x" };
    const y = { ...x, title: "y" };
    const signals = new Map([x, y].map((item) => [item, new State(0)]));
    const builder = (item: Item) => {
      const read = (signals.get(item) as State<number>).get();
      if (item === y && read === 0) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [x];
    engine.build({ each, builder }, host, undefined);
    const row = (engine as unknown as Engine).byIndex?.[0];
    stampIdentity(y, identityOf(x) as string);
    expect(() => engine.build({ each: [y], builder }, host, undefined)).toThrow("boom");
    const waits = engine.build({ each: [y], builder }, host, undefined) as unknown as Node;
    (signals.get(y) as State<number>).set(1);
    const ran = engine.build({ each: [y], builder }, host, undefined) as unknown as Node;
    expect({
      waits: waits.rows[0] === row && row?.item === y,
      heard: listening(signals.get(x) as State<number>),
      ran: ran.rows[0] === row,
    }).toEqual({ waits: true, heard: 0, ran: true });
  });
});

describe("a row that produced nothing, in a pass over a new array that threw", () => {
  test("comes back once what it read moves", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b, x] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
      { id: 9, title: "x" },
    ];
    const open = new State(false);
    const builder = (item: Item) => {
      if (item === a && !open.get()) return null as unknown as JSX.Element;
      if (item === x) throw new Error("x");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [a, b], builder }, host, undefined);
    expect(() => engine.build({ each: [a, b, x], builder }, host, undefined)).toThrow("x");
    open.set(true);
    const node = engine.build({ each: [a, b, x], builder }, host, undefined) as unknown as Node;
    expect(node.rows.map((row) => row.item)).toEqual([a, b]);
  });
});

describe("an array changed in place, whose new item throws", () => {
  test("draws its other rows on the next pass", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b, x] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
      { id: 9, title: "x" },
    ];
    const signal = new State(0);
    const builder = (item: Item) => {
      if (item === a) signal.get();
      if (item === x) throw new Error("x");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    // RMD005: the array the list holds, pushed onto, and a row's read moved.
    each.push(x);
    signal.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("x");
    const node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    expect(node.rows.map((row) => row.item)).toEqual([a, b]);
  });
});

describe("a refetch holding an object that throws as the list reads it to find its row", () => {
  test("reads it once in the pass, and gives every object of the array a row", () => {
    const host = { reBuild() {}, name: "Table" };
    const shown = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const builder = (item: Item) => <li>{item.id}</li>;
    const engine = new ListEngine<Item>();
    engine.build({ each: shown, builder }, host, undefined);
    let reads = 0;
    const unreadable = Object.defineProperty({ id: 3 }, "title", {
      enumerable: true,
      get() {
        reads++;
        throw new Error("unreadable");
      },
    }) as Item;
    const fetched = [...shown.map((item) => ({ ...item })), unreadable];
    expect(() => engine.build({ each: fetched, builder }, host, undefined)).toThrow("unreadable");
    const held = ((engine as unknown as Engine).byIndex as (Row | undefined)[]).map((row) => row?.item);
    expect({ reads, held }).toEqual({ reads: 1, held: fetched });
  });
});

describe("a keyed row whose diagnostic threw", () => {
  test("counts once, so a list whose every row is keyed still skips the pairing", () => {
    const host = { reBuild() {}, name: "KeyedTwice" };
    const builder = (item: Item) => <li key={item.id}>{item.title}</li>;
    const engine = new ListEngine<Item>();
    const shown = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each: shown, builder }, host, undefined);
    const collector = globalThis.__RAMONDA_DIAGNOSTICS__;
    globalThis.__RAMONDA_DIAGNOSTICS__ = (record) => {
      if (record.code === "RMD002") throw new Error("collector");
    };
    try {
      const twice = [
        { id: 1, title: "a" },
        { id: 1, title: "b" },
      ];
      expect(() => engine.build({ each: twice, builder }, host, undefined)).toThrow("collector");
    } finally {
      globalThis.__RAMONDA_DIAGNOSTICS__ = collector;
    }
    let reads = 0;
    const counted = (id: number) =>
      Object.defineProperty({ id }, "title", {
        enumerable: true,
        get() {
          reads++;
          return String(id);
        },
      }) as Item;
    const fetched = [counted(1), counted(2)];
    engine.build({ each: fetched, builder }, host, undefined);
    // The callback reads each title once; the pairing would read them again.
    expect(reads).toBe(2);
  });
});

describe("a row whose callback throws on every run", () => {
  test("listens to what its last run that finished read and its last run read, and to nothing else", () => {
    const woken: string[] = [];
    const host = {
      reBuild() {
        woken.push("host");
      },
      name: "Table",
    };
    const a = { id: 1, title: "a" };
    const [kept, first, second] = [new State(0), new State(0), new State(0)];
    let reads: State<number> | undefined;
    const builder = (item: Item) => {
      kept.get();
      if (reads !== undefined) {
        reads.get();
        throw new Error("boom");
      }
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a];
    engine.build({ each, builder }, host, undefined);
    reads = first;
    kept.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    reads = second;
    first.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    woken.length = 0;
    first.set(2);
    const stale = woken.length;
    expect({ stale, listening: [kept, first, second].map(listening) }).toEqual({ stale: 0, listening: [1, 0, 1] });
  });
});

describe("a pass in which two rows throw", () => {
  test("throws the first error, and reports the second as an uncaught error is", async () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b, c] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
      { id: 3, title: "c" },
    ];
    const builder = (item: Item) => {
      if (item !== b) throw new Error(item.title);
      return <li>{item.title}</li>;
    };
    const reported: unknown[] = [];
    const listener = (event: ErrorEvent) => {
      reported.push(event.error?.message);
      event.preventDefault();
    };
    window.addEventListener("error", listener);
    let thrown: unknown;
    try {
      new ListEngine<Item>().build({ each: [a, b, c], builder }, host, undefined);
    } catch (error) {
      thrown = (error as Error).message;
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", listener);
    }
    expect({ thrown, reported }).toEqual({ thrown: "a", reported: ["c"] });
  });
});

describe("a row that threw before reading all its last finished run read", () => {
  test("runs again once what that run read moves", () => {
    const woken: string[] = [];
    const host = { reBuild: () => woken.push("host"), name: "Table" };
    const a = { id: 1, title: "a" };
    const [gate, value] = [new State(false), new State(0)];
    const builder = (item: Item) => {
      if (gate.get()) throw new Error("boom");
      return <li>{`${item.title}${value.get()}`}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a];
    engine.build({ each, builder }, host, undefined);
    gate.set(true);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    woken.length = 0;
    value.set(1);
    expect(woken).toEqual(["host"]);
  });

  test("hears what its last finished run read, not a run that finished before it", () => {
    const host = { reBuild() {}, name: "Table" };
    const a = { id: 1, title: "a" };
    const [gate, older, newer] = [new State(false), new State(0), new State(0)];
    let reads = older;
    const builder = (item: Item) => {
      if (gate.get()) throw new Error("boom");
      reads.get();
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a];
    engine.build({ each, builder }, host, undefined);
    gate.set(true);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    // It finishes again, reading another value, and then throws again.
    gate.set(false);
    reads = newer;
    engine.build({ each, builder }, host, undefined);
    gate.set(true);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    expect([older, newer].map(listening)).toEqual([0, 1]);
  });
});

describe("an object carrying the identity of an object shown beside it, in a refetch the list cannot pair", () => {
  test("gets a row of its own, and the object keeps its row", () => {
    const host = { reBuild() {}, name: "Table" };
    const x = { id: 1, title: "x" };
    const builder = (item: Item) => <li>{item.id}</li>;
    const engine = new ListEngine<Item>();
    engine.build({ each: [x], builder }, host, undefined);
    const row = (engine as unknown as Engine).byIndex?.[0];
    const carrying = { id: 7, title: "c" };
    stampIdentity(carrying, identityOf(x) as string);
    // Read to pair the two arrays, it throws: nothing is paired.
    const unreadable = Object.defineProperty({ id: 9 }, "title", {
      enumerable: true,
      get() {
        throw new Error("unreadable");
      },
    }) as Item;
    const each = [carrying, x, unreadable];
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("unreadable");
    const rows = (engine as unknown as Engine).byIndex as Row[];
    expect({ kept: rows[1] === row, own: rows[0] !== row }).toEqual({ kept: true, own: true });
  });
});

describe("a refetch after the array shown was changed in place, of an object whose row has an id of this list's", () => {
  test("keeps that row", () => {
    const host = { reBuild() {}, name: "Table" };
    const x = { id: 1, title: "x" };
    // As another list leaves it: an object carrying `x`'s identity, shown first.
    new ListEngine<Item>().build({ each: [x], builder: (item: Item) => <li>{item.id}</li> }, host, undefined);
    const c = { id: 7, title: "c" };
    stampIdentity(c, identityOf(x) as string);
    const builder = (item: Item) => <li>{item.id}</li>;
    const engine = new ListEngine<Item>();
    const shown = [c, x];
    engine.build({ each: shown, builder }, host, undefined);
    const rowOf = new Map(((engine as unknown as Engine).byIndex as Row[]).map((row) => [row.item, row]));
    // Changed in place (RMD005), and then refetched.
    shown.unshift({ id: 9, title: "z" });
    const node = engine.build(
      { each: shown.map((item) => ({ ...item })), builder },
      host,
      undefined,
    ) as unknown as Node;
    expect([node.rows[1] === rowOf.get(c), node.rows[2] === rowOf.get(x)]).toEqual([true, true]);
  });
});

describe("a pass in which every row throws one error", () => {
  test("throws it once, and reports none", async () => {
    const host = { reBuild() {}, name: "Table" };
    const items = Array.from({ length: 5 }, (_, id) => ({ id, title: `t${id}` }));
    const builder = (): JSX.Element => {
      throw new Error("unreadable");
    };
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      expect(() => new ListEngine<Item>().build({ each: items, builder }, host, undefined)).toThrow("unreadable");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    expect(reported).toEqual([]);
  });
});

describe("a pass in which two rows throw errors of two classes with one message", () => {
  test("reports the second", async () => {
    const host = { reBuild() {}, name: "Table" };
    const items = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const builder = (item: Item): JSX.Element => {
      throw item.id === 1 ? new Error("same") : new TypeError("same");
    };
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      expect(() => new ListEngine<Item>().build({ each: items, builder }, host, undefined)).toThrow("same");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    expect(reported.map((error) => error instanceof TypeError)).toEqual([true]);
  });
});

describe("a list of keyed rows whose one unkeyed row threw", () => {
  test("pairs a refetch of that row with it", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const broken = new State(false);
    const builder = (item: Item) => {
      if (item.id === 1) return <li key="a">{item.title}</li>;
      if (broken.get()) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    const row = (engine as unknown as Engine).byIndex?.[1];
    broken.set(true);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    broken.set(false);
    engine.build({ each: [a, { ...b }], builder }, host, undefined);
    expect((engine as unknown as Engine).byIndex?.[1] === row).toBe(true);
  });
});

describe("a pass in which two rows throw one message from two places", () => {
  test("reports the second", async () => {
    const host = { reBuild() {}, name: "Table" };
    const items = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const builder = (item: Item): JSX.Element => {
      if (item.id === 1) throw new TypeError("same");
      throw new TypeError("same");
    };
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      expect(() => new ListEngine<Item>().build({ each: items, builder }, host, undefined)).toThrow("same");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    expect(reported.length).toBe(1);
  });
});

describe("two errors whose stacks do not tell them apart, as a stack without the message does", () => {
  test.each([
    ["of two classes", () => new TypeError("same")],
    ["of two messages", () => new Error("other")],
  ])("are both raised (%s)", async (_, second) => {
    const host = { reBuild() {}, name: "Table" };
    const items = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const first = new Error("same");
    const other = second();
    other.stack = first.stack;
    const builder = (item: Item): JSX.Element => {
      throw item.id === 1 ? first : other;
    };
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      expect(() => new ListEngine<Item>().build({ each: items, builder }, host, undefined)).toThrow("same");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    expect(reported).toEqual([other]);
  });
});

describe("a pass whose report of a later error throws", () => {
  test("throws its first error, holds the pass, and reports the later one after it", () => {
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item): JSX.Element => {
      if (item.id > 1) throw new Error(`broken ${item.id}`);
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [{ id: 1, title: "a" }], builder }, host, undefined);
    const fetched = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
      { id: 3, title: "c" },
    ];
    vi.stubGlobal("reportError", () => {
      throw new Error("report");
    });
    const queued: (() => void)[] = [];
    vi.stubGlobal("queueMicrotask", (task: () => void) => queued.push(task));
    try {
      expect(() => engine.build({ each: fetched, builder }, host, undefined)).toThrow("broken 2");
      // The second is reported after the pass: its report throws there, an uncaught error of its own.
      expect(queued.length).toBe(1);
      expect(() => queued[0]()).toThrow("report");
    } finally {
      vi.unstubAllGlobals();
    }
    const held = ((engine as unknown as Engine).byIndex as (Row | undefined)[]).map((row) => row?.item);
    expect(held).toEqual(fetched);
  });
});

describe("a pass in which later errors are alike one another", () => {
  test("reports the first of each", async () => {
    const host = { reBuild() {}, name: "Table" };
    const items = [1, 2, 3, 4, 5].map((id) => ({ id, title: String(id) }));
    const later = new TypeError("later");
    const alike = new TypeError("later");
    alike.stack = later.stack;
    const other = new Error("other");
    const thrown = [new Error("first"), later, other, alike, other];
    const builder = (item: Item): JSX.Element => {
      throw thrown[item.id - 1];
    };
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      expect(() => new ListEngine<Item>().build({ each: items, builder }, host, undefined)).toThrow("first");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    expect(reported).toEqual([later, other]);
  });
});

describe("a pass in which more later errors than are reported one by one are unlike one another", () => {
  test("reports the first ten, then one that counts the rest, and counts none alike", async () => {
    const host = { reBuild() {}, name: "Table" };
    const items = Array.from({ length: 16 }, (_, k) => ({ id: k + 1, title: String(k + 1) }));
    // Every message holds the row: each error is unlike the others, but the last, thrown again.
    const thrown = items.slice(0, 15).map((item) => new Error(`row ${item.id}`));
    thrown.push(thrown[2]);
    const builder = (item: Item): JSX.Element => {
      throw thrown[item.id - 1];
    };
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      expect(() => new ListEngine<Item>().build({ each: items, builder }, host, undefined)).toThrow("row 1");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    expect({
      one: reported.slice(0, 10),
      count: reported.slice(10).map((error) => (error as Error).message),
    }).toEqual({
      one: thrown.slice(1, 11),
      count: [
        "A list rendered by Table raised 4 more errors in one pass, each unlike those before it: the pass threw " +
          "the first and reported the next 10.",
      ],
    });
  });
});

describe("a pass with one later error past those reported one by one", () => {
  test("counts it as one error", async () => {
    const host = { reBuild() {}, name: "Table" };
    const items = Array.from({ length: 12 }, (_, k) => ({ id: k + 1, title: String(k + 1) }));
    const builder = (item: Item): JSX.Element => {
      throw new Error(`row ${item.id}`);
    };
    const reported: string[] = [];
    const report = (event: ErrorEvent) => {
      reported.push((event.error as Error).message);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      expect(() => new ListEngine<Item>().build({ each: items, builder }, host, undefined)).toThrow("row 1");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    expect(reported.at(-1)).toBe(
      "A list rendered by Table raised 1 more error in one pass, each unlike those before it: the pass threw " +
        "the first and reported the next 10.",
    );
  });
});

describe("a list of unkeyed rows whose pass took every row as it was", () => {
  test("keeps its rows through the next refetch", () => {
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item) => <li>{item.title}</li>;
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    const rows = (engine as unknown as Engine).byIndex?.slice();
    engine.build({ each: [...each], builder }, host, undefined);
    engine.build({ each: each.map((item) => ({ ...item })), builder }, host, undefined);
    expect((engine as unknown as Engine).byIndex?.every((row, i) => row === rows?.[i])).toBe(true);
  });
});

describe("a list of keyed rows whose one row threw", () => {
  test("still skips the pairing on the next refetch", () => {
    const host = { reBuild() {}, name: "Table" };
    const broken = new State(false);
    let reads = 0;
    const builder = (item: Item) => {
      if (item.id === 2 && broken.get()) throw new Error("boom");
      return <li key={item.id}>{item.id}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    broken.set(true);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    broken.set(false);
    const counted = (id: number) =>
      Object.defineProperty({ id }, "title", {
        enumerable: true,
        get() {
          reads++;
          return String(id);
        },
      }) as Item;
    engine.build({ each: [counted(1), counted(2)], builder }, host, undefined);
    // The callback reads no title; the pairing would.
    expect(reads).toBe(0);
  });
});

describe("a list of keyed rows whose new row threw", () => {
  test("still skips the pairing on the next refetch", () => {
    const host = { reBuild() {}, name: "Table" };
    let reads = 0;
    const builder = (item: Item) => {
      if (item.id === 3) throw new Error("boom");
      return <li key={item.id}>{item.id}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    expect(() => engine.build({ each: [...each, { id: 3, title: "c" }], builder }, host, undefined)).toThrow("boom");
    const counted = (id: number) =>
      Object.defineProperty({ id }, "title", {
        enumerable: true,
        get() {
          reads++;
          return String(id);
        },
      }) as Item;
    engine.build({ each: [counted(1), counted(2)], builder }, host, undefined);
    // The callback reads no title; the pairing would.
    expect(reads).toBe(0);
  });
});

describe("a list of keyed rows, one held showing what the page showed after two passes that threw", () => {
  test("still skips the pairing on the next refetch", () => {
    const host = { reBuild() {}, name: "Table" };
    const [first, second] = [new State(0), new State(0)];
    let reads = 0;
    const builder = (item: Item) => {
      const value = (item.id === 1 ? first : second).get();
      if (item.id === 1 && value === 2) throw new Error("a");
      if (item.id === 2 && value === 1) throw new Error("b");
      return <li key={item.id}>{value}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    first.set(1);
    second.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("b");
    first.set(2);
    second.set(0);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("a");
    first.set(0);
    const counted = (id: number) =>
      Object.defineProperty({ id }, "title", {
        enumerable: true,
        get() {
          reads++;
          return String(id);
        },
      }) as Item;
    engine.build({ each: [counted(1), counted(2)], builder }, host, undefined);
    // The callback reads no title; the pairing would.
    expect(reads).toBe(0);
  });
});

describe("a list inside a row, whose pass threw", () => {
  test("draws what it held back once its owner renders, and once another row above changes", () => {
    type Product = { name: string; price: State<number> };
    type Group = { name: State<string>; products: Product[] };
    const milk = { name: "milk", price: new State(1) };
    const eggs = { name: "eggs", price: new State(1) };
    const tea = { name: "tea", price: new State(1) };
    const groups: Group[] = [
      { name: new State("food"), products: [milk, eggs] },
      { name: new State("drinks"), products: [tea] },
    ];
    class Shop extends Component {
      @state failures = 0;
      @catchError caught(): boolean {
        this.failures++;
        return this.failures < 50;
      }
      product(product: Product) {
        const price = product.price.get();
        if (product === milk && price > 1) throw new Error("milk");
        return (
          <li key={product.name}>
            {product.name} {price}
          </li>
        );
      }
      group(group: Group) {
        return <ul key={group.name.get()}>{list(group.products, this.product)}</ul>;
      }
      render() {
        return (
          <div>
            <b>{this.failures}</b>
            {list(groups, this.group)}
          </div>
        );
      }
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const shown = () => Array.from(container.querySelectorAll("li"), (li) => li.textContent);
    try {
      bootstrap(<Shop />, container);
      milk.price.set(2);
      eggs.price.set(2);
      flushSync();
      const held = shown();
      groups[1].name.set("tea");
      eggs.price.set(3);
      flushSync();
      expect({ held, after: shown(), failures: container.querySelector("b")?.textContent }).toEqual({
        held: ["milk 1", "eggs 2", "tea 1"],
        after: ["milk 1", "eggs 3", "tea 1"],
        failures: "1",
      });
    } finally {
      unmount(container);
      container.remove();
    }
  });
});

describe("a list of unkeyed rows whose callback hands back the element it kept for each item", () => {
  test("keeps its rows through the next refetch", () => {
    const host = { reBuild() {}, name: "Table" };
    const tick = new State(0);
    const kept = new Map<number, JSX.Element>();
    const builder = (item: Item) => {
      tick.get();
      let vnode = kept.get(item.id);
      if (vnode === undefined) kept.set(item.id, (vnode = <li>{item.title}</li>));
      return vnode;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    const rows = (engine as unknown as Engine).byIndex?.slice();
    tick.set(1);
    engine.build({ each, builder }, host, undefined);
    engine.build({ each: each.map((item) => ({ ...item })), builder }, host, undefined);
    expect((engine as unknown as Engine).byIndex?.every((row, i) => row === rows?.[i])).toBe(true);
  });
});

describe("an item whose reads throw, a revoked Proxy", () => {
  test("gets a row that waits as any row that threw: the same array again throws nothing", async () => {
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item) => <li>{item.title}</li>;
    const engine = new ListEngine<Item>();
    const a = { id: 1, title: "a" };
    engine.build({ each: [a], builder }, host, undefined);
    const { proxy, revoke } = Proxy.revocable({ id: 2, title: "b" }, {});
    revoke();
    const each = [a, proxy];
    // Read to pair the arrays and by its callback, it throws from two places: the second is reported.
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    let node: Node;
    try {
      expect(() => engine.build({ each, builder }, host, undefined)).toThrow(TypeError);
      node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    expect({ shown: node.rows.map((row) => row.item), reported: reported.length }).toEqual({ shown: [a], reported: 1 });
  });
});

describe("a row that threw having read no signal", () => {
  test("runs again for another object only, not for the same object in a new array", () => {
    const host = { reBuild() {}, name: "Table" };
    let broken = true;
    const builder = (item: Item) => {
      if (item.id === 2 && broken) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each: [a], builder }, host, undefined);
    expect(() => engine.build({ each: [a, b], builder }, host, undefined)).toThrow("boom");
    broken = false;
    const shown = (each: Item[]) =>
      (engine.build({ each, builder }, host, undefined) as unknown as Node).rows.map((row) => row.item);
    expect([shown([a, b]), shown([b, a])]).toEqual([[a], [a]]);
    const fresh = { ...b };
    expect(shown([a, fresh])).toEqual([a, fresh]);
  });
});

describe("a list inside a row whose pass threw, under a list handed a new array on every render", () => {
  test("draws the rows it held back on the next render of its owner", () => {
    type Product = { name: string };
    type Group = { name: string; products: Product[] };
    const currency = new State("EUR");
    const p1 = { name: "p1" };
    const p2 = { name: "p2" };
    const groups: Group[] = [{ name: "food", products: [p1, p2] }];
    let failures = 0;
    class Shop extends Component {
      @state tick = 0;
      @catchError caught(): boolean {
        failures++;
        this.tick++;
        return failures < 20;
      }
      product(product: Product) {
        const shown = currency.get();
        if (product === p2 && shown === "USD") throw new Error("p2");
        return (
          <li key={product.name}>
            {product.name} {shown}
          </li>
        );
      }
      group(group: Group) {
        return <ul key={group.name}>{list(group.products, this.product)}</ul>;
      }
      everyGroup(): boolean {
        return true;
      }
      render() {
        return (
          <div>
            <b>{this.tick}</b>
            {list(groups.filter(this.everyGroup), this.group)}
          </div>
        );
      }
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    try {
      bootstrap(<Shop />, container);
      currency.set("USD");
      flushSync();
      const shown = Array.from(container.querySelectorAll("li"), (li) => li.textContent);
      expect({ failures, shown }).toEqual({ failures: 1, shown: ["p1 USD", "p2 EUR"] });
    } finally {
      unmount(container);
      container.remove();
    }
  });
});

describe("a pass whose later error cannot be read, a revoked Proxy thrown", () => {
  test("goes on, holds the pass, and reports it", async () => {
    const host = { reBuild() {}, name: "Table" };
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const builder = (item: Item): JSX.Element => {
      if (item.id === 2) throw new Error("first");
      if (item.id === 3) throw proxy;
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [{ id: 1, title: "a" }], builder }, host, undefined);
    const fetched = [1, 2, 3, 4].map((id) => ({ id, title: String(id) }));
    let reported = 0;
    const report = (event: ErrorEvent) => {
      reported += event.error === proxy ? 1 : 0;
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      expect(() => engine.build({ each: fetched, builder }, host, undefined)).toThrow("first");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    const held = ((engine as unknown as Engine).byIndex as (Row | undefined)[]).map((row) => row?.item);
    expect({ held, reported }).toEqual({ held: fetched, reported: 1 });
  });
});

describe("a pass in which later errors come from another realm", () => {
  test("tells them alike as it does its own", async () => {
    const host = { reBuild() {}, name: "Table" };
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    const Foreign = (frame.contentWindow as unknown as { TypeError: TypeErrorConstructor }).TypeError;
    const later = new Foreign("later");
    const alike = new Foreign("later");
    alike.stack = later.stack;
    const thrown = [new Error("first"), later, alike];
    const builder = (item: Item): JSX.Element => {
      throw thrown[item.id - 1];
    };
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      const items = [1, 2, 3].map((id) => ({ id, title: String(id) }));
      expect(() => new ListEngine<Item>().build({ each: items, builder }, host, undefined)).toThrow("first");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
      frame.remove();
    }
    expect(reported).toEqual([later]);
  });
});

describe("a callback that hands back one element for two rows", () => {
  test("is reported, RMD002", () => {
    const host = { reBuild() {}, name: "OneElement" };
    const separator = <li class="sep" />;
    const builder = (): JSX.Element => separator;
    const records: string[] = [];
    const collector = globalThis.__RAMONDA_DIAGNOSTICS__;
    globalThis.__RAMONDA_DIAGNOSTICS__ = (record) => {
      records.push(record.code);
    };
    try {
      new ListEngine<Item>().build(
        {
          each: [
            { id: 1, title: "a" },
            { id: 2, title: "b" },
          ],
          builder,
        },
        host,
        undefined,
      );
    } finally {
      globalThis.__RAMONDA_DIAGNOSTICS__ = collector;
    }
    expect(records).toContain("RMD002");
  });
});

describe("a new row whose key could not be written", () => {
  test("is no row, so a list whose every other row is keyed stays so", () => {
    const host = { reBuild() {}, name: "Table" };
    let reads = 0;
    const builder = (item: Item) => {
      if (item.id !== 3) return <li key={item.id}>{item.id}</li>;
      const vnode = <li>{item.id}</li>;
      Object.freeze((vnode as unknown as { attributes: object }).attributes);
      return vnode;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    expect(() => engine.build({ each: [...each, { id: 3, title: "c" }], builder }, host, undefined)).toThrow(TypeError);
    const counted = (id: number) =>
      Object.defineProperty({ id }, "title", {
        enumerable: true,
        get() {
          reads++;
          return String(id);
        },
      }) as Item;
    engine.build({ each: [counted(1), counted(2)], builder }, host, undefined);
    // The callback reads no title; the pairing would.
    expect(reads).toBe(0);
  });
});

describe("a callback whose rebuilt row hands back the element a clean row shows", () => {
  test("is reported, RMD002", () => {
    const host = { reBuild() {}, name: "KeptElement" };
    const moved = new State(0);
    const kept = <li class="kept" />;
    const builder = (item: Item): JSX.Element => {
      if (item.id === 2) moved.get();
      return item.id === 1 || moved.get() > 0 ? kept : <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    moved.set(1);
    const records: string[] = [];
    const collector = globalThis.__RAMONDA_DIAGNOSTICS__;
    globalThis.__RAMONDA_DIAGNOSTICS__ = (record) => {
      records.push(record.code);
    };
    try {
      engine.build({ each, builder }, host, undefined);
    } finally {
      globalThis.__RAMONDA_DIAGNOSTICS__ = collector;
    }
    expect(records).toContain("RMD002");
  });
});

describe("a pass that rebuilds a row and hands back no element a list keyed", () => {
  test("walks no row for the one-element check", () => {
    const host = { reBuild() {}, name: "Table" };
    const moved = new State(0);
    const builder = (item: Item) => {
      if (item.id === 2) moved.get();
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, title: String(i + 1) }));
    engine.build({ each, builder }, host, undefined);
    moved.set(1);
    const has = vi.spyOn(Set.prototype, "has");
    const add = vi.spyOn(Set.prototype, "add");
    try {
      engine.build({ each, builder }, host, undefined);
      // A Set is touched only by what the pass needs for its one rebuilt row, never once a row.
      expect(has.mock.calls.length + add.mock.calls.length).toBeLessThan(10);
    } finally {
      has.mockRestore();
      add.mockRestore();
    }
  });
});

describe("a pass whose one-element diagnostic throws, as a test's collector may", () => {
  test("throws it once the list holds the pass", () => {
    const host = { reBuild() {}, name: "OneElementThrows" };
    const kept = <li class="kept" />;
    const builder = (): JSX.Element => kept;
    const engine = new ListEngine<Item>();
    engine.build({ each: [{ id: 1, title: "a" }], builder }, host, undefined);
    const fetched = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const collector = globalThis.__RAMONDA_DIAGNOSTICS__;
    globalThis.__RAMONDA_DIAGNOSTICS__ = (record) => {
      if (record.code === "RMD002") throw new Error("collector");
    };
    try {
      expect(() => engine.build({ each: fetched, builder }, host, undefined)).toThrow("collector");
    } finally {
      globalThis.__RAMONDA_DIAGNOSTICS__ = collector;
    }
    const held = ((engine as unknown as Engine).byIndex as (Row | undefined)[]).map((row) => row?.item);
    expect(held).toEqual(fetched);
  });
});

describe("a row a pass that threw built again, which throws on the next pass", () => {
  test("is held showing what the page showed, not what the pass that threw built", () => {
    const host = { reBuild() {}, name: "Table" };
    const [first, second] = [new State(0), new State(0)];
    const builder = (item: Item) => {
      const value = (item.id === 1 ? first : second).get();
      if (item.id === 1 && value === 2) throw new Error("a");
      if (item.id === 2 && value === 1) throw new Error("b");
      return <li>{`${item.title}:${value}`}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const shown = (engine.build({ each, builder }, host, undefined) as unknown as Node).vnodes;
    first.set(1);
    second.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("b");
    first.set(2);
    second.set(0);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("a");
    const node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    // `a` shows the element the page showed; `b`, which ran again, a new one.
    expect({ a: node.vnodes[0] === shown[0], b: node.vnodes[1] === shown[1], count: node.vnodes.length }).toEqual({
      a: true,
      b: false,
      count: 2,
    });
  });
});

describe("a row a pass that threw emptied", () => {
  test("runs again, and shows what its callback produces then", () => {
    const host = { reBuild() {}, name: "Table" };
    const [first, second] = [new State(0), new State(0)];
    const builder = (item: Item) => {
      const value = (item.id === 1 ? first : second).get();
      if (item.id === 1 && value === 2) throw new Error("a");
      if (item.id === 2 && value === 1) throw new Error("b");
      return item.id === 1 && value === 1 ? (null as unknown as JSX.Element) : <li>{`${item.title}:${value}`}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    first.set(1);
    second.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("b");
    second.set(0);
    const node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    expect(node.rows.map((row) => (row.item as Item).id)).toEqual([2]);
  });

  test("throwing on the next pass, is held showing what the page showed", () => {
    const host = { reBuild() {}, name: "Table" };
    const [first, second] = [new State(0), new State(0)];
    const builder = (item: Item) => {
      const value = (item.id === 1 ? first : second).get();
      if (item.id === 1 && value === 2) throw new Error("a");
      if (item.id === 2 && value === 1) throw new Error("b");
      return item.id === 1 && value === 1 ? (null as unknown as JSX.Element) : <li>{`${item.title}:${value}`}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const shown = (engine.build({ each, builder }, host, undefined) as unknown as Node).vnodes;
    first.set(1);
    second.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("b");
    first.set(2);
    second.set(0);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("a");
    const node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    expect({ a: node.vnodes[0] === shown[0], count: node.vnodes.length }).toEqual({ a: true, count: 2 });
  });
});

describe("a row that threw, let go", () => {
  const setUp = () => {
    const host = { reBuild() {}, name: "Table" };
    const broken = new State(false);
    const builder = (item: Item) => {
      if (item.id === 2 && broken.get()) throw new Error("b");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const row = (engine.build({ each, builder }, host, undefined) as unknown as Node).rows[1] as {
      settled?: unknown;
    };
    broken.set(true);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("b");
    expect(row.settled).not.toBe(undefined);
    return { engine, each, builder, host, row };
  };

  test("when its item leaves, keeps nothing it read", () => {
    const { engine, each, builder, host, row } = setUp();
    engine.build({ each: [each[0]], builder }, host, undefined);
    expect(row.settled).toBe(undefined);
  });

  test("when the list goes, keeps nothing it read", () => {
    const { engine, row } = setUp();
    engine.dispose();
    expect(row.settled).toBe(undefined);
  });
});

describe("an array that throws when read in the middle of a pass", () => {
  /** An array whose reads throw once `gone` — a revoked proxy — and that gives up after 100, so a loop ends. */
  const goneAfter = (items: Item[]) => {
    const state = { gone: false, reads: 0 };
    const each = new Proxy(items, {
      get(target, key, receiver) {
        if (!state.gone) return Reflect.get(target, key, receiver);
        if (++state.reads > 100) return key === "length" ? 0 : undefined;
        throw new TypeError("revoked");
      },
    });
    return { each, state };
  };
  const host = { reBuild() {}, name: "Table" };

  test("ends the pass, which throws what the array threw, once", () => {
    const { each, state } = goneAfter([
      { id: 1, title: "a" },
      { id: 2, title: "b" },
      { id: 3, title: "c" },
    ]);
    const builder = (item: Item) => {
      if (item.id === 1) state.gone = true;
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [{ id: 9, title: "z" }], builder }, host, undefined);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("revoked");
    expect(state.reads).toBe(1);
  });

  test("handed over again once it throws, after a row changed, throws again and never shows the old rows as drawn", () => {
    const { each, state } = goneAfter([
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ]);
    const value = new State(0);
    const builder = (item: Item) => <li>{`${item.title}:${value.get()}`}</li>;
    const engine = new ListEngine<Item>();
    engine.build({ each, builder }, host, undefined);
    state.gone = true;
    value.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("revoked");
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("revoked");
  });

  test("ended before its first row, as by a length that throws, opens the row above as a cut there does", () => {
    const opened = (each: unknown) => {
      // The row of an outer list this one is built in.
      const above = { dirtyBelow: false, engine: { anyDirty: false, parent: undefined } };
      const engine = new ListEngine<Item>();
      engine.build({ each: [{ id: 1, title: "a" }], builder: (item: Item) => <li>{item.title}</li> }, host, undefined);
      enclosingRow.current = above as unknown as typeof enclosingRow.current;
      try {
        expect(() =>
          engine.build({ each: each as Item[], builder: (item: Item) => <li>{item.title}</li> }, host, undefined),
        ).toThrow();
      } finally {
        enclosingRow.current = undefined;
      }
      return { row: above.dirtyBelow, list: above.engine.anyDirty };
    };
    const throwsAt = (key: string) =>
      new Proxy([{ id: 1, title: "a" }], {
        get(target, read, receiver) {
          if (read === key) throw new TypeError("revoked");
          return Reflect.get(target, read, receiver);
        },
      });
    expect([opened(throwsAt("0")), opened(throwsAt("length")), opened({ length: Number.POSITIVE_INFINITY })]).toEqual([
      { row: true, list: true },
      { row: true, list: true },
      { row: true, list: true },
    ]);
  });

  test("a new one keeps the rows it did not reach: they listen, and the next array finds them", () => {
    let rebuilds = 0;
    const counting = { reBuild: () => rebuilds++, name: "Table" };
    const value = new State(0);
    const items = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
      { id: 3, title: "c" },
    ];
    const builder = (item: Item) => <li>{`${item.title}:${value.get()}`}</li>;
    // A new array of the same items, whose reads from position 1 on throw.
    const each = new Proxy([...items], {
      get(target, key, receiver) {
        if (key === "1" || key === "2") throw new TypeError("revoked");
        return Reflect.get(target, key, receiver);
      },
    });
    const engine = new ListEngine<Item>();
    const shown = (engine.build({ each: items, builder }, counting, undefined) as unknown as Node).rows;
    expect(() => engine.build({ each, builder }, counting, undefined)).toThrow("revoked");
    // The page still shows b and c: they hear what they read.
    value.set(1);
    expect(rebuilds).toBeGreaterThan(0);
    const node = engine.build({ each: [...items], builder }, counting, undefined) as unknown as Node;
    expect(node.rows.map((row, k) => row === shown[k])).toEqual([true, true, true]);
  });

  test("a new one is not held: the next array, a refetch, is paired with the one before it", () => {
    const builder = (item: Item) => <li>{item.title}</li>;
    const engine = new ListEngine<Item>();
    const shown = (
      engine.build(
        {
          each: [
            { id: 1, title: "a" },
            { id: 2, title: "b" },
          ],
          builder,
        },
        host,
        undefined,
      ) as unknown as Node
    ).rows;
    const each = new Proxy([{ id: 1, title: "a" }], {
      get(target, key, receiver) {
        if (key === "0" || key === "1") throw new TypeError("revoked");
        return Reflect.get(target, key, receiver);
      },
    });
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("revoked");
    const refetched = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const node = engine.build({ each: refetched, builder }, host, undefined) as unknown as Node;
    expect(node.rows.map((row, k) => row === shown[k])).toEqual([true, true]);
  });

  test("with a new callback, leaves the rows it did not reach to that callback on the next pass", () => {
    const items = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const first = (item: Item) => <li>{`1:${item.title}`}</li>;
    const second = (item: Item) => <li>{`2:${item.title}`}</li>;
    const engine = new ListEngine<Item>();
    const before = (engine.build({ each: items, builder: first }, host, undefined) as unknown as Node).vnodes;
    // The same items, in an array whose read of position 1 throws.
    const each = new Proxy([...items], {
      get(target, key, receiver) {
        if (key === "1") throw new TypeError("revoked");
        return Reflect.get(target, key, receiver);
      },
    });
    expect(() => engine.build({ each, builder: second }, host, undefined)).toThrow("revoked");
    const node = engine.build({ each: [...items], builder: second }, host, undefined) as unknown as Node;
    // Each row built again by the callback it is given now: none shows what the first one built.
    expect(node.vnodes.map((vnode, k) => vnode === before[k])).toEqual([false, false]);
  });

  test("a new one that reached an item held twice keeps the row of its second place", () => {
    const builder = (item: Item) => <li>{item.title}</li>;
    const a = { id: 1, title: "a" };
    const engine = new ListEngine<Item>();
    const shown = (engine.build({ each: [a, a], builder }, host, undefined) as unknown as Node).rows;
    const each = new Proxy([a, a], {
      get(target, key, receiver) {
        if (key === "1") throw new TypeError("revoked");
        return Reflect.get(target, key, receiver);
      },
    });
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("revoked");
    engine.build({ each: [a, a], builder }, host, undefined);
    // Moved apart: the second is found by the item, as its second occurrence.
    const node = engine.build({ each: [a, { id: 2, title: "x" }, a], builder }, host, undefined) as unknown as Node;
    expect([node.rows[0] === shown[0], node.rows[2] === shown[1]]).toEqual([true, true]);
  });

  test("the same one, cut before its first row, leaves a keyed list keyed", () => {
    const value = new State(0);
    let reads = 0;
    const builder = (item: Item) => <li key={item.id}>{`${item.title}:${value.get()}`}</li>;
    // Read at position 0 once by the first pass, then by the next one's check that it is the same array, and
    // then by its first row: that third read throws.
    let atZero = 0;
    const each = new Proxy(
      [
        { id: 1, title: "a" },
        { id: 2, title: "b" },
      ],
      {
        get(target, key, receiver) {
          if (key === "0" && ++atZero === 3) throw new TypeError("revoked");
          return Reflect.get(target, key, receiver);
        },
      },
    );
    const engine = new ListEngine<Item>();
    engine.build({ each, builder }, host, undefined);
    value.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("revoked");
    const counted = (id: number) =>
      Object.defineProperty({ id }, "title", {
        enumerable: true,
        get() {
          reads++;
          return String(id);
        },
      }) as Item;
    engine.build({ each: [counted(1), counted(2)], builder }, host, undefined);
    // The callback reads the titles, once a row; the pairing would read them more.
    expect(reads).toBeLessThanOrEqual(2);
  });

  test("then the last array again, lets go of the rows it built for items of the new one", () => {
    const value = new State(0);
    // Keyed: the list pairs no refetch, so the array is read only by the pass.
    const builder = (item: Item) => <li key={item.id}>{`${item.title}:${item.id === 3 ? value.get() : 0}`}</li>;
    const shown = [
      { id: 1, title: "x" },
      { id: 2, title: "y" },
    ];
    const engine = new ListEngine<Item>();
    engine.build({ each: shown, builder }, host, undefined);
    // A new array whose first item is new, and whose read of position 1 throws.
    const each = new Proxy([{ id: 3, title: "z" }, shown[1]], {
      get(target, key, receiver) {
        if (key === "1") throw new TypeError("revoked");
        return Reflect.get(target, key, receiver);
      },
    });
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("revoked");
    expect(listening(value)).toBe(1);
    engine.build({ each: shown, builder }, host, undefined);
    // The row of the item neither array the list shows holds: no longer listening.
    expect(listening(value)).toBe(0);
  });

  test("a row that threw after it went is placed with the item the pass read", async () => {
    const { each, state } = goneAfter([
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ]);
    const read = new State(0);
    const builder = (item: Item) => {
      read.get();
      if (item.id === 1) {
        state.gone = true;
        throw new Error("row");
      }
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [{ id: 9, title: "z" }], builder }, host, undefined);
    // The array's own error comes after the row's: it is reported.
    const reported: unknown[] = [];
    const report = (event: ErrorEvent) => {
      reported.push((event.error as Error).message);
      event.preventDefault();
    };
    window.addEventListener("error", report);
    try {
      expect(() => engine.build({ each, builder }, host, undefined)).toThrow("row");
    } finally {
      await Promise.resolve();
      window.removeEventListener("error", report);
    }
    engine.dispose();
    expect({ reported, listening: listening(read) }).toEqual({ reported: ["revoked"], listening: 0 });
  });
});

describe("a value that is not an array, handed over as one", () => {
  test("has no rows, as on main", () => {
    const host = { reBuild() {}, name: "Table" };
    let reads = 0;
    // Its length is undefined, and becomes 0 after 100 reads, so a pass that never stops ends.
    const each = {
      get length() {
        return ++reads > 100 ? 0 : undefined;
      },
    } as unknown as Item[];
    let built = 0;
    const builder = (item: Item) => {
      built++;
      return <li>{String(item)}</li>;
    };
    const node = new ListEngine<Item>().build({ each, builder }, host, undefined) as unknown as Node;
    expect({ built, rows: node.vnodes.length }).toEqual({ built: 0, rows: 0 });
  });
});

describe("an element copied from one the list keyed, with a key of the callback's own", () => {
  test("keeps that key", () => {
    const host = { reBuild() {}, name: "Table" };
    const kept = new Map<number, JSX.Element>();
    const copy = new State(false);
    const builder = (item: Item) => {
      if (!kept.has(item.id)) kept.set(item.id, <li>{item.title}</li>);
      const element = kept.get(item.id) as unknown as { attributes: Record<string, unknown> };
      if (!copy.get()) return element as unknown as JSX.Element;
      return { ...element, attributes: { ...element.attributes, key: `own-${item.id}` } } as unknown as JSX.Element;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    copy.set(true);
    const node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    const keys = node.vnodes.map((vnode) => (vnode as unknown as { attributes: { key: unknown } }).attributes.key);
    expect(keys).toEqual(["own-1", "own-2"]);
  });
});

describe("copies with keys of their own, one held showing what the page showed after two passes that threw", () => {
  test("count as keyed, and the next refetch skips the pairing", () => {
    const host = { reBuild() {}, name: "Table" };
    const [first, second, copy] = [new State(0), new State(0), new State(false)];
    const kept = new Map<number, JSX.Element>();
    let reads = 0;
    const builder = (item: Item) => {
      const value = (item.id === 1 ? first : second).get();
      if (item.id === 1 && value === 2) throw new Error("a");
      if (item.id === 2 && value === 1) throw new Error("b");
      if (!kept.has(item.id)) kept.set(item.id, <li>{item.id}</li>);
      const element = kept.get(item.id) as unknown as { attributes: Record<string, unknown> };
      if (!copy.get()) return element as unknown as JSX.Element;
      return {
        ...element,
        attributes: { ...element.attributes, key: `own-${item.id}-${value}` },
      } as unknown as JSX.Element;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    copy.set(true);
    engine.build({ each, builder }, host, undefined);
    first.set(1);
    second.set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("b");
    first.set(2);
    second.set(0);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("a");
    first.set(0);
    const counted = (id: number) =>
      Object.defineProperty({ id }, "title", {
        enumerable: true,
        get() {
          reads++;
          return String(id);
        },
      }) as Item;
    engine.build({ each: [counted(1), counted(2)], builder }, host, undefined);
    // The callback reads no title; the pairing would.
    expect(reads).toBe(0);
  });
});

describe("a frozen element a callback keeps and hands back", () => {
  test("is keyed by the list, pass after pass, and counts as no key of the callback's", () => {
    const host = { reBuild() {}, name: "Table" };
    const value = new State(0);
    const kept = new Map<number, JSX.Element>();
    let reads = 0;
    const builder = (item: Item) => {
      value.get();
      if (!kept.has(item.id)) kept.set(item.id, Object.freeze(<li>{item.id}</li>));
      return kept.get(item.id) as JSX.Element;
    };
    const engine = new ListEngine<Item>();
    const each = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    engine.build({ each, builder }, host, undefined);
    value.set(1);
    const node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    expect(node.vnodes).toHaveLength(2);
    const counted = (id: number) =>
      Object.defineProperty({ id }, "title", {
        enumerable: true,
        get() {
          reads++;
          return String(id);
        },
      }) as Item;
    engine.build({ each: [counted(1), counted(2)], builder }, host, undefined);
    // Rows that carry no key of their own are paired, and the pairing reads the titles.
    expect(reads).toBeGreaterThan(0);
  });
});

describe("a value with a length that is not iterable, holding an object that carries another's identity", () => {
  test("refetched as another such value of new objects, keeps its rows", () => {
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item) => <li>{item.title}</li>;
    const engine = new ListEngine<Item>();
    const like = (items: Item[]) => ({ ...items, length: items.length }) as unknown as Item[];
    const shown = (
      engine.build(
        {
          each: like([
            { id: 1, title: "a" },
            { id: 2, title: "b" },
          ]),
          builder,
        },
        host,
        undefined,
      ) as unknown as Node
    ).rows;
    const refetched = like([
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ]);
    const node = engine.build({ each: refetched, builder }, host, undefined) as unknown as Node;
    expect(node.rows.map((row, k) => row === shown[k])).toEqual([true, true]);
  });

  test("is read by index throughout", () => {
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item) => <li>{item.title}</li>;
    const engine = new ListEngine<Item>();
    const x = { id: 1, title: "x" };
    engine.build({ each: [x, { id: 2, title: "y" }], builder }, host, undefined);
    const copy = { id: 1, title: "x'" };
    stampIdentity(copy, identityOf(x) as string);
    const each = { 0: x, 1: copy, length: 2 } as unknown as Item[];
    const node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    expect(node.vnodes).toHaveLength(2);
  });

  test("whose length is no count of rows has the rows its reads find", () => {
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item) => <li>{item.title}</li>;
    const x = { id: 1, title: "x" };
    const y = { id: 2, title: "y" };
    const count = (length: unknown) =>
      (
        new ListEngine<Item>().build(
          { each: { 0: x, 1: y, length } as unknown as Item[], builder },
          host,
          undefined,
        ) as unknown as Node
      ).vnodes.length;
    // Read while the index is below the length, as `for` reads an array.
    expect([count(-1), count(1.5), count(Number.NaN)]).toEqual([0, 2, 0]);
  });

  test("whose length no array can have throws, as building an array of it does", () => {
    const host = { reBuild() {}, name: "Table" };
    const builder = () => <li />;
    const build = (length: number) => {
      let reads = 0;
      // Fails after a thousand reads of a position, rather than reading for ever.
      const each = new Proxy({ length } as unknown as Item[], {
        get(target, key, receiver) {
          if (key !== "length" && typeof key === "string" && ++reads > 1000) throw new Error("read for ever");
          return Reflect.get(target, key, receiver);
        },
      });
      return () => new ListEngine<Item>().build({ each, builder }, host, undefined);
    };
    expect(build(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(build(2 ** 32)).toThrow(RangeError);
  });

  test("whose length is no count of rows is paired, as the new value and as the last", () => {
    const host = { reBuild() {}, name: "Table" };
    const builder = (item: Item) => <li>{item.title}</li>;
    const engine = new ListEngine<Item>();
    const fresh = () => ({ 0: { id: 1, title: "x" }, 1: { id: 2, title: "y" } });
    const rows = (each: unknown) =>
      (engine.build({ each: each as Item[], builder }, host, undefined) as unknown as Node).vnodes.length;
    // A refetch handed over with a fractional length, and one after a value with a negative length.
    expect([rows(Object.values(fresh())), rows({ ...fresh(), length: 1.5 }), rows({ length: -1 })]).toEqual([2, 2, 0]);
    expect(rows(Object.values(fresh()))).toBe(2);
  });
});

describe("a row whose callback throws through a compute", () => {
  test("runs again once what the compute read moves", () => {
    type Row = { title: string };
    class Table extends Component {
      rows: Row[] = [{ title: "a" }];
      @state mode = 0;
      @state ready = false;
      @compute get price(): string {
        if (this.mode === 1 && !this.ready) throw new Error("not ready");
        return `m${this.mode}`;
      }
      @catchError caught(): boolean {
        return true;
      }
      row(row: Row) {
        return <li>{`${row.title}:${this.price}`}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    let table: Table | undefined;
    class Held extends Table {
      constructor(...args: ConstructorParameters<typeof Table>) {
        super(...args);
        table = this;
      }
    }
    bootstrap(<Held />, container);
    const shown = () => Array.from(container.querySelectorAll("li"), (li) => li.textContent);
    try {
      (table as Table).mode = 1;
      flushSync();
      (table as Table).ready = true;
      flushSync();
      expect(shown()).toEqual(["a:m1"]);
    } finally {
      unmount(container);
      container.remove();
    }
  });
});

describe("a row only reopened in a pass that threw", () => {
  test("is reopened on the next pass, and its callback does not run again", () => {
    type Row = { id: number };
    const label = new State("a");
    const broken = new State(false);
    const held: { page?: Page; ran: number } = { ran: 0 };
    class Page extends Component {
      @state rows: Row[] = [{ id: 1 }, { id: 2 }];
      @state other = 0;
      inner: Row[] = [{ id: 10 }];
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        held.page = this;
      }
      cell() {
        return <i>{label.get()}</i>;
      }
      row(row: Row) {
        if (row.id === 1) {
          held.ran++;
          return <li>{list(this.inner, this.cell)}</li>;
        }
        if (broken.get()) throw new Error("row 2");
        return <li>b</li>;
      }
      render() {
        return (
          <div>
            <b>{this.other}</b>
            <ul>{list(this.rows, this.row)}</ul>
          </div>
        );
      }
      @catchError caught(): boolean {
        return true;
      }
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const flush = () => {
      try {
        flushSync();
      } catch {
        // What the owner's boundary did not take.
      }
    };
    try {
      bootstrap(<Page />, container);
      flush();
      // Row 1's inner list moves, and row 2 throws, in one pass.
      label.set("b");
      broken.set(true);
      flush();
      const ran = held.ran;
      // The owner renders for another reason: row 1 has nothing new of its own to read.
      (held.page as Page).other++;
      flush();
      expect({ ran: held.ran - ran, cell: container.querySelector("i")?.textContent }).toEqual({ ran: 0, cell: "b" });
    } finally {
      unmount(container);
      container.remove();
    }
  });
});
