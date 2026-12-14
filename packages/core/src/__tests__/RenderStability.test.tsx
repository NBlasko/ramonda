import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { getDOM } from "../test/setup";
import { Component } from "../base/Component";
import { Hook } from "../base/Hook";
import type { RamondaNode } from "../types/vdom";
import { list } from "../base/list";
import { compute, memoized, state } from "../base/decorators";
import { resetDiagnostics } from "../debug/diagnostics";
import { configureDev } from "../index";

/**
 * RMD020 — the development build renders every component twice and reports what
 * came out different.
 *
 * Two calls in the SAME tick, with no state change between them, cannot confuse
 * "created in place" with "genuinely changed": any difference was built by the
 * render itself. That is what makes this precise where comparing against the
 * previous render is not.
 *
 * The framework's own suites turn the check off (see `test/setup.ts` — they log
 * from `render()` to observe order, which is the very impurity this reports), so
 * these tests turn it back on for themselves.
 */

let logs: string[] = [];

beforeEach(() => {
  configureDev({ strictRender: true });
  resetDiagnostics();
  logs = [];
  // `ramondaLog` writes on console.log — that is the devtools Logs channel too.
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
});

afterEach(() => {
  configureDev({ strictRender: false });
  vi.restoreAllMocks();
});

function reported(): string {
  return logs.join("\n");
}

describe("RMD020 — values built inside render()", () => {
  test("an inline handler is reported, and named", async () => {
    class Panel extends Component {
      @state count = 0;
      render() {
        return (
          <button type="button" onclick={() => this.count++}>
            {String(this.count)}
          </button>
        );
      }
    }

    await getDOM<Panel>(<Panel />);

    expect(reported()).toContain("RMD020");
    expect(reported()).toContain("onclick");
    // The source is identical between the two calls — only the identity is fresh,
    // which is exactly how "built in place" is told apart from "a different value".
    expect(reported()).toContain("the source is the same");
  });

  /**
   * **A prop named `css` is a prop, and it was the one name this check could not see.**
   *
   * The exemption was written when the framework had a `css` prop of its own: a block was a MAP, the
   * value was generated per element and applied and dropped, so a fresh identity for it meant
   * nothing to anybody. None of that is true now. A block is a string — not a fresh object at all —
   * and `css` is what [the reader page](/style-blocks/prop) calls a COMPONENT's own prop for the
   * styles it accepts. So the one name most likely to carry a block was the one name never compared.
   *
   * Measured before the exemption went, with the identical value under two names: `sx` reported
   * `RMD020` and `css` was silent.
   */
  test("a fresh object on a prop named `css` is reported like any other", async () => {
    class Chip extends Component<{ css?: unknown }> {
      render() {
        return <span>x</span>;
      }
    }
    class Panel extends Component {
      render() {
        return <Chip css={{ a: 1 }} />;
      }
    }

    await getDOM<Panel>(<Panel />);

    expect(reported()).toContain("RMD020");
    expect(reported()).toContain("css");
  });

  test("a bound method is not reported", async () => {
    class Panel extends Component {
      @state count = 0;
      bump() {
        this.count++;
      }
      render() {
        return (
          <button type="button" onclick={this.bump}>
            {String(this.count)}
          </button>
        );
      }
    }

    await getDOM<Panel>(<Panel />);
    expect(reported()).not.toContain("RMD020");
  });

  test("@memoized is not reported — it is the cure, not the disease", async () => {
    class Row extends Component {
      @state selected = 0;

      @memoized
      select(id: number) {
        return () => {
          this.selected = id;
        };
      }

      render() {
        return (
          <ul>
            <li onclick={this.select(1)}>one</li>
            <li onclick={this.select(2)}>two</li>
          </ul>
        );
      }
    }

    await getDOM<Row>(<Row />);
    // Same arguments, same function back — so the second render produces identical
    // identities and the check passes it.
    expect(reported()).not.toContain("RMD020");
  });

  test("an inline object prop is reported", async () => {
    class Card extends Component<{ conf: unknown }> {
      render() {
        return <i>card</i>;
      }
    }
    class Panel extends Component {
      render() {
        return <Card conf={{ color: "red" }} />;
      }
    }

    await getDOM<Panel>(<Panel />);

    expect(reported()).toContain("RMD020");
    expect(reported()).toContain("conf");
    expect(reported()).toContain("new object or array");
  });

  /**
   * A `style` object on an ELEMENT, rebuilt with the same contents, costs no DOM write: the diff
   * writes the style as text and compares the text. Measured with a MutationObserver and a spy on the
   * `cssText` setter over ten renders — 0 writes for an object rebuilt each render, 0 for a held one,
   * 10 for a style whose value moved. An element is not a component, so nothing re-renders either.
   * Reported, it sent a reader to move it into a `@compute` for nothing.
   */
  test("a style object on an element, rebuilt with the same contents, is not reported", async () => {
    class Panel extends Component {
      render() {
        return <div style={{ color: "red" }}>hi</div>;
      }
    }

    await getDOM<Panel>(<Panel />);
    expect(reported()).not.toContain("RMD020");
  });

  test("but one whose contents differ between two renders still is — it is not a function of state", async () => {
    class Panel extends Component {
      render() {
        return <div style={{ width: `${Math.random()}px` }}>hi</div>;
      }
    }

    await getDOM<Panel>(<Panel />);
    expect(reported()).toContain("RMD020");
    expect(reported()).toContain("style");
  });

  test("a @compute holding the object is not reported", async () => {
    class Panel extends Component {
      @state red = true;

      @compute get style() {
        return { color: this.red ? "red" : "blue" };
      }

      render() {
        return <div style={this.style}>hi</div>;
      }
    }

    await getDOM<Panel>(<Panel />);
    // The second read is a cache hit, so the identity is stable — which is the fix
    // the report points at.
    expect(reported()).not.toContain("RMD020");
  });

  test("a non-deterministic render is reported without waiting for hydration", async () => {
    class Clock extends Component {
      render() {
        return <span data-at={String(Math.random())}>now</span>;
      }
    }

    await getDOM<Clock>(<Clock />);

    expect(reported()).toContain("RMD020");
    expect(reported()).toContain("does not come from state");
  });

  test("a rebuilt list `each` is reported", async () => {
    const source = [
      { id: 1, label: "a" },
      { id: 2, label: "b" },
    ];

    class Table extends Component {
      render() {
        return (
          <ul>
            {/* A fresh array of fresh objects every render — RMD020's case. */}
            {list(
              source.map((row) => ({ ...row })),
              (row: { label: string }) => (
                <li key={row.label}>{row.label}</li>
              ),
            )}
          </ul>
        );
      }
    }

    await getDOM<Table>(<Table />);

    expect(reported()).toContain("RMD020");
    expect(reported()).toContain("every row's callback runs again on every render");
    /**
     * And it says WHICH value in words. The second trial read `div[0].list.each` as the row callback —
     * the thing called for "each" row — and went looking at inline callbacks; it was the items array.
     * The fix it needed was `@compute` on the getter that builds them, so that is named too.
     */
    expect(reported()).toContain("passes `list()` a new array of items on every render");
    expect(reported()).toContain("`@compute` getter");
    expect(reported()).not.toContain(".list.each");
  });

  test("a stable list `each` is not reported", async () => {
    const source = [
      { id: 1, label: "a" },
      { id: 2, label: "b" },
    ];

    class Table extends Component {
      render() {
        return (
          <ul>
            {list(source, (row: { label: string }) => (
              <li key={row.label}>{row.label}</li>
            ))}
          </ul>
        );
      }
    }

    await getDOM<Table>(<Table />);
    /**
     * Nothing at all — and the mapper is the interesting half of that. `render` is a
     * fresh arrow on every render here, and it is SUPPOSED to be: the engine reuses
     * an item scope on `existing.item === item && !existing.dirty`, so a mapper's
     * identity is never compared and a fresh one re-invokes nothing. Reporting it
     * would put a warning on every list in an app.
     */
    expect(reported()).not.toContain("RMD020");
  });

  test("it reports once per place, not once per render", async () => {
    class Panel extends Component {
      @state count = 0;
      render() {
        return (
          <button type="button" onclick={() => this.count++}>
            {String(this.count)}
          </button>
        );
      }
    }

    const { instance, settle } = await getDOM<Panel>(<Panel />);
    instance.count = 1;
    await settle();
    instance.count = 2;
    await settle();

    const occurrences = reported().split("RMD020").length - 1;
    // Three renders, one report: `diagnose` dedupes by code + source, which is what
    // makes checking every render livable.
    expect(occurrences).toBe(1);
  });

  test("branches are covered, because every render is checked", async () => {
    class Panel extends Component {
      @state open = false;
      render() {
        return (
          <div>
            {this.open ? (
              <button type="button" onclick={() => (this.open = false)}>
                close
              </button>
            ) : null}
          </div>
        );
      }
    }

    const { instance, settle } = await getDOM<Panel>(<Panel />);
    // Nothing yet: the handler does not exist while the branch is not taken. This
    // is the case "check only the first render" would have missed forever.
    expect(reported()).not.toContain("RMD020");

    instance.open = true;
    await settle();

    expect(reported()).toContain("RMD020");
    expect(reported()).toContain("onclick");
  });

  test("the report names the component", async () => {
    class Card extends Component<{ conf: unknown }> {
      render() {
        return <i>card</i>;
      }
    }
    class VeryParticularPanel extends Component {
      render() {
        return <Card conf={{ color: "red" }} />;
      }
    }

    await getDOM<VeryParticularPanel>(<VeryParticularPanel />);
    expect(reported()).toContain("VeryParticularPanel");
  });
});

describe("what is deliberately NOT checked", () => {
  test("a hook's props bag is not reported, however it is rebuilt", async () => {
    /**
     * The callback form of `this.use(Hook, …)` exists in order to re-run on every
     * owner render — that is its contract. So the bag is a fresh object by design and
     * so are the values in it: a fetcher closing over `self.props.id` cannot be a
     * stable function, and a query key is an array literal that `@ramonda/query`
     * handles on purpose.
     *
     * This check was implemented and then removed after auditing what it said about
     * real code: a warning per hook per app with no action behind it. The churn is
     * real and documented (a `@compute` bag is the cure when an effect reads it), but
     * it is not this diagnostic's business.
     */
    class Sink extends Hook<{ config: { size: number }; items: number[] }> {
      get size(): number {
        return this.props.config.size + this.props.items.length;
      }
    }

    class Panel extends Component {
      @state size = 1;
      sink = this.use(Sink, (self: Panel) => ({
        config: { size: self.size },
        items: [1, 2, 3],
      }));

      render() {
        return <div>{String(this.sink.size)}</div>;
      }
    }

    await getDOM<Panel>(<Panel />);
    expect(reported()).not.toContain("RMD020");
  });

  test("a vnode passed as a prop is walked, not called an object built in place", async () => {
    // JSX IS a fresh object every render — `onLoading={<p>…</p>}` cannot be otherwise.
    // What still counts is an inline handler INSIDE it.
    class Panel extends Component<{ slot: RamondaNode }> {
      render() {
        return <div>{this.props.slot}</div>;
      }
    }

    class Clean extends Component {
      render() {
        return <Panel slot={<span>steady</span>} />;
      }
    }

    await getDOM<Clean>(<Clean />);
    expect(reported()).not.toContain("RMD020");
  });
});

describe("the switch", () => {
  test("nothing is checked when it is off", async () => {
    configureDev({ strictRender: false });

    class Card extends Component<{ conf: unknown }> {
      render() {
        return <i>card</i>;
      }
    }
    class Panel extends Component {
      render() {
        return <Card conf={{ color: "red" }} />;
      }
    }

    await getDOM<Panel>(<Panel />);
    expect(reported()).not.toContain("RMD020");
  });

  /**
   * An attribute nested past `valueEqual`'s default depth, holding a value that is not a function of
   * state. The comparison used to stop at two levels and answer "different" without looking, and the
   * report then said the value was "rebuilt with the same contents" and recommended a `@compute` —
   * for a `performance.now()`. `debug/purityGuard.ts` does not watch clocks and says why, so nothing
   * else here would have caught it.
   */
  test("a deep attribute that is not a function of state is named as one", async () => {
    class Panel extends Component {
      render() {
        return <p data-x={{ a: { b: { c: performance.now() } } } as never}>x</p>;
      }
    }

    await getDOM<Panel>(<Panel />);

    expect(logs.join("\n")).toContain("produced a different value for");
    expect(logs.join("\n")).not.toContain("with the same contents");
    // And the descent names the leaf that actually moved, rather than the whole attribute.
    expect(logs.join("\n")).toContain("data-x.a.b.c");
  });

  /**
   * The other half of "an inline object prop is reported", and it was silent.
   *
   * `classify` asked `isPlainObject`, which is `Object.prototype`-or-null and nothing else, so a
   * value with a prototype fell through to "this difference says nothing" — measured, `new Date()`
   * was reported in no position at all: not as a prop, not as an attribute, not as a child. Two
   * files claimed the opposite ("RMD020, every time (a fresh object has a fresh identity)"), which
   * is the worst kind of wrong: a gap documented as covered.
   */
  describe("a value with a prototype, constructed in render()", () => {
    class Sink extends Component<{ at?: unknown }> {
      render() {
        return <span>sink</span>;
      }
    }

    // Declared out here on purpose. A `class` expression written INSIDE the render is a different
    // constructor every time, so its instances do not share a prototype and the check calls that
    // non-determinism — which is right, and is not what this test is about.
    class Point {
      x = 1;
    }

    test.each([
      ["a Date", () => new Date()],
      ["a Map", () => new Map([["a", 1]])],
      ["a Set", () => new Set([1])],
      ["a class instance", () => new Point()],
    ])("%s prop is reported as fresh, not as changed", async (_name, make) => {
      class Panel extends Component {
        render() {
          return <Sink at={make()} />;
        }
      }

      await getDOM<Panel>(<Panel />);

      expect(reported()).toContain("RMD020");
      expect(reported()).toContain("Sink.at");
      expect(reported()).toContain("constructs a new object");
      // Its contents are never read — `valueEqual` walks own enumerable keys and a `Map`'s
      // entries are not those — so the report must not pretend to know they matched.
      expect(reported()).not.toContain("with the same contents");
    });

    test("the same Date held in a field is not reported", async () => {
      class Panel extends Component {
        readonly at = new Date();
        render() {
          return <Sink at={this.at} />;
        }
      }

      await getDOM<Panel>(<Panel />);

      expect(reported()).not.toContain("RMD020");
    });

    test("two different constructors in one tick is non-determinism, not a rebuild", async () => {
      let flip = false;
      class Panel extends Component {
        render() {
          flip = !flip;
          return <Sink at={flip ? new Date() : new Map()} />;
        }
      }

      await getDOM<Panel>(<Panel />);

      expect(reported()).toContain("produced a different value for");
    });
  });

  /**
   * An inline function inside an object prop, which the check used to mis-name.
   *
   * Measured: `cfg={{ fn: () => 1 }}` was reported as *"produced a different value … so the value
   * does not come from state"*, under advice to move a `new Date()` or a `Math.random()` into
   * `@created`. The two bags differ only in a closure's identity — the thorough compare is right
   * to call them different, and the report was wrong about why. So a differing plain-object prop
   * is now DESCENDED into, and each key answers for itself.
   */
  describe("descending into an object prop that is not the same", () => {
    class Sink extends Component<{ cfg?: unknown }> {
      render() {
        return <span>sink</span>;
      }
    }

    test("an inline function inside it is named as a handler, at its own key", async () => {
      class Panel extends Component {
        render() {
          return <Sink cfg={{ label: "steady", fn: () => 1 }} />;
        }
      }

      await getDOM<Panel>(<Panel />);

      expect(reported()).toContain("cfg.fn");
      expect(reported()).toContain("the source is the same");
      // Not on `does not come from state`: RMD020's SPEC ends with that phrase, so it is in every
      // report this check ever writes. The DETAIL sentence is the one that names the verdict.
      expect(reported()).not.toContain("produced a different value for");
    });

    test("a different set of keys is still non-determinism", async () => {
      let flip = false;
      class Panel extends Component {
        render() {
          flip = !flip;
          return <Sink cfg={flip ? { a: 1 } : { a: 1, b: 2 }} />;
        }
      }

      await getDOM<Panel>(<Panel />);

      // Descending compares the keys of the FIRST bag, so it would walk straight past an extra
      // one. Two calls in a tick that disagree about a bag's shape are not rebuilding it.
      expect(reported()).toContain("produced a different value for");
    });

    test("an array of column definitions names the function inside one", async () => {
      // The shape this matters most for. `cols` differs only because a closure inside item 0 does,
      // and reporting the array from outside sent the reader looking for randomness.
      class Panel extends Component {
        render() {
          return <Sink cfg={[{ key: "name", render: () => 1 }] as never} />;
        }
      }

      await getDOM<Panel>(<Panel />);

      expect(reported()).toContain("cfg[0].render");
      expect(reported()).toContain("the source is the same");
      expect(reported()).not.toContain("produced a different value for");
    });

    test("an array whose length disagrees is non-determinism", async () => {
      let flip = false;
      class Panel extends Component {
        render() {
          flip = !flip;
          return <Sink cfg={(flip ? [1] : [1, 2]) as never} />;
        }
      }

      await getDOM<Panel>(<Panel />);

      expect(reported()).toContain("produced a different value for");
    });

    test("a `children` key one level down is a key, not a tree", async () => {
      // `children` is skipped only in an element's own attributes, where it is a vnode tree
      // walked separately. In somebody's config object it is an ordinary name.
      class Panel extends Component {
        render() {
          return <Sink cfg={{ steady: 1, children: () => 2 }} />;
        }
      }

      await getDOM<Panel>(<Panel />);

      expect(reported()).toContain("cfg.children");
    });
  });

  test("render really does run twice while it is on", async () => {
    let renders = 0;

    class Panel extends Component {
      render() {
        renders++;
        return <div>hi</div>;
      }
    }

    await getDOM<Panel>(<Panel />);

    // The honest cost, and the honest hazard: a render with a side effect runs it
    // twice. RMD001 already makes a state write there an error; anything else is
    // the check working, not a malfunction.
    expect(renders).toBe(2);
  });
});
