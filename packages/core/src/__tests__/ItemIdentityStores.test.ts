import { expect, test, vi } from "vitest";

/**
 * Two copies of core in one build read the same identities: the marker is a registry symbol, and so is the place
 * the stores of identity are kept — the identities of frozen items, and which identities a pairing guessed.
 */
test("a second copy of core reads a frozen item's identity, and a guess, as the first copy wrote them", async () => {
  const first = await import("../helpers/itemIdentity");
  vi.resetModules();
  const second = await import("../helpers/itemIdentity");
  expect(second.identityOf).not.toBe(first.identityOf);

  const frozen = Object.freeze({ id: 1 });
  first.stampIdentity(frozen, "f-frozen");
  expect(second.identityOf(frozen)).toBe("f-frozen");

  const before = [{ id: 1, title: "a" }];
  first.stampIdentity(before[0], "f-row");
  const next = [{ id: 1, title: "a" }];
  first.carryIdentity(before, next, () => "f-row");
  expect({ identity: second.identityOf(next[0]), given: second.givenIdentityOf(next[0]) }).toEqual({
    identity: "f-row",
    given: undefined,
  });
});

test("a copy of core finds a store the copy that made the stores did not keep", async () => {
  const STORES = Symbol.for("ramonda.item.stores");
  const shared = globalThis as { [STORES]?: Record<string, unknown> };
  const before = shared[STORES];
  shared[STORES] = { frozen: new WeakMap() };
  try {
    vi.resetModules();
    const copy = await import("../helpers/itemIdentity");
    const next = [{ id: 1, title: "a" }];
    const before_ = [{ id: 1, title: "a" }];
    copy.stampIdentity(before_[0], "f-row");
    copy.carryIdentity(before_, next, () => "f-row");
    expect(copy.givenIdentityOf(next[0])).toBe(undefined);
  } finally {
    shared[STORES] = before;
  }
});

test("an object a pairing guessed, given an identity by merge(), counts it as given", async () => {
  const { carryIdentity, givenIdentityOf, stampIdentity } = await import("../helpers/itemIdentity");
  const { merge } = await import("../base/merge");
  class Row {
    constructor(
      readonly id: number,
      readonly title: string,
    ) {}
  }
  const shown = new Row(1, "a");
  stampIdentity(shown, "f-shown");
  const fetched = new Row(1, "a");
  carryIdentity([shown], [fetched], () => "f-shown");
  expect(givenIdentityOf(fetched)).toBe(undefined);
  const previous = [{ id: 1, title: "old" }];
  stampIdentity(previous[0], "f-app");
  const [merged] = merge(previous, [fetched], (row) => (row as { id: number }).id) as unknown[];
  expect({ same: merged === fetched, given: givenIdentityOf(merged) }).toEqual({ same: true, given: "f-app" });
});

test("a proxy whose reads throw and whose writes go through keeps an identity it can be read back by", async () => {
  const { identityOf, stampIdentity } = await import("../helpers/itemIdentity");
  const strict = new Proxy({ id: 1 } as object, {
    get(target, key) {
      if (typeof key === "symbol") throw new Error("unknown");
      return (target as Record<string, unknown>)[key];
    },
  });
  stampIdentity(strict, "f-strict");
  expect(identityOf(strict)).toBe("f-strict");
});

test("in a realm whose global holds hardened stores, a copy of core keeps what is missing itself", async () => {
  const STORES = Symbol.for("ramonda.item.stores");
  const shared = globalThis as { [STORES]?: Record<string, unknown> };
  const before = shared[STORES];
  const frozen = new WeakMap();
  shared[STORES] = Object.freeze({ frozen });
  try {
    vi.resetModules();
    const copy = await import("../helpers/itemIdentity");
    const item = Object.freeze({ id: 1 });
    copy.stampIdentity(item, "f-hardened");
    const before_ = [{ id: 1, title: "a" }];
    const next = [{ id: 1, title: "a" }];
    copy.stampIdentity(before_[0], "f-row");
    copy.carryIdentity(before_, next, () => "f-row");
    expect({ read: copy.identityOf(item), shared: frozen.get(item), given: copy.givenIdentityOf(next[0]) }).toEqual({
      read: "f-hardened",
      shared: "f-hardened",
      given: undefined,
    });
  } finally {
    shared[STORES] = before;
  }
});

test("an identity two objects of the array were given is written onto no third", async () => {
  const { carryIdentity, giveIdentity, identityOf, stampIdentity } = await import("../helpers/itemIdentity");
  const old = { id: 1, title: "a" };
  stampIdentity(old, "f-twice");
  const [x1, x2] = [
    { id: 8, title: "p" },
    { id: 9, title: "q" },
  ];
  giveIdentity(x1, "f-twice");
  giveIdentity(x2, "f-twice");
  // Paired with the old object by its fields.
  const y = { id: 1, title: "a" };
  carryIdentity([old], [x1, x2, y], () => "f-twice", "Table");
  expect(identityOf(y)).toBe(undefined);
});

test("in development, an item behind a state guard and the item itself are one item to the stores", async () => {
  const { carryIdentity, givenIdentityOf, stampIdentity } = await import("../helpers/itemIdentity");
  const { guardArray } = await import("../debug/mutationGuard");
  const before = [{ id: 1, title: "a" }];
  stampIdentity(before[0], "f-guarded");
  const items = [{ id: 1, title: "a" }];
  // A list over a `@state` array reads its items through the guard.
  const guarded = guardArray(items, {}) as typeof items;
  expect(guarded[0]).not.toBe(items[0]);
  carryIdentity(before, guarded, () => "f-guarded", "Table");
  // The pairing guessed it for the guarded item; a list handed the item itself finds it guessed too.
  expect(givenIdentityOf(items[0])).toBe(undefined);
});

test("in development, an item behind another copy of core's state guard is the item itself to the stores", async () => {
  const { identityOf, stampIdentity } = await import("../helpers/itemIdentity");
  const row = Object.freeze({ id: 1, title: "a" });
  // Another copy's guard: its own module, so its own proxy, which hands back what it wraps as every copy's does.
  const foreign = new Proxy(row, {
    get(target, key, receiver) {
      if (key === Symbol.for("ramonda.raw")) return target;
      return Reflect.get(target, key, receiver);
    },
  });
  stampIdentity(foreign, "f-foreign");
  expect(identityOf(row)).toBe("f-foreign");
});
