import { describe, test, expect } from "vitest";
import { getDOM } from "../test/setup";
import { Component, state } from "../index";
import { __template, __block, __attr, __on, __text, __retext, __ruled, __reruled } from "../jsx-runtime";

/**
 * A template's writer — what `@ramonda/build` writes beside its description (see `TemplateWriter` in
 * `core/block.ts`) — written here by hand, copied from what the compiler writes for the JSX above each. By
 * hand, so the suite reaches the writer whether or not it runs through the compiler.
 */

type Values = unknown[];
type State = { elements: Element[]; at: number };

/** `<p title={a} onclick={b}>x</p>` */
const TITLED = __template(
  {
    t: "p",
    d: [
      ["title", 0],
      ["onclick", 1],
    ],
    c: ["x"],
  },
  {
    create(r: Element, v: Values, s: State, o: boolean) {
      const e = s.elements;
      e[0] = r;
      __attr(r, "title", v[0], undefined, false);
      __on(r, "click", v[1], undefined, o);
    },
    update(s: State, v: Values, p: Values, o: boolean) {
      const e = s.elements;
      s.at = 0;
      __attr(e[0], "title", v[0], p[0], false);
      s.at = 1;
      __on(e[0], "click", v[1], p[1], o);
    },
  } as never,
);

/** `<input onclick={a} title={b} />` — an element with rules of its own, written through the attribute diff. */
const FIELD = __template(
  {
    t: "input",
    d: [
      ["onclick", 0],
      ["title", 1],
    ],
  },
  {
    create(r: Element, v: Values, s: State, o: boolean) {
      const e = s.elements;
      e[0] = r;
      __ruled(s as never, 0, v, o);
    },
    update(s: State, v: Values, p: Values, o: boolean) {
      s.at = 0;
      __reruled(s as never, 0, v, p, o);
    },
  } as never,
);

/** `<input onclick={a} defaultValue={b} />` — a field's default, written after the diff keeps its record. */
const DEFAULTED = __template(
  {
    t: "input",
    d: [
      ["onclick", 0],
      ["defaultValue", 1],
    ],
  },
  {
    create(r: Element, v: Values, s: State, o: boolean) {
      const e = s.elements;
      e[0] = r;
      __ruled(s as never, 0, v, o);
    },
    update(s: State, v: Values, p: Values, o: boolean) {
      s.at = 0;
      __reruled(s as never, 0, v, p, o);
    },
  } as never,
);

/** `<div><span title={a}>{t}</span><b aria-label={l}>x</b></div>` */
const TWO_SITES = __template(
  {
    t: "div",
    c: [
      { t: "span", d: [["title", 0]], h: 1 },
      { t: "b", d: [["aria-label", 2]], c: ["x"] },
    ],
  },
  {
    create(r: Element, v: Values, s: State, _o: boolean, w: unknown) {
      const e = s.elements,
        n1 = r.firstChild as Element,
        n2 = n1.nextSibling as Element;
      e[0] = n1;
      e[1] = n2;
      __attr(n1, "title", v[0], undefined, false);
      __text(s as never, 0, n1, v[1], w as never);
      __attr(n2, "aria-label", v[2], undefined, false);
    },
    update(s: State, v: Values, p: Values, _o: boolean, w: unknown) {
      const e = s.elements;
      s.at = 0;
      __attr(e[0], "title", v[0], p[0], false);
      s.at = 1;
      __retext(s as never, 0, e[0], v[1], p[1], w as never);
      s.at = 2;
      __attr(e[1], "aria-label", v[2], p[2], false);
    },
  } as never,
);

const unwritable = {
  toString(): string {
    throw new Error("no text");
  },
};

async function threw(settle: () => Promise<unknown>): Promise<boolean> {
  try {
    await settle();
    return false;
  } catch {
    return true;
  }
}

describe("an update a template's writer stops halfway", () => {
  test("is written again by the next one, even back to the values before it", async () => {
    class Card extends Component {
      @state values: unknown[] = ["x", "one", "fine"];
      render() {
        return <main>{__block(TWO_SITES, this.values)}</main>;
      }
    }
    const app = await getDOM<Card>(<Card />);
    await app.settle();
    // The first site takes the new values; the second throws.
    app.instance.values = ["y", "two", unwritable];
    const stopped = await threw(app.settle);
    app.instance.values = ["x", "one", "fine"];
    await app.settle();
    const span = app.container.querySelector("span") as HTMLElement;
    const b = app.container.querySelector("b") as HTMLElement;
    expect({ stopped, title: span.title, text: span.textContent, label: b.getAttribute("aria-label") }).toEqual({
      stopped: true,
      title: "x",
      text: "one",
      label: "fine",
    });
  });

  test("leaves a listener after the hole that threw as it was, and the next update swaps it once", async () => {
    const heard: string[] = [];
    const one = () => heard.push("one");
    const two = () => heard.push("two");
    class Card extends Component {
      @state values: unknown[] = ["a", one];
      render() {
        return <main>{__block(TITLED, this.values)}</main>;
      }
    }
    const app = await getDOM<Card>(<Card />);
    await app.settle();
    app.instance.values = [unwritable, two];
    const stopped = await threw(app.settle);
    app.instance.values = ["b", two];
    await app.settle();
    const p = app.container.querySelector("p") as HTMLElement;
    p.click();
    expect({ stopped, title: p.title, heard }).toEqual({ stopped: true, title: "b", heard: ["two"] });
  });

  test("keeps the old listener on when the DOM refuses the new one, and takes it off on the next update", async () => {
    const heard: string[] = [];
    const one = () => heard.push("one");
    const two = () => heard.push("two");
    class Card extends Component {
      @state values: unknown[] = ["a", one];
      render() {
        return <main>{__block(TITLED, this.values)}</main>;
      }
    }
    const app = await getDOM<Card>(<Card />);
    await app.settle();
    // Not an object: `addEventListener` throws before it adds anything.
    app.instance.values = ["a", "not a listener"];
    const stopped = await threw(app.settle);
    const p = app.container.querySelector("p") as HTMLElement;
    p.click();
    app.instance.values = ["a", two];
    await app.settle();
    p.click();
    expect({ stopped, heard }).toEqual({ stopped: true, heard: ["one", "two"] });
  });

  test("writes an element with rules of its own whole on the next update, whatever its values", async () => {
    const heard: string[] = [];
    const one = () => heard.push("one");
    const two = () => heard.push("two");
    class Form extends Component {
      @state values: unknown[] = [one, "a"];
      render() {
        return <main>{__block(FIELD, this.values)}</main>;
      }
    }
    const app = await getDOM<Form>(<Form />);
    await app.settle();
    // The diff puts on the new listener, then throws on the title: it keeps no record of the element.
    app.instance.values = [two, unwritable];
    const stopped = await threw(app.settle);
    // Back to the values before it: only a pass that reads the element again takes `two` off.
    app.instance.values = [one, "a"];
    await app.settle();
    const input = app.container.querySelector("input") as HTMLInputElement;
    input.click();
    expect({ stopped, title: input.title, heard }).toEqual({ stopped: true, title: "a", heard: ["one"] });
  });

  test("writes an element with rules of its own whole when it threw after its record was kept", async () => {
    const heard: string[] = [];
    const one = () => heard.push("one");
    const two = () => heard.push("two");
    class Form extends Component {
      @state values: unknown[] = [one, "a"];
      render() {
        return <main>{__block(DEFAULTED, this.values)}</main>;
      }
    }
    const app = await getDOM<Form>(<Form />);
    await app.settle();
    // The listener hole comes first: `two` goes on, then the default throws as it is written.
    app.instance.values = [two, unwritable];
    const stopped = await threw(app.settle);
    app.instance.values = [one, "a"];
    await app.settle();
    const input = app.container.querySelector("input") as HTMLInputElement;
    input.click();
    expect({ stopped, value: input.getAttribute("value"), heard }).toEqual({
      stopped: true,
      value: "a",
      heard: ["one"],
    });
  });
});

/** `<div><p className={a} title={b} data-n={c} aria-expanded={d} hidden={e} /><label htmlFor={f}>x</label>
 * <svg viewBox="0 0 1 1"><circle className={g} r={h} /></svg><a href={i}>{j}</a></div>` */
const KINDS = {
  t: "div",
  c: [
    {
      t: "p",
      d: [
        ["className", 0],
        ["title", 1],
        ["data-n", 2],
        ["aria-expanded", 3],
        ["hidden", 4],
      ],
    },
    { t: "label", d: [["htmlFor", 5]], c: ["x"] },
    {
      t: "svg",
      a: { viewBox: "0 0 1 1" },
      c: [
        {
          t: "circle",
          d: [
            ["className", 6],
            ["r", 7],
          ],
        },
      ],
    },
    { t: "a", d: [["href", 8]], h: 9 },
  ],
} as const;

const KINDS_WRITTEN = __template(
  KINDS as never,
  {
    create(r: Element, v: Values, s: State, _o: boolean, w: unknown) {
      const e = s.elements,
        n1 = r.firstChild as Element,
        n2 = n1.nextSibling as Element,
        n3 = n2.nextSibling as Element,
        n4 = n3.firstChild as Element,
        n5 = n3.nextSibling as Element;
      e[0] = n1;
      e[1] = n2;
      e[2] = n4;
      e[3] = n5;
      __attr(n1, "className", v[0], undefined, false);
      __attr(n1, "title", v[1], undefined, false);
      __attr(n1, "data-n", v[2], undefined, false);
      __attr(n1, "aria-expanded", v[3], undefined, false);
      __attr(n1, "hidden", v[4], undefined, false);
      __attr(n2, "htmlFor", v[5], undefined, false);
      __attr(n4, "className", v[6], undefined, true);
      __attr(n4, "r", v[7], undefined, true);
      __attr(n5, "href", v[8], undefined, false);
      __text(s as never, 3, n5, v[9], w as never);
    },
    update(s: State, v: Values, p: Values, _o: boolean, w: unknown) {
      const e = s.elements;
      s.at = 0;
      __attr(e[0], "className", v[0], p[0], false);
      s.at = 1;
      __attr(e[0], "title", v[1], p[1], false);
      s.at = 2;
      __attr(e[0], "data-n", v[2], p[2], false);
      s.at = 3;
      __attr(e[0], "aria-expanded", v[3], p[3], false);
      s.at = 4;
      __attr(e[0], "hidden", v[4], p[4], false);
      s.at = 5;
      __attr(e[1], "htmlFor", v[5], p[5], false);
      s.at = 6;
      __attr(e[2], "className", v[6], p[6], true);
      s.at = 7;
      __attr(e[2], "r", v[7], p[7], true);
      s.at = 8;
      __attr(e[3], "href", v[8], p[8], false);
      s.at = 9;
      __retext(s as never, 3, e[3], v[9], p[9], w as never);
    },
  } as never,
);
const KINDS_READ = __template(KINDS as never);

describe("a template's writer and its description", () => {
  test("leave the same page through every kind of value, step by step", async () => {
    const url = new URL("https://example.test/?q=1");
    const steps: unknown[][] = [
      ["a", "t", 1, false, false, "f", "c", 1, url, "one"],
      // Taken away; a number's string; a boolean attribute on; the same URL, changed in place; a number.
      [null, undefined, "1", true, true, null, null, 2, url, 2],
      ["b", "t2", 0, null, false, "g", "d", null, url, "three"],
    ];
    const pages = async (template: unknown): Promise<string[]> => {
      class Page extends Component {
        @state values: unknown[] = steps[0].slice();
        render() {
          return <main>{__block(template as never, this.values)}</main>;
        }
      }
      url.searchParams.set("q", "1");
      const app = await getDOM<Page>(<Page />);
      await app.settle();
      const seen = [app.container.innerHTML];
      for (let i = 1; i < steps.length; i++) {
        url.searchParams.set("q", String(i + 1));
        app.instance.values = steps[i].slice();
        await app.settle();
        seen.push(app.container.innerHTML);
      }
      return seen;
    };
    const written = await pages(KINDS_WRITTEN);
    const read = await pages(KINDS_READ);
    expect(written).toEqual(read);
    // And what the two agree on is the page meant: a step that wrote nothing would agree as well.
    const attributes = (html: string, selector: string): Record<string, string> => {
      const host = document.createElement("div");
      host.innerHTML = html;
      const element = host.querySelector(selector) as Element;
      return Object.fromEntries(Array.from(element.attributes, (a) => [a.name, a.value]));
    };
    expect(
      written.map((html) => ({
        p: attributes(html, "p"),
        label: attributes(html, "label"),
        circle: attributes(html, "circle"),
        a: [attributes(html, "a").href, html.match(/<a [^>]*>([^<]*)</)?.[1]],
      })),
    ).toEqual([
      {
        p: { class: "a", title: "t", "data-n": "1", "aria-expanded": "false" },
        label: { for: "f" },
        circle: { class: "c", r: "1" },
        a: ["https://example.test/?q=1", "one"],
      },
      {
        p: { "data-n": "1", "aria-expanded": "true", hidden: "" },
        label: {},
        circle: { r: "2" },
        a: ["https://example.test/?q=2", "2"],
      },
      {
        p: { class: "b", title: "t2", "data-n": "0" },
        label: { for: "g" },
        circle: { class: "d" },
        a: ["https://example.test/?q=3", "three"],
      },
    ]);
  });
});
