import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { ListEngine } from "../helpers/listEngine";
import { State } from "../reactivity/State";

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
  rows: { item: unknown; key?: string; dirty: boolean; deps: Set<unknown> }[];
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
      const inner =
        kind < 0.3
          ? base.filter(() => next() < 0.5)
          : kind < 0.5
            ? base.reverse()
            : kind < 0.8
              ? [...base, fresh()]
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
    // A row whose callback threw listens to nothing, and stays marked, until a pass runs it again.
    const threw = (row: Node["rows"][number]) => row.dirty && row.deps.size === 0;
    const rows = new Set(node.rows.filter((row) => !threw(row)));
    if (listening(shared) !== rows.size) return `${where}: ${listening(shared)} rows listen, ${rows.size} shown`;
    for (const [item, signal] of own) {
      const expected = new Set(node.rows.filter((row) => row.item === item && !threw(row))).size;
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
