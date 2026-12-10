import { describe, expect, test, vi } from "vitest";
import { Component } from "../../base/Component";
import { state } from "../../base/decorators";
import { list } from "../../base/list";
import { renderPage } from "../../hydration/ssr";
import { hydrateRoot } from "../../hydration/hydrate";
import { instanceOf } from "../../test/setup";

/**
 * Two rows under one key on a HYDRATED page, as on a built one: each keeps the row it is.
 *
 * The diff marks a row's component region with the vnode it was written from, and a row that did not change keeps a
 * region as it is only when the mark is its own. A region hydration adopted carries no mark: it was once kept as it
 * was, so the first region of the key answered for whichever row asked first, and a reorder of the same two objects
 * showed them in the old order. It is reconciled now, which renders nothing for a row whose props are its own.
 */
type Line = { id: number; label: string };

let renders = 0;

class Cell extends Component<{ label: string }> {
  render() {
    renders++;
    return <li>{this.props.label}</li>;
  }
}

class Lines extends Component {
  @state rows: Line[] = [
    { id: 1, label: "a" },
    { id: 1, label: "b" },
  ];
  row(line: Line) {
    return <Cell key={line.id} label={line.label} />;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

class Distinct extends Lines {
  @state override rows: Line[] = [
    { id: 2, label: "c" },
    { id: 3, label: "d" },
  ];
}

const texts = (root: Element) => [...root.querySelectorAll("li")].map((li) => li.textContent);

describe("two component rows under one key, on a hydrated page", () => {
  test("show themselves in their new order when the same objects swap places", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const page = await renderPage(<Lines />);
    const element = document.createElement("div");
    document.body.appendChild(element);
    element.innerHTML = page.body;
    hydrateRoot(<Lines />, element);
    await Promise.resolve();
    const lines = instanceOf<Lines>(element.firstChild);
    expect(texts(element)).toEqual(["a", "b"]);

    lines.rows = [lines.rows[1], lines.rows[0]];
    await Promise.resolve();
    await Promise.resolve();

    expect(texts(element)).toEqual(["b", "a"]);
    element.remove();
    vi.restoreAllMocks();
  });

  /** Reconciled, an adopted region of a row that did not change renders nothing: its props are its own. */
  test("a row that did not change is not rendered again after hydration", async () => {
    const page = await renderPage(<Distinct />);
    const element = document.createElement("div");
    document.body.appendChild(element);
    element.innerHTML = page.body;
    hydrateRoot(<Distinct />, element);
    await Promise.resolve();
    const lines = instanceOf<Distinct>(element.firstChild);

    renders = 0;
    lines.rows = [lines.rows[1], lines.rows[0]];
    await Promise.resolve();
    await Promise.resolve();

    expect(texts(element)).toEqual(["d", "c"]);
    expect(renders).toBe(0);
    element.remove();
  });
});
