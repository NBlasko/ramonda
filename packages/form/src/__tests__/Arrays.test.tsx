import { Component, list, type RamondaNode } from "@ramonda/core";
import { act, render } from "@ramonda/testing-library";
import { describe, expect, test } from "vitest";
import { Form } from "../Form";
import type { StandardResult, StandardSchemaV1 } from "../types";

/**
 * Array fields, and the thing they exist to get right: a row's identity is not its index.
 *
 * Remove row 0 and every index below it shifts. If a row's error, its focus and its DOM
 * node are filed under the index, they all slide onto the wrong row — which is the failure
 * every form library has to answer, and the reason `rows` hands out a generated `id`.
 */
interface Values {
  tags: string[];
  contacts: { kind: string; value: string }[];
}

const SEED: Values = { tags: ["a", "b", "a"], contacts: [] };

/** Reports on any tag that is empty, so a message can be watched as rows move under it. */
const schema: StandardSchemaV1<Values, Values> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => {
      const values = value as Values;
      const issues = values.tags.flatMap((tag, index) =>
        tag === "" ? [{ path: ["tags", index], message: "a tag cannot be empty" }] : [],
      );
      const result: StandardResult<Values> = issues.length === 0 ? { value: values } : { issues };
      return result;
    },
  },
};

function mount(defaults: Values = SEED) {
  let form!: Form<typeof schema>;

  class Page extends Component {
    private f = this.use(Form<typeof schema>, () => ({
      schema,
      defaultValues: defaults,
      onSubmit: (_values) => {},
    }));

    render(): RamondaNode {
      form = this.f;
      return <form />;
    }
  }

  const mounted = render((<Page />) as never);
  return { form, ...mounted };
}

describe("array fields", () => {
  test("rows carry an identity, and an array of equal primitives still gets distinct ones", () => {
    // `["a", "b", "a"]` — the case a WeakMap cannot key and a value cannot supply, which is
    // why the ids are minted and held alongside rather than derived.
    const { form, unmount } = mount();
    try {
      const ids = form.fields.tags.$.rows.map((row) => row.id);

      expect(ids).toHaveLength(3);
      expect(new Set(ids).size).toBe(3);
      expect(form.fields.tags.$.rows.map((row) => row.index)).toEqual([0, 1, 2]);
    } finally {
      unmount();
    }
  });

  test("removing the first row leaves the others with the identities they had", () => {
    const { form, unmount } = mount();
    try {
      const before = form.fields.tags.$.rows.map((row) => row.id);

      form.fields.tags.$.remove(0);
      const after = form.fields.tags.$.rows.map((row) => row.id);

      // The rows that survived kept their ids; only the indexes moved.
      expect(after).toEqual([before[1], before[2]]);
      expect(form.fields.tags.$.rows.map((row) => row.index)).toEqual([0, 1]);
      expect(form.values.tags).toEqual(["b", "a"]);
    } finally {
      unmount();
    }
  });

  test("insert and append mint a new identity and leave the rest alone", () => {
    const { form, unmount } = mount();
    try {
      const before = form.fields.tags.$.rows.map((row) => row.id);

      form.fields.tags.$.insert(1, "x");
      form.fields.tags.$.append("z");

      const after = form.fields.tags.$.rows.map((row) => row.id);
      expect(form.values.tags).toEqual(["a", "x", "b", "a", "z"]);
      expect([after[0], after[2], after[3]]).toEqual(before);
      expect(new Set(after).size).toBe(5);
    } finally {
      unmount();
    }
  });

  test("`rows` keeps ONE identity until the list actually changes", () => {
    // `list()`'s `each` is what RMD020 compares, and a rebuilt array costs every row its
    // identity in the reconciler — the exact failure the ids exist to prevent.
    const { form, unmount } = mount();
    try {
      const first = form.fields.tags.$.rows;
      expect(form.fields.tags.$.rows).toBe(first);

      // A change somewhere else does not disturb it.
      form.fields.contacts.$.append({ kind: "email", value: "a@b.c" });
      expect(form.fields.tags.$.rows).toBe(first);

      form.fields.tags.$.append("new");
      expect(form.fields.tags.$.rows).not.toBe(first);
    } finally {
      unmount();
    }
  });

  test("a row's field node is the same object the tree hands out by index", () => {
    const { form, unmount } = mount();
    try {
      expect(form.fields.tags.$.rows[0].field).toBe(form.fields.tags[0]);
      expect(form.fields.tags.$.rows[1].field.$.value).toBe("b");
    } finally {
      unmount();
    }
  });

  test("a message follows the row it is about, not the index it used to sit at", () => {
    const { form, unmount } = mount({ tags: ["ok", "", "fine"], contacts: [] });
    try {
      form.submit();
      expect(form.fields.tags[1].$.error).toBe("a tag cannot be empty");

      // Drop the row above the empty one. The message must now be on index 0.
      form.fields.tags.$.remove(0);

      expect(form.values.tags).toEqual(["", "fine"]);
      expect(form.fields.tags[0].$.error).toBe("a tag cannot be empty");
      expect(form.fields.tags[1].$.error).toBeUndefined();
    } finally {
      unmount();
    }
  });

  test("nested rows work the same, one level down", () => {
    const { form, unmount } = mount({ tags: [], contacts: [{ kind: "email", value: "a@b.c" }] });
    try {
      const row = form.fields.contacts.$.rows[0];

      expect(row.field.kind.$.value).toBe("email");
      expect(row.field.value.$.path).toBe("contacts[0].value");

      row.field.value.$.set("z@z.z");
      expect(form.values.contacts[0].value).toBe("z@z.z");
    } finally {
      unmount();
    }
  });

  test("an array replaced wholesale keeps the identities of the rows that were already there", () => {
    // `set` on the array itself bypasses `splice`, so the ids are topped up rather than
    // renumbered — a row that survived a bulk write should not look like a new row.
    const { form, unmount } = mount();
    try {
      const before = form.fields.tags.$.rows.map((row) => row.id);

      form.fields.tags.$.set(["a", "b", "a", "d"]);
      const after = form.fields.tags.$.rows.map((row) => row.id);

      expect(after.slice(0, 3)).toEqual(before);
      expect(after).toHaveLength(4);
    } finally {
      unmount();
    }
  });

  test("each array numbers its own rows, so nothing depends on read order", () => {
    // One counter for the whole form made an id depend on which array was read first: `tags`
    // got r0 then r2, because reading `contacts` in between took r1. Harmless until a server
    // render and its hydration read in different orders, at which point the `list()` keys
    // disagree and every row is thrown away and rebuilt.
    const { form, unmount } = mount({ tags: ["a"], contacts: [{ kind: "email", value: "x" }] });
    try {
      // Read the OTHER array in between, which is what used to consume a number.
      expect(form.fields.contacts.$.rows.map((row) => row.id)).toEqual(["r0"]);
      form.fields.tags.$.append("b");

      expect(form.fields.tags.$.rows.map((row) => row.id)).toEqual(["r0", "r1"]);
    } finally {
      unmount();
    }
  });

  test("`move` carries the row's identity with it", () => {
    // The whole reason this is a method rather than `remove` + `insert`: that mints a NEW id, so the
    // reconciler sees a different row, throws its element away and builds another — losing the caret,
    // the selection, and anything else the browser was holding.
    const { form, unmount } = mount();
    try {
      const before = form.fields.tags.$.rows.map((row) => row.id);

      form.fields.tags.$.move(0, 2);

      expect(form.values.tags).toEqual(["b", "a", "a"]);
      // The same three identities, reordered — not two survivors and a newcomer.
      expect(form.fields.tags.$.rows.map((row) => row.id)).toEqual([before[1], before[2], before[0]]);
    } finally {
      unmount();
    }
  });

  test("`remove` then `insert` is NOT the same thing, which is why `move` exists", () => {
    const { form, unmount } = mount();
    try {
      const before = form.fields.tags.$.rows.map((row) => row.id);

      form.fields.tags.$.remove(0);
      form.fields.tags.$.insert(2, "a");

      const after = form.fields.tags.$.rows.map((row) => row.id);
      expect(form.values.tags).toEqual(["b", "a", "a"]);
      // Same values as the move above, but the row that travelled is a stranger now.
      expect(after[2]).not.toBe(before[0]);
    } finally {
      unmount();
    }
  });

  test("`move` backwards works the same", () => {
    const { form, unmount } = mount();
    try {
      const before = form.fields.tags.$.rows.map((row) => row.id);

      form.fields.tags.$.move(2, 0);

      expect(form.values.tags).toEqual(["a", "a", "b"]);
      expect(form.fields.tags.$.rows.map((row) => row.id)).toEqual([before[2], before[0], before[1]]);
    } finally {
      unmount();
    }
  });

  test("`move` clamps a target past the end, and does nothing for a source out of range", () => {
    const { form, unmount } = mount();
    try {
      const before = form.fields.tags.$.rows;

      form.fields.tags.$.move(0, 99);
      expect(form.values.tags).toEqual(["b", "a", "a"]);

      // Out of range at the source: nothing happens, and `rows` is not even rebuilt — a no-op must
      // not cost every row its `list()` key.
      const settled = form.fields.tags.$.rows;
      form.fields.tags.$.move(9, 0);
      form.fields.tags.$.move(-1, 0);
      expect(form.fields.tags.$.rows).toBe(settled);
      expect(before).not.toBe(settled);
    } finally {
      unmount();
    }
  });

  test("a move to the same index changes nothing and rebuilds nothing", () => {
    const { form, unmount } = mount();
    try {
      const rows = form.fields.tags.$.rows;

      form.fields.tags.$.move(1, 1);

      expect(form.fields.tags.$.rows).toBe(rows);
    } finally {
      unmount();
    }
  });

  test("a message follows the row across a move", () => {
    const { form, unmount } = mount({ tags: ["ok", "", "fine"], contacts: [] });
    try {
      form.submit();
      expect(form.fields.tags[1].$.error).toBe("a tag cannot be empty");

      form.fields.tags.$.move(1, 2);

      expect(form.values.tags).toEqual(["ok", "fine", ""]);
      expect(form.fields.tags[2].$.error).toBe("a tag cannot be empty");
      expect(form.fields.tags[1].$.error).toBeUndefined();
    } finally {
      unmount();
    }
  });

  test("`move` on a nested array keeps that array's own numbering", () => {
    const { form, unmount } = mount({
      tags: [],
      contacts: [
        { kind: "email", value: "a" },
        { kind: "phone", value: "b" },
      ],
    });
    try {
      const before = form.fields.contacts.$.rows.map((row) => row.id);

      form.fields.contacts.$.move(0, 1);

      expect(form.values.contacts).toEqual([
        { kind: "phone", value: "b" },
        { kind: "email", value: "a" },
      ]);
      expect(form.fields.contacts.$.rows.map((row) => row.id)).toEqual([before[1], before[0]]);
    } finally {
      unmount();
    }
  });

  test("`length` reports the list, and an absent list is empty rather than an error", () => {
    const { form, unmount } = mount({ tags: [], contacts: [] });
    try {
      expect(form.fields.tags.$.length).toBe(0);
      expect(form.fields.tags.$.rows).toEqual([]);
    } finally {
      unmount();
    }
  });

  test("appending into an empty form builds the shape rather than throwing", () => {
    const { form, unmount } = mount({ tags: [], contacts: [] });
    try {
      form.fields.contacts.$.append({ kind: "phone", value: "060" });

      expect(form.values.contacts).toEqual([{ kind: "phone", value: "060" }]);
      expect(form.fields.contacts[0].kind.$.value).toBe("phone");
    } finally {
      unmount();
    }
  });
});

/**
 * A row keeps its element across a remove WITHOUT a key.
 *
 * The arrays page said `key={row.id}` "is the whole point", and that stopped being true. A row
 * object IS rebuilt whenever its position changes — that part still holds — but the row carries a
 * generated `id` that survives, and `list()` aligns the incoming array against the one on screen by
 * what the rows still have in common. The `id` is what they have in common; `index` restates the
 * position and is deliberately ignored, which is a fix that was made FOR this shape.
 *
 * So the identity carries on its own, and this is what says so. If it ever stops, the docs are
 * wrong before anyone notices — a rebuilt row looks identical and only loses what the browser was
 * holding: the caret, the selection, an open datalist.
 */
describe("a row's element survives a remove with no key written", () => {
  test("the survivors keep their nodes, and their ids", async () => {
    let form!: Form<typeof schema>;

    class Page extends Component {
      private f = this.use(Form<typeof schema>, () => ({ schema, defaultValues: SEED, onSubmit: () => {} }));
      render(): RamondaNode {
        form = this.f;
        return (
          <ul>
            {list(this.f.fields.tags.$.rows, (row) => (
              <li key={row.id} data-row={row.id}>
                <input
                  name={row.field.$.name}
                  value={row.field.$.inputValue}
                  oninput={row.field.$.oninput}
                  onblur={row.field.$.onblur}
                  aria-invalid={row.field.$.invalid}
                />
              </li>
            ))}
          </ul>
        );
      }
    }

    const { container } = render((<Page />) as never);
    const nodeOf = (id: string) => container.querySelector(`[data-row="${id}"] input`);

    const before = form.fields.tags.$.rows.map((r) => r.id);
    const second = nodeOf(before[1]);
    const third = nodeOf(before[2]);

    await act(() => {
      form.fields.tags.$.remove(0);
    });

    const after = form.fields.tags.$.rows.map((r) => r.id);
    expect(after).toEqual([before[1], before[2]]);
    expect(nodeOf(after[0]), "the second row was rebuilt instead of moved").toBe(second);
    expect(nodeOf(after[1]), "the third row was rebuilt instead of moved").toBe(third);
  });
});
