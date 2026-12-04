import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { ListEngine } from "../helpers/listEngine";
import { State } from "../reactivity/State";
import { identityOf, stampIdentity } from "../helpers/itemIdentity";

/**
 * What a list holds after every pass that finished, whatever came before it: edits, copies, an item held
 * twice, a pass whose callback threw, the same array handed back, no array at all, a row whose signal
 * moved, and a pass of the same list run from inside a row callback over an array of its own.
 *
 * - It shows the array it was handed: a row for every item, in order.
 * - `ids` holds the items it shows, and nothing else.
 * - Every row it shows listens to what its callback read, once; nothing else listens — no row of an
 *   earlier pass, of a pass that threw, or of a pass that ran inside another.
 * - Rows without a key of their own have keys no two of them share.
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

/** Whether `row` — a scope, which listens under its own id — is among the signal's listeners. */
const hears = (signal: State<number>, row: unknown) => {
  const held = signal as unknown as { _listenerId?: unknown; _listeners?: Map<unknown, unknown> };
  const id = (row as { id: unknown }).id;
  return held._listeners?.has(id) ?? held._listenerId === id;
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
    return keyed ? <li key={item.id}>{item.title}</li> : <li>{item.title}</li>;
  };
  let lastInner: Item[] | undefined;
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
        // The array the last pass inside another was handed, handed again.
        if (lastInner !== undefined) each = lastInner;
      } else if (choice < 0.84) {
        shared.set(step);
      }
      // The same array again stays the same array: a retry after a throw, a render for another reason.
    }
    const shown = each ?? [];
    if (shown.length > 0 && next() < 0.2) boom = pick(shown);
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
      // Its callback has to run in this pass for the nested pass to happen.
      signalOf(nest.at).set(step + 1000);
    }

    let node: Node;
    try {
      node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    } catch {
      boom = undefined;
      nest = undefined;
      continue;
    }
    boom = undefined;
    nest = undefined;

    const maps = engine as unknown as Engine;
    const items = node.rows.map((row) => row.item);
    if (items.length !== shown.length || items.some((item, i) => item !== shown[i])) {
      return `${where}: shows ${items.length} rows for ${shown.length} items`;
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

  test("shows the array it threw on once it is handed back and builds", () => {
    const [a, b, c] = [make(1), make(2), make(3)];
    const engine = new ListEngine<Item>();
    let boom: Item | undefined = c;
    const builder = (item: Item) => {
      if (item === boom) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    engine.build({ each: [a], builder }, host, undefined);
    const each = [a, b, c];
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    boom = undefined;
    expect(items(engine.build({ each, builder }, host, undefined))).toEqual(each);
  });

  test("builds every row with the callback it threw on once that callback is handed back", () => {
    const [a, b, c] = [make(1), make(2), make(3)];
    const engine = new ListEngine<Item>();
    const each = [a, b, c];
    engine.build({ each, builder: (item: Item) => <li>a:{item.title}</li> }, host, undefined);
    let boom: Item | undefined = b;
    const built: Item[] = [];
    const next = (item: Item) => {
      built.push(item);
      if (item === boom) throw new Error("boom");
      return <li>b:{item.title}</li>;
    };
    expect(() => engine.build({ each, builder: next }, host, undefined)).toThrow("boom");
    boom = undefined;
    built.length = 0;
    engine.build({ each, builder: next }, host, undefined);
    expect(built).toEqual(each);
  });

  test("leaves no row of it listening", () => {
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
    expect(listening(signal)).toBe(1);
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
  test("settles, and runs the row again once what it read moves", () => {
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
    boom = undefined;
    // Nothing moved: the list settles where it was, and no callback runs.
    built.length = 0;
    engine.build({ each, builder }, host, undefined);
    expect(built).toEqual([]);
    // What the row that threw read moves: it hears it, and every row that pass ran runs again.
    (signals.get(b) as State<number>).set(2);
    engine.build({ each, builder }, host, undefined);
    expect({ built, listening: listening(signals.get(b) as State<number>) }).toEqual({ built: [a, b], listening: 1 });
  });
});

describe("a pass inside another", () => {
  const host = { reBuild() {}, name: "Table" };
  const make = (id: number): Item => ({ id, title: `t${id}` });

  test("over the array of the last pass that finished, looks at its rows", () => {
    const [a, b] = [make(1), make(2)];
    const signal = new State(0);
    const engine = new ListEngine<Item>();
    const each = [a, b];
    let inside = false;
    let innerNode: unknown;
    const builder = (item: Item) => {
      signal.get();
      if (inside && item === b) {
        inside = false;
        innerNode = engine.build({ each, builder }, host, undefined);
      }
      return <li>{item.title}</li>;
    };
    const first = engine.build({ each, builder }, host, undefined);
    inside = true;
    signal.set(1);
    engine.build({ each, builder }, host, undefined);
    expect(innerNode).not.toBe(first);
  });

  test("over the same array, lets go of the row it built of its own", () => {
    const [a, b] = [make(1), make(2)];
    const signals = new Map([a, b].map((item) => [item, new State(0)]));
    const engine = new ListEngine<Item>();
    const each = [a, b];
    let inside = false;
    const builder = (item: Item) => {
      (signals.get(item) as State<number>).get();
      if (inside && item === a) {
        inside = false;
        // `a`'s callback is running: the inner pass builds a row of its own for `a`.
        engine.build({ each, builder }, host, undefined);
      }
      return <li>{item.title}</li>;
    };
    engine.build({ each, builder }, host, undefined);
    inside = true;
    (signals.get(a) as State<number>).set(1);
    engine.build({ each, builder }, host, undefined);
    expect(listening(signals.get(a) as State<number>)).toBe(1);
    engine.dispose();
    expect(listening(signals.get(a) as State<number>)).toBe(0);
  });

  test("over copies, leaves the outer pass the rows it took", () => {
    const [a, b] = [make(1), make(2)];
    const signals = new Map([a, b].map((item) => [item, new State(0)]));
    const engine = new ListEngine<Item>();
    let inside = false;
    const builder = (item: Item) => {
      signals.get(item)?.get();
      if (inside && item === a) {
        inside = false;
        // The copy carries `b`'s identity, so the inner pass finds `b`'s row.
        engine.build({ each: [{ ...b }], builder }, host, undefined);
      }
      return <li>{item.title}</li>;
    };
    const each = [a, b];
    engine.build({ each, builder }, host, undefined);
    inside = true;
    (signals.get(a) as State<number>).set(1);
    (signals.get(b) as State<number>).set(1);
    const node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    expect(node.rows.map((row) => row.item)).toEqual(each);
    engine.build({ each: [a], builder }, host, undefined);
    expect(listening(signals.get(b) as State<number>)).toBe(0);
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

describe("a pass over the same array, inside another over it", () => {
  const host = { reBuild() {}, name: "Table" };
  const make = (id: number): Item => ({ id, title: `t${id}` });

  /**
   * `a`'s callback runs while the outer pass builds `a`'s row, and runs the list again over the same array: the
   * inner pass builds a row of its own for `a`. `throws` says which pass meets a throwing `b`.
   */
  function nested(throws: "inner" | "outer") {
    const [a, b] = [make(1), make(2)];
    const signals = new Map([a, b].map((item) => [item, new State(0)]));
    const engine = new ListEngine<Item>();
    const each = [a, b];
    let inside = false;
    let depth = 0;
    let boom = false;
    const builder = (item: Item) => {
      (signals.get(item) as State<number>).get();
      if (inside && item === a) {
        inside = false;
        depth++;
        try {
          engine.build({ each, builder }, host, undefined);
        } finally {
          depth--;
        }
        // `b`'s row, which the inner pass built, has to run again in the outer one.
        if (throws === "outer") (signals.get(b) as State<number>).set(5);
      }
      if (boom && item === b && depth > 0 === (throws === "inner")) throw new Error("boom");
      return <li>{item.title}</li>;
    };
    engine.build({ each, builder }, host, undefined);
    inside = true;
    boom = true;
    (signals.get(a) as State<number>).set(1);
    (signals.get(b) as State<number>).set(1);
    expect(() => engine.build({ each, builder }, host, undefined)).toThrow("boom");
    boom = false;
    (signals.get(a) as State<number>).set(2);
    const node = engine.build({ each, builder }, host, undefined) as unknown as Node;
    // The rows on the page are the ones that listen, each to what it read, and nothing else does.
    const heard = node.rows.map((row) => {
      const signal = signals.get(row.item as Item) as State<number>;
      return hears(signal, row) && listening(signal) === 1;
    });
    return { node, each, heard };
  }

  test("that throws, leaves the outer pass's rows where they were", () => {
    const { node, each, heard } = nested("inner");
    expect({ items: node.rows.map((row) => row.item), heard }).toEqual({ items: each, heard: [true, true] });
  });

  test("that finishes, before the outer one throws, leaves the list its rows", () => {
    const { node, each, heard } = nested("outer");
    expect({ items: node.rows.map((row) => row.item), heard }).toEqual({ items: each, heard: [true, true] });
  });

  test("gives an item it holds twice two rows, though the outer pass is building one of them", () => {
    const [x, y] = [make(1), make(2)];
    const signal = new State(0);
    const engine = new ListEngine<Item>();
    let inside = false;
    let inner: Node | undefined;
    const builder = (item: Item) => {
      signal.get();
      if (inside && item === x) {
        inside = false;
        inner = engine.build({ each: [x, x], builder }, host, undefined) as unknown as Node;
      }
      return <li>{item.title}</li>;
    };
    const each = [y, x];
    engine.build({ each, builder }, host, undefined);
    inside = true;
    signal.set(1);
    engine.build({ each, builder }, host, undefined);
    const keys = (inner as Node).rows.map((row) => row.key);
    expect(new Set(keys).size).toBe(2);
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
  test("runs that row again on the next pass", () => {
    const host = { reBuild() {}, name: "Table" };
    const a = { id: 1, title: "a" };
    const built: Item[] = [];
    let frozen = false;
    const builder = (item: Item) => {
      built.push(item);
      const vnode = <li>{item.title}</li>;
      // The key is written onto the element after the callback returns, and a frozen one refuses it.
      if (frozen) Object.freeze((vnode as unknown as { attributes: object }).attributes);
      return vnode;
    };
    const engine = new ListEngine<Item>();
    engine.build({ each: [a], builder }, host, undefined);
    frozen = true;
    // A copy, so the key is written onto the element again: the same object would keep last pass's.
    const copy = { ...a };
    expect(() => engine.build({ each: [copy], builder }, host, undefined)).toThrow();
    frozen = false;
    built.length = 0;
    engine.build({ each: [copy, { id: 2, title: "b" }], builder }, host, undefined);
    expect(built).toContain(copy);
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
});
