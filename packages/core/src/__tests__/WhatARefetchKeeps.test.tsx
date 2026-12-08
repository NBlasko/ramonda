import { expect, test } from "vitest";
import { ListEngine } from "../helpers/listEngine";
import { identityOf, stampIdentity } from "../helpers/itemIdentity";
import { merge } from "../base/merge";

/**
 * Which rows a refetch keeps, by shape: in one list, and in two lists showing the same objects, each drawn
 * first. Each cell reads, per list, per position of the new array: "kept" — the row of the object it replaces
 * — or "new", where the object replaces none; "LOST" where it replaces one and got a new row, "MOVED" where it
 * got another object's row, and "STOLE" where a new object took a row.
 *
 * One rule answers every cell: an identity given to one object of the array — by `merge()` from the app's key,
 * by the list that showed it first — finds its row; for the others, a list finds the row of a refetched object
 * through its own pairing of the two arrays, and the object carries the identity of the one it replaces, which
 * every list showing it reads. The one row LOST is where nothing but a key tells two objects apart.
 */
type Item = { id: number; title: string };
const host = { reBuild() {}, name: "Table" };
const builder = (item: Item) => <li>{item.title}</li>;

/** `c` carries `x`'s identity as a refetch in another list leaves it there: that list paired `c` with `x`. */
const carriedElsewhere = (x: Item, c: Item) => {
  const elsewhere = new ListEngine<Item>();
  elsewhere.build({ each: [x], builder }, host, undefined);
  elsewhere.build({ each: [c], builder }, host, undefined);
  return c;
};
const rowsOf = (engine: ListEngine<Item>) =>
  ((engine as unknown as { byIndex: { item: Item }[] }).byIndex ?? []).slice();

function run(
  lists: {
    before: (o: Record<string, Item>) => Item[];
    /** A refetch shown before the one in `after`, which `then` makes from it: `owner` reads its rows. */
    via?: (o: Record<string, Item>) => Item[];
    after: (o: Record<string, Item>) => Item[];
    owner: string[];
  }[],
  setup: () => Record<string, Item>,
  refetch: (o: Record<string, Item>) => Record<string, Item>,
  then?: (o: Record<string, Item>) => Record<string, Item>,
) {
  const o = setup();
  const engines = lists.map(() => new ListEngine<Item>());
  const before = lists.map((list, k) => {
    engines[k].build({ each: list.before(o), builder }, host, undefined);
    return rowsOf(engines[k]);
  });
  let all = { ...o, ...refetch(o) };
  if (then !== undefined) {
    lists.forEach((list, k) => {
      if (list.via === undefined) return;
      engines[k].build({ each: list.via(all), builder }, host, undefined);
      before[k] = rowsOf(engines[k]);
    });
    all = { ...all, ...then(all) };
  }
  return lists
    .map((list, k) => {
      engines[k].build({ each: list.after(all), builder }, host, undefined);
      const after = rowsOf(engines[k]);
      // `owner[i]`: index into `before[k]` — the rows `via` showed, if there is one — whose row position i should
      // keep, or -1 for a new one.
      return after
        .map((row, i) => {
          const want = Number(list.owner[i]);
          if (want < 0) return before[k].includes(row) ? "STOLE" : "new";
          return row === before[k][want] ? "kept" : before[k].includes(row) ? "MOVED" : "LOST";
        })
        .join(",");
    })
    .join(" | ");
}

const copy = (x: Item) => ({ ...x });

const EXPECTED: Record<string, string> = {
  "one list [X,X] -> [X,X']": "kept,kept",
  "one list [X,X] -> [X',X'']": "kept,kept",
  "one list [X,X] -> [X',X]": "kept,kept",
  "one list [X,Y] -> [X',Y']": "kept,kept",
  "one list [X] -> [C,X], C carries X's identity": "new,kept",
  "one list [X] -> [C,X'], C carries X's identity": "new,kept",
  "one list [a,b] -> merge(..., row => row.id), the fields swapped": "kept,kept",
  "one list [a,b] -> [a',A], A given a's identity, a' a copy of a": "new,kept",
  "one list [a,b] -> [A], A given a's identity, with b's fields": "kept",
  "one list [X,X] -> [X',X''] -> merge(...), both changed": "kept,LOST",
  "one list [a,b] -> [a',b'] -> merge(..., row => row.id), the fields swapped": "kept,kept",
  "one list [X] -> [C,X'] -> merge(...), both changed, C carries X's identity": "kept,kept",
  "one list [X,Y] -> [M,N,X'], M and N given X's identity": "new,new,kept",
  "one list [X] -> [X,C] -> [X, merge(C)], C carries X's identity": "kept,kept",
  "two lists [X] and [X] -> [X'] and [X']": "kept | kept",
  "two lists [X,Y] and [Y] -> [X',Y'] and [Y']": "kept,kept | kept",
  "two lists [Y] and [X,Y] -> [Y'] and [X',Y']": "kept | kept,kept",
  "two lists [X,X] and [X] -> [X',X''] and [X'']": "kept,kept | kept",
  "two lists [X] and [X,X] -> [X''] and [X',X'']": "kept | kept,kept",
  "two lists [X,C] and [C] -> [X2,C2] and [C2]": "kept,kept | kept",
  "two lists [C] and [X,C] -> [C2] and [X2,C2]": "kept | kept,kept",
};

const CASES: Record<string, () => string> = {
  // Finding 1.
  "one list [X,X] -> [X,X']": () =>
    run(
      [{ before: (o) => [o.X, o.X], after: (o) => [o.X, o.X2], owner: ["0", "1"] }],
      () => ({ X: { id: 1, title: "x" } }),
      (o) => ({ X2: copy(o.X) }),
    ),
  "one list [X,X] -> [X',X'']": () =>
    run(
      [{ before: (o) => [o.X, o.X], after: (o) => [o.A, o.B], owner: ["0", "1"] }],
      () => ({ X: { id: 1, title: "x" } }),
      (o) => ({ A: copy(o.X), B: copy(o.X) }),
    ),
  "one list [X,X] -> [X',X]": () =>
    run(
      [{ before: (o) => [o.X, o.X], after: (o) => [o.A, o.X], owner: ["1", "0"] }],
      () => ({ X: { id: 1, title: "x" } }),
      (o) => ({ A: copy(o.X) }),
    ),
  "one list [X,Y] -> [X',Y']": () =>
    run(
      [{ before: (o) => [o.X, o.Y], after: (o) => [o.A, o.B], owner: ["0", "1"] }],
      () => ({ X: { id: 1, title: "x" }, Y: { id: 2, title: "y" } }),
      (o) => ({ A: copy(o.X), B: copy(o.Y) }),
    ),
  // The object carrying X's identity from elsewhere, shown beside X: X keeps its row.
  "one list [X] -> [C,X], C carries X's identity": () =>
    run(
      [{ before: (o) => [o.X], after: (o) => [o.C, o.X], owner: ["-1", "0"] }],
      () => ({ X: { id: 1, title: "x" } }),
      (o) => ({ C: carriedElsewhere(o.X, { id: 1, title: "c" }) }),
    ),
  "one list [X] -> [C,X'], C carries X's identity": () =>
    run(
      [{ before: (o) => [o.X], after: (o) => [o.C, o.A], owner: ["-1", "0"] }],
      () => ({ X: { id: 1, title: "x" } }),
      (o) => ({ C: carriedElsewhere(o.X, { id: 1, title: "c" }), A: copy(o.X) }),
    ),
  // The app names each row's identity: `merge` carries it onto each new object, which the pairing would have
  // matched with the other row — two fields in common against one.
  "one list [a,b] -> merge(..., row => row.id), the fields swapped": () =>
    run(
      [{ before: (o) => [o.a, o.b], after: (o) => [o.A, o.B], owner: ["0", "1"] }],
      () => ({
        a: { id: 1, title: "open", owner: "x" } as Item,
        b: { id: 2, title: "closed", owner: "y" } as Item,
      }),
      (o) => {
        const [A, B] = merge(
          [o.a, o.b],
          [
            { id: 1, title: "closed", owner: "y" },
            { id: 2, title: "open", owner: "x" },
          ],
          (row) => (row as Item).id,
        ) as Item[];
        return { A, B };
      },
    ),
  // An identity given to an object finds its row; a pairing of another object with that row yields to it.
  "one list [a,b] -> [a',A], A given a's identity, a' a copy of a": () =>
    run(
      [{ before: (o) => [o.a, o.b], after: (o) => [o.copy, o.A], owner: ["-1", "0"] }],
      () => ({ a: { id: 1, title: "a" }, b: { id: 2, title: "b" } }),
      (o) => {
        const A = { id: 1, title: "renamed" };
        stampIdentity(A, identityOf(o.a) as string);
        return { copy: copy(o.a), A };
      },
    ),
  // An object given an identity is found by it, though its fields are another row's.
  "one list [a,b] -> [A], A given a's identity, with b's fields": () =>
    run(
      [{ before: (o) => [o.a, o.b], after: (o) => [o.A], owner: ["0"] }],
      () => ({ a: { id: 1, title: "a" }, b: { id: 2, title: "b" } }),
      (o) => {
        const A = copy(o.b);
        stampIdentity(A, identityOf(o.a) as string);
        return { A };
      },
    ),
  // A refetch carries one identity onto both copies; `merge` then carries it onto each changed object. Two objects
  // given one identity say nothing about which of them is its row, and neither do the fields of two copies that
  // changed alike: the first keeps the row, and the second gets a new one. A key on each row tells them apart.
  "one list [X,X] -> [X',X''] -> merge(...), both changed": () =>
    run(
      [{ before: (o) => [o.X, o.X], via: (o) => [o.A, o.B], after: (o) => [o.M, o.N], owner: ["0", "1"] }],
      () => ({ X: { id: 1, title: "x" } }),
      (o) => ({ A: copy(o.X), B: copy(o.X) }),
      (o) => {
        const [M, N] = merge(
          [o.A, o.B],
          [
            { id: 1, title: "y" },
            { id: 1, title: "y" },
          ],
        ) as Item[];
        return { M, N };
      },
    ),
  // Two objects of one identity that their fields tell apart: each `merge()` changed keeps its row.
  "one list [X] -> [C,X'] -> merge(...), both changed, C carries X's identity": () =>
    run(
      [{ before: (o) => [o.X], via: (o) => [o.C, o.A], after: (o) => [o.M, o.N], owner: ["0", "1"] }],
      () => ({ X: { id: 1, title: "x", owner: "p" } as Item }),
      (o) => ({ C: carriedElsewhere(o.X, { id: 1, title: "c", owner: "q" } as Item), A: copy(o.X) }),
      (o) => {
        const [M, N] = merge(
          [o.C, o.A],
          [
            { id: 1, title: "c2", owner: "q" },
            { id: 1, title: "x2", owner: "p" },
          ],
        ) as Item[];
        return { M, N };
      },
    ),
  // An object carrying X's identity gets a row of its own beside X; `merge()` of its refetch gives the new object
  // that identity, which X carries too: it names neither row, and the pairing finds C's.
  "one list [X] -> [X,C] -> [X, merge(C)], C carries X's identity": () =>
    run(
      [{ before: (o) => [o.X], via: (o) => [o.X, o.C], after: (o) => [o.X, o.M], owner: ["0", "1"] }],
      () => ({ X: { id: 1, title: "x", owner: "p" } as Item }),
      (o) => ({ C: carriedElsewhere(o.X, { id: 1, title: "c", owner: "q" } as Item) }),
      (o) => {
        const [M] = merge([o.C], [{ id: 1, title: "c2", owner: "q" }]) as Item[];
        return { M };
      },
    ),
  // An identity given to two objects finds no row, and leaves the row it names to the object paired with it.
  "one list [X,Y] -> [M,N,X'], M and N given X's identity": () =>
    run(
      [{ before: (o) => [o.X, o.Y], after: (o) => [o.M, o.N, o.A], owner: ["-1", "-1", "0"] }],
      () => ({ X: { id: 1, title: "x" }, Y: { id: 2, title: "y" } }),
      (o) => {
        const [M, N] = [
          { id: 3, title: "m" },
          { id: 4, title: "n" },
        ];
        stampIdentity(M, identityOf(o.X) as string);
        stampIdentity(N, identityOf(o.X) as string);
        return { M, N, A: copy(o.X) };
      },
    ),
  // The app names each row's identity after a refetch that did not: what it names finds the row.
  "one list [a,b] -> [a',b'] -> merge(..., row => row.id), the fields swapped": () =>
    run(
      [{ before: (o) => [o.a, o.b], via: (o) => [o.A, o.B], after: (o) => [o.M, o.N], owner: ["0", "1"] }],
      () => ({
        a: { id: 1, title: "open", owner: "x" } as Item,
        b: { id: 2, title: "closed", owner: "y" } as Item,
      }),
      (o) => ({ A: copy(o.a), B: copy(o.b) }),
      (o) => {
        const [M, N] = merge(
          [o.A, o.B],
          [
            { id: 1, title: "closed", owner: "y" },
            { id: 2, title: "open", owner: "x" },
          ],
          (row) => (row as Item).id,
        ) as Item[];
        return { M, N };
      },
    ),
  // Two lists, the same objects.
  "two lists [X] and [X] -> [X'] and [X']": () =>
    run(
      [
        { before: (o) => [o.X], after: (o) => [o.A], owner: ["0"] },
        { before: (o) => [o.X], after: (o) => [o.A], owner: ["0"] },
      ],
      () => ({ X: { id: 1, title: "x" } }),
      (o) => ({ A: copy(o.X) }),
    ),
  "two lists [X,Y] and [Y] -> [X',Y'] and [Y']": () =>
    run(
      [
        { before: (o) => [o.X, o.Y], after: (o) => [o.A, o.B], owner: ["0", "1"] },
        { before: (o) => [o.Y], after: (o) => [o.B], owner: ["0"] },
      ],
      () => ({ X: { id: 1, title: "x" }, Y: { id: 2, title: "y" } }),
      (o) => ({ A: copy(o.X), B: copy(o.Y) }),
    ),
  "two lists [Y] and [X,Y] -> [Y'] and [X',Y']": () =>
    run(
      [
        { before: (o) => [o.Y], after: (o) => [o.B], owner: ["0"] },
        { before: (o) => [o.X, o.Y], after: (o) => [o.A, o.B], owner: ["0", "1"] },
      ],
      () => ({ X: { id: 1, title: "x" }, Y: { id: 2, title: "y" } }),
      (o) => ({ A: copy(o.X), B: copy(o.Y) }),
    ),
  // Finding 2: a list holding X twice beside a list holding it once.
  "two lists [X,X] and [X] -> [X',X''] and [X'']": () =>
    run(
      [
        { before: (o) => [o.X, o.X], after: (o) => [o.A, o.B], owner: ["0", "1"] },
        { before: (o) => [o.X], after: (o) => [o.B], owner: ["0"] },
      ],
      () => ({ X: { id: 1, title: "x" } }),
      (o) => ({ A: copy(o.X), B: copy(o.X) }),
    ),
  "two lists [X] and [X,X] -> [X''] and [X',X'']": () =>
    run(
      [
        { before: (o) => [o.X], after: (o) => [o.B], owner: ["0"] },
        { before: (o) => [o.X, o.X], after: (o) => [o.A, o.B], owner: ["0", "1"] },
      ],
      () => ({ X: { id: 1, title: "x" } }),
      (o) => ({ A: copy(o.X), B: copy(o.X) }),
    ),
  // The reviewer's shape: B shows X and C (C carries X's identity), A shows C.
  "two lists [X,C] and [C] -> [X2,C2] and [C2]": () =>
    run(
      [
        { before: (o) => [o.X, o.C], after: (o) => [o.X2, o.C2], owner: ["0", "1"] },
        { before: (o) => [o.C], after: (o) => [o.C2], owner: ["0"] },
      ],
      () => {
        const X = { id: 1, title: "x" };
        const C = { id: 1, title: "c" };
        new ListEngine<Item>().build({ each: [X], builder }, host, undefined);
        stampIdentity(C, identityOf(X) as string);
        return { X, C };
      },
      (o) => ({ X2: copy(o.X), C2: copy(o.C) }),
    ),
  "two lists [C] and [X,C] -> [C2] and [X2,C2]": () =>
    run(
      [
        { before: (o) => [o.C], after: (o) => [o.C2], owner: ["0"] },
        { before: (o) => [o.X, o.C], after: (o) => [o.X2, o.C2], owner: ["0", "1"] },
      ],
      () => {
        const X = { id: 1, title: "x" };
        const C = { id: 1, title: "c" };
        new ListEngine<Item>().build({ each: [X], builder }, host, undefined);
        stampIdentity(C, identityOf(X) as string);
        return { X, C };
      },
      (o) => ({ X2: copy(o.X), C2: copy(o.C) }),
    ),
};

for (const [name, measure] of Object.entries(CASES)) {
  test(name, () => {
    expect(measure()).toBe(EXPECTED[name]);
  });
}
