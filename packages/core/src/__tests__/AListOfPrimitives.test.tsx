import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { getDOM } from "../test/setup";
import { Component, list, state } from "../index";
import { created, destroyed } from "../base/decorators";
import { resetDiagnostics } from "../debug/diagnostics";

/**
 * A list whose rows are not objects — `list(["a", "b", "c"], …)`, the first list anybody writes.
 *
 * A value is its own identity: each row is keyed by the string it is, so a reorder moves the rows with their
 * components and nodes, and equal values are one value shown more than once — the same key, and no collision
 * (RMD002 is for two DIFFERENT items under one key). Every answer below was measured before it was asserted.
 */
let creates = 0;
let destroys = 0;
const codes: string[] = [];

class Row extends Component<{ text: unknown }> {
  @created
  countCreate(): void {
    creates++;
  }
  @destroyed
  countDestroy(): void {
    destroys++;
  }
  render() {
    return <li>{String(this.props.text)}</li>;
  }
}

class Page extends Component {
  @state items: unknown[] = ["a", "b", "c"];
  render() {
    return (
      <ul>
        {list(this.items, (item: unknown) => (
          <Row key={String(item)} text={item} />
        ))}
      </ul>
    );
  }
}

const mount = () => getDOM<Page>(<Page />);
const rowsIn = (el: Element) => Array.from(el.querySelectorAll("li"));

beforeEach(() => {
  resetDiagnostics();
  creates = 0;
  destroys = 0;
  codes.length = 0;
  globalThis.__RAMONDA_DIAGNOSTICS__ = (record) => codes.push(record.code);
});

afterEach(() => {
  globalThis.__RAMONDA_DIAGNOSTICS__ = undefined;
  resetDiagnostics();
});

describe("a list of primitives", () => {
  test("renders one row per item", async () => {
    const app = await mount();
    await app.settle();

    expect(app.container.textContent).toBe("abc");
    expect(rowsIn(app.container)).toHaveLength(3);
    expect(creates).toBe(3);

    app.unmount();
  });

  test("a reorder MOVES the rows, keeping the component and the node", async () => {
    const app = await mount();
    await app.settle();
    const [, middle] = rowsIn(app.container);
    creates = destroys = 0;

    app.instance.items = ["c", "b", "a"];
    await app.settle();

    expect(app.container.textContent).toBe("cba");
    expect({ creates, destroys }).toEqual({ creates: 0, destroys: 0 });
    // The strongest form of it: `b`'s <li> is the same DOM node it was, so it moved rather than
    // being rewritten in place. A value is its own identity, and that is enough to pair by.
    expect(rowsIn(app.container)[1]).toBe(middle);

    app.unmount();
  });

  test("an append builds exactly one row", async () => {
    const app = await mount();
    await app.settle();
    creates = destroys = 0;

    app.instance.items = ["a", "b", "c", "d"];
    await app.settle();

    expect(app.container.textContent).toBe("abcd");
    expect({ creates, destroys }).toEqual({ creates: 1, destroys: 0 });

    app.unmount();
  });

  test("a list of other values builds its rows anew", async () => {
    // "a", "b", "c" become "x" three times: other keys, so other rows.
    const app = await mount();
    await app.settle();
    creates = destroys = 0;

    app.instance.items = ["x", "x", "x"];
    await app.settle();

    expect(app.container.textContent).toBe("xxx");
    expect(rowsIn(app.container)).toHaveLength(3);
    expect({ creates, destroys }).toEqual({ creates: 3, destroys: 3 });

    app.unmount();
  });

  /**
   * Held twice, the second occurrence is a second row: the first keeps its node — the first of its key — and the
   * second gets one of its own.
   */
  test("an item held once and then twice keeps its row, and gains exactly one", async () => {
    const app = await mount();
    await app.settle();
    app.instance.items = ["x"];
    await app.settle();
    const first = rowsIn(app.container)[0];
    creates = destroys = 0;

    app.instance.items = ["x", "x"];
    await app.settle();

    expect(app.container.textContent).toBe("xx");
    expect({ creates, destroys, kept: rowsIn(app.container)[0] === first, codes }).toEqual({
      creates: 1,
      destroys: 0,
      kept: true,
      codes: [],
    });

    // And back: the second row goes, the first stays.
    creates = destroys = 0;
    app.instance.items = ["x"];
    await app.settle();
    expect({ text: app.container.textContent, creates, destroys, kept: rowsIn(app.container)[0] === first }).toEqual({
      text: "x",
      creates: 0,
      destroys: 1,
      kept: true,
    });

    app.unmount();
  });

  test("dropping one of several equal items destroys exactly one", async () => {
    const app = await mount();
    await app.settle();
    app.instance.items = ["x", "x", "x"];
    await app.settle();
    creates = destroys = 0;

    app.instance.items = ["x", "x"];
    await app.settle();

    expect(app.container.textContent).toBe("xx");
    expect({ creates, destroys }).toEqual({ creates: 0, destroys: 1 });

    app.unmount();
  });

  test("null and a change of type are a change, not a crash", async () => {
    const app = await mount();
    await app.settle();
    creates = destroys = 0;

    app.instance.items = [1, 2, null, "x"];
    await app.settle();

    // Nothing in common with three strings, so every row is new — and `null` renders rather than
    // throwing on the way through an identity walk that reaches for `Object.keys`. Four built, the
    // three that were there torn down.
    expect(app.container.textContent).toBe("12nullx");
    expect({ creates, destroys }).toEqual({ creates: 4, destroys: 3 });

    app.unmount();
  });

  test("a primitive beside an object does not upset either", async () => {
    const app = await mount();
    await app.settle();
    creates = destroys = 0;

    app.instance.items = [{ id: 1 }, "mixed", 7];
    await app.settle();

    expect(rowsIn(app.container)).toHaveLength(3);
    expect(app.container.textContent).toContain("mixed");
    expect(app.container.textContent).toContain("7");

    app.unmount();
  });

  test("reports nothing: a value is its own key, and equal values are one value", async () => {
    // Three "x" share a key, and are no collision: RMD002 is for two different items under one key.
    const app = await mount();
    await app.settle();
    app.instance.items = ["c", "b", "a"];
    await app.settle();
    app.instance.items = ["x", "x", "x"];
    await app.settle();
    // A second value repeated after the first: each compared with its own, not with nothing.
    app.instance.items = ["x", "x", "y", "y"];
    await app.settle();
    app.instance.items = [1, null, "x"];
    await app.settle();
    // `NaN` is not `===` itself, and is still one value, as the list's own maps tell items apart.
    app.instance.items = [Number.NaN, Number.NaN];
    await app.settle();

    expect(codes).toEqual([]);

    app.unmount();
  });
});
