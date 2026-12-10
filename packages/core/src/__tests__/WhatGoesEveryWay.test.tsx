import { describe, test, expect, vi } from "vitest";
import { getDOM } from "../test/setup";
import {
  Component,
  state,
  mounted,
  destroyed,
  createRef,
  bootstrap,
  unmount,
  list,
  Portal,
  ErrorBoundary,
} from "../index";

/**
 * Every way a node goes, with every kind of node in what goes. The same content goes each way twice: an element
 * with a ref, a component standing directly in it and one inside a nested element. Once it is on the page, app
 * code puts a span of its own into it and mounts a root there; the second time, it also puts back the element
 * the first time's ref pointed at, kept from then, and mounts a root in it.
 *
 * Each `@destroyed` is recorded with what the ref reads in it, and then the ref after the content went. Every
 * way gives the same answer: each component goes once, in the order they stand on the page, each finds the ref
 * still set, and the ref is cleared after them.
 */

const log: string[] = [];
const box = createRef<HTMLDivElement>();

class Spy extends Component<{ name: string }> {
  @destroyed gone() {
    log.push(`${this.props.name}:${box.current ? "div" : "null"}`);
  }
  render() {
    return <em>{this.props.name}</em>;
  }
}

/** `key` for a list row's, which carries one. */
function content(key?: number) {
  return (
    <div key={key} ref={box}>
      <Spy name="direct" />
      <p>
        <Spy name="nested" />
      </p>
    </div>
  );
}

class Holder extends Component {
  render() {
    return content();
  }
}

class Aimed extends Component {
  @state tick = 0;
  slot: Element = document.createElement("div");
  own = createRef<HTMLElement>();
  portal = this.use(Portal, (self: Aimed) => ({ children: content(), target: self.tick >= 0 ? self.slot : self.slot }));
  @mounted({ env: "client" }) aim() {
    if (this.own.current) this.slot = this.own.current;
    this.tick++;
  }
  render() {
    return <section ref={this.own} />;
  }
}

class Thrower extends Component {
  render(): never {
    throw new Error("thrown on purpose");
  }
}

function fallback() {
  return <i>fallback</i>;
}

type Shape = (shown: boolean, page: Page) => unknown;

class Page extends Component<{ shape: Shape }> {
  @state shown = false;
  @state items: number[] = [];
  row(item: number) {
    return content(item);
  }
  render() {
    return <main>{this.props.shape(this.shown, this)}</main>;
  }
}

const shapes: Record<string, Shape> = {
  "replaced by another element": (shown) => (shown ? content() : <p />),
  removed: (shown) => (shown ? content() : null),
  "a component's root": (shown) => (shown ? <Holder /> : null),
  "inside an element that goes": (shown) => (shown ? <section>{content()}</section> : null),
  "a component inside an element that goes": (shown) =>
    shown ? (
      <section>
        <Holder />
      </section>
    ) : null,
  "a list row": (_, page) => list(page.items, page.row),
  "the element a portal renders into": (shown) => (shown ? <Aimed /> : null),
  "with a sibling that throws in the same pass": (shown) => [
    shown ? content() : null,
    <ErrorBoundary fallback={fallback}>{shown ? null : <Thrower />}</ErrorBoundary>,
  ],
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function cycles(show: (on: boolean) => Promise<void> | void): Promise<string[]> {
  const out: string[] = [];
  let kept: HTMLDivElement | undefined;
  for (let cycle = 1; cycle <= 2; cycle++) {
    log.length = 0;
    await show(true);
    const shown = box.current;
    if (!shown) {
      out.push(`cycle ${cycle}: nothing shown`);
      continue;
    }
    const span = document.createElement("span");
    shown.appendChild(span);
    bootstrap(<Spy name="hand" />, span);
    if (kept !== undefined) {
      shown.appendChild(kept);
      kept.textContent = "";
      bootstrap(<Spy name="kept" />, kept);
    }
    kept = shown as HTMLDivElement;
    await show(false);
    await settle();
    log.push(`ref:${box.current ? "set" : "null"}`);
    out.push(`cycle ${cycle}: ${log.join(" ")}`);
  }
  return out;
}

/** The same two times, in one run of code: nothing between them waits. */
function cyclesNow(show: (on: boolean) => void): string[] {
  const out: string[] = [];
  let kept: HTMLDivElement | undefined;
  for (let cycle = 1; cycle <= 2; cycle++) {
    log.length = 0;
    show(true);
    const shown = box.current as HTMLDivElement;
    const span = document.createElement("span");
    shown.appendChild(span);
    bootstrap(<Spy name="hand" />, span);
    if (kept !== undefined) {
      shown.appendChild(kept);
      kept.textContent = "";
      bootstrap(<Spy name="kept" />, kept);
    }
    kept = shown;
    show(false);
    log.push(`ref:${box.current ? "set" : "null"}`);
    out.push(`cycle ${cycle}: ${log.join(" ")}`);
  }
  return out;
}

const FIRST = "direct:div nested:div hand:div ref:null";
const SECOND = "direct:div nested:div hand:div kept:div ref:null";

describe("what goes, every way it goes", () => {
  test.each(Object.entries(shapes))("%s", async (_, shape) => {
    const app = await getDOM<Page>(<Page shape={shape} />);
    const seen = await cycles(async (on) => {
      app.instance.shown = on;
      app.instance.items = on ? [1] : [];
      await app.settle();
      await settle();
    });
    expect(seen).toEqual([`cycle 1: ${FIRST}`, `cycle 2: ${SECOND}`]);
  });

  test("the root, unmounted", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const seen = await cycles(async (on) => {
      if (on) bootstrap(<Holder />, root);
      else unmount(root);
      await settle();
    });
    root.remove();
    expect(seen).toEqual([`cycle 1: ${FIRST}`, `cycle 2: ${SECOND}`]);
  });

  test("the root, unmounted and mounted again in one run of code", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const seen = cyclesNow((on) => {
      if (on) bootstrap(<Holder />, root);
      else unmount(root);
    });
    root.remove();
    expect(seen).toEqual([`cycle 1: ${FIRST}`, `cycle 2: ${SECOND}`]);
  });

  // A test runner's fake timers can take `queueMicrotask` too, as Jest's do.
  test("the root, unmounted, with `queueMicrotask` faked", async () => {
    vi.useFakeTimers({ toFake: ["queueMicrotask"] });
    try {
      const root = document.createElement("div");
      document.body.appendChild(root);
      const seen = await cycles(async (on) => {
        if (on) bootstrap(<Holder />, root);
        else unmount(root);
        await settle();
      });
      root.remove();
      expect(seen).toEqual([`cycle 1: ${FIRST}`, `cycle 2: ${SECOND}`]);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * A node is let go of once a commit. What is let go of and then put back in the same commit, by a `@destroyed`
 * that runs later in it, is let go of again when it goes: whatever is mounted into it is mounted by a commit of
 * its own, so the mark it carries is an earlier commit's.
 */
describe("put back in the commit that let it go", () => {
  test.each([
    ["into an element that stays", false],
    ["into an element the same commit takes away", true],
  ])("%s", async (_, intoWhatGoes) => {
    const order: string[] = [];
    const stage = createRef<HTMLElement>();
    const stays = createRef<HTMLElement>();
    let element: HTMLElement | undefined;

    class Widget extends Component {
      @destroyed gone() {
        order.push("widget");
      }
      render() {
        return <b>widget</b>;
      }
    }
    class First extends Component {
      own = createRef<HTMLDivElement>();
      @mounted keep() {
        element = this.own.current as HTMLDivElement;
      }
      render() {
        return <div ref={this.own}>first</div>;
      }
    }
    // Later on the page than `First`, so its `@destroyed` runs after `First`'s element was let go of.
    class Mover extends Component {
      @destroyed leave() {
        const into = (intoWhatGoes ? stage.current : stays.current) as HTMLElement;
        const moved = element as HTMLElement;
        into.appendChild(moved);
        moved.textContent = "";
        bootstrap(<Widget />, moved);
        order.push("mover");
      }
      render() {
        return <i>mover</i>;
      }
    }
    class Stage extends Component {
      @state shown = true;
      render() {
        return (
          <main>
            <div ref={stays} />
            {this.shown ? <First /> : null}
            {this.shown ? <Mover /> : null}
            {this.shown ? (
              <aside>
                <section ref={stage} />
              </aside>
            ) : null}
          </main>
        );
      }
    }

    const app = await getDOM<Stage>(<Stage />);
    app.instance.shown = false;
    await app.settle();
    await settle();
    expect(order).toEqual(["mover", "widget"]);
  });
});
