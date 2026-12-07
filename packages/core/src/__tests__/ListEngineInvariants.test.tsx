import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { ListEngine } from "../helpers/listEngine";
import { State } from "../reactivity/State";
import { identityOf, stampIdentity } from "../helpers/itemIdentity";
import { Component, bootstrap, catchError, list, state, unmount } from "../index";
import { flushSync } from "../testing";

/**
 * What a list holds after every pass that finished, whatever came before it: edits, copies, an item held
 * twice, a pass whose callback threw, a pass that threw after a callback finished, the same array handed back,
 * no array at all, a row whose signal moved, and a row callback that builds the same list again — which throws
 * (RMD066), and so is a pass that threw too.
 *
 * - It shows the array it was handed: a row for every item, in order.
 * - `ids` holds the items it shows, and nothing else.
 * - Every row it shows listens to what its callback read, once; nothing else listens — no row of an
 *   earlier pass, or of a pass that threw.
 * - Rows without a key of their own have keys no two of them share.
 *
 * After a pass that threw, the rows of the last pass that finished — the ones the page shows — each hold the
 * item they show and listen to what it read, and no item outside the arrays handed since is listened to. A
 * list disposed from a row callback leaves nothing listening once its pass ends.
 *
 * Seeded, so a failure names the seed and the step that broke it.
 */
interface Item {
  readonly id: number;
  readonly title: string;
}

interface Engine {
  ids: Map<Item, unknown>;
  byIndex: ({ item: Item; key?: string } | undefined)[] | undefined;
}

interface Node {
  vnodes: unknown[];
  rows: { item: unknown; key?: string }[];
}

const listening = (signal: State<number>) => {
  const held = signal as unknown as { _listener?: unknown; _listeners?: Map<unknown, unknown> };
  return held._listeners?.size ?? (held._listener === undefined ? 0 : 1);
};

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/** One run: what broke first, or `undefined`. */
function run(seed: number): string | undefined {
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
      engine.build({ each: inner, builder }, host, undefined);
    }
    if (item === boom) throw new Error("boom");
    if (item === doom) {
      doom = undefined;
      disposed = true;
      engine.dispose();
    }
    const vnode = keyed ? <li key={item.id}>{item.title}</li> : <li>{item.title}</li>;
    if (item === late) Object.freeze((vnode as unknown as { attributes: object }).attributes);
    return vnode;
  };
  let lastInner: Item[] | undefined;
  let last: Node | undefined;
  let lastShown: Item[] = [];
  /** The array of the last pass that finished, and the one a pass threw on since. */
  let lastEach: Item[] | undefined;
  let threwOn: Item[] | undefined;
  /** The items of every array a pass threw on since the last that finished. */
  const tried = new Set<Item>();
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
    try {
      node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    } catch {
      // Checked below against the last pass that finished.
    }
    boom = undefined;
    late = undefined;
    doom = undefined;
    nest = undefined;

    if (disposed) {
      const heard = [shared, ...own.values()].filter((signal) => listening(signal) > 0).length;
      return heard === 0 ? undefined : `${where}: disposed, and ${heard} signals still listened to`;
    }
    const items = node?.rows.map((row) => row.item);
    const hadRows =
      node !== undefined &&
      each === threwOn &&
      (items as Item[]).length === lastShown.length &&
      (items as Item[]).every((item, i) => item === lastShown[i]);
    if (node === undefined || (hadRows && each !== lastEach)) {
      // Threw, or handed the array it threw on again: the rows it had, drawn again while one of them was dirty.
      if (node === undefined) threwOn = each;
      else last = node;
      for (const item of shown) tried.add(item);
      if (last === undefined) continue;
      const rows = last.rows;
      if (rows.some((row, i) => row.item !== lastShown[i]))
        return `${where}: threw, and a shown row holds another item`;
      if (listening(shared) < new Set(rows).size) return `${where}: threw, and a shown row stopped listening`;
      for (const [item, signal] of own) {
        const showing = new Set(rows.filter((row) => row.item === item)).size;
        if (listening(signal) < showing) return `${where}: threw, and item ${item.id}'s row stopped listening`;
        if (showing === 0 && !tried.has(item) && listening(signal) > 0) {
          return `${where}: threw, and item ${item.id}, in no array since, is listened to`;
        }
      }
      continue;
    }
    if (node === last && each !== lastEach) return `${where}: shows the rows it had for another array`;
    last = node;
    lastShown = shown;
    lastEach = each;
    threwOn = undefined;
    tried.clear();

    const maps = engine as unknown as Engine;
    const rowItems = items as Item[];
    if (rowItems.length !== shown.length || rowItems.some((item, i) => item !== shown[i])) {
      return `${where}: shows ${rowItems.length} rows for ${shown.length} items`;
    }
    const held = new Set(maps.ids.keys());
    if (held.size !== new Set(shown).size || shown.some((item) => !held.has(item))) {
      return `${where}: ids holds ${held.size} items for ${new Set(shown).size}`;
    }
    const rows = new Set(node.rows);
    if (listening(shared) !== rows.size) return `${where}: ${listening(shared)} rows listen, ${rows.size} shown`;
    for (const [item, signal] of own) {
      const expected = new Set(node.rows.filter((row) => row.item === item)).size;
      if (listening(signal) !== expected) {
        return `${where}: item ${item.id} has ${listening(signal)} listening for ${expected} rows`;
      }
    }
    if (!keyed) {
      const keys = node.rows.map((row) => row.key);
      if (new Set(keys).size !== keys.length) return `${where}: two rows share a key`;
    }
  }
  return undefined;
}

describe("a list after every pass that finished", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  test("shows its array, holds its items, and only its rows listen", () => {
    const broken: string[] = [];
    for (let seed = 1; seed <= 2000 && broken.length < 5; seed++) {
      const found = run(seed);
      if (found !== undefined) broken.push(found);
    }
    expect(broken).toEqual([]);
  });
});

describe("a list after a pass that threw", () => {
  const host = { reBuild() {}, name: "Table" };
  const make = (id: number): Item => ({ id, title: `t${id}` });
  const items = (node: unknown) => (node as Node).rows.map((row) => row.item);

  test("handed the array it threw on again, shows the rows it had until what the row that threw read moves", () => {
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
    // As an owner rendering the list from its `@catchError` renders it: the pass would throw where it threw.
    const again = items(engine.build({ each, builder }, host, undefined));
    boom = undefined;
    fixed.set(1);
    expect({ again, moved: items(engine.build({ each, builder }, host, undefined)) }).toEqual({
      again: [a],
      moved: each,
    });
  });

  test("builds every row with the callback it threw on once what the row that threw read moves", () => {
    const [a, b, c] = [make(1), make(2), make(3)];
    const engine = new ListEngine<Item>();
    const each = [a, b, c];
    engine.build({ each, builder: (item: Item) => <li>a:{item.title}</li> }, host, undefined);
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
    built.length = 0;
    engine.build({ each, builder: next }, host, undefined);
    const again = [...built];
    boom = undefined;
    built.length = 0;
    fixed.set(1);
    engine.build({ each, builder: next }, host, undefined);
    expect({ again, built }).toEqual({ again: [], built: each });
  });

  test("leaves no row of it listening but the one that threw", () => {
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
    // `a`'s row, and `c`'s: what it read moving brings the next pass.
    expect(listening(signal)).toBe(2);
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
  test("is matched against the array the page shows, and keeps its rows", () => {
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
    // Shares no field with `x`, so nothing is carried from `x` onto it.
    expect(() => engine.build({ each: [n], builder }, host, undefined)).toThrow("boom");
    // `x` fetched again: an equal object, matched with `x` on the page, not with `n`.
    const node = engine.build({ each: [{ ...x }], builder }, host, undefined) as unknown as Node;
    expect(node.rows[0]).toBe(row);
  });
});

describe("a list after a pass over a new array threw", () => {
  test("takes the whole-list skip again once a pass over the array it had finishes", () => {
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
  test("gives the row back to the item the page shows in it", () => {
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
    // The page still shows `x` in it, so it holds `x`, and a change to `x` still reaches it.
    expect(row.item).toBe(x);
    expect(listening(signals.get(x) as State<number>)).toBe(1);
    // And `x` keeps it once `y` stands beside it.
    const node = engine.build({ each: [y, x], builder }, host, undefined) as unknown as Node;
    expect(node.rows[1]).toBe(row);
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

describe("a pass that throws before it builds a row", () => {
  test("marks no row of the pass before it", () => {
    const host = { reBuild() {}, name: "Table" };
    const [a, b] = [
      { id: 1, title: "a" },
      { id: 2, title: "b" },
    ];
    const built: Item[] = [];
    const builder = (item: Item) => {
      built.push(item);
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    // A refetch whose object throws as the list reads it, before any row is built.
    const unreadable = Object.defineProperty({ id: 1 }, "title", {
      enumerable: true,
      get() {
        throw new Error("unreadable");
      },
    }) as Item;
    expect(() => engine.build({ each: [unreadable], builder }, host, undefined)).toThrow("unreadable");
    built.length = 0;
    engine.build({ each, builder }, host, undefined);
    expect(built).toEqual([]);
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
    const host = { reBuild() {}, name: "Table" };
    const [a, c] = [
      { id: 1, title: "a" },
      { id: 3, title: "c" },
    ];
    const builder = (item: Item) => {
      if (item === c) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [a], builder }, host, undefined);
    expect(() => engine.build({ each: [a, c], builder }, host, undefined)).toThrow("boom");
    engine.build({ each: [a], builder }, host, undefined);
    const fields = engine as unknown as { thrown: unknown; waiting: unknown };
    expect([fields.thrown, fields.waiting]).toEqual([undefined, undefined]);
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
  test("throws the first error", () => {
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
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("first");
  });
});

describe("a row the page shows, whose read moved with a new array that threw", () => {
  test("is drawn on the next render, and then the list shows the rows it had", () => {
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
    // What the row that threw read moves: the array it threw on is built.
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
