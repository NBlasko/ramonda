import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { getDOM } from "../test/setup";
import { renderToString } from "../hydration/ssr";
import { hydrateRoot } from "../hydration/hydrate";
import { state, mounted, deferHydration } from "../base/decorators";
import { Component } from "../base/Component";
import { createRef } from "../base/Ref";
import { list } from "../base/list";

/**
 * A node some other code puts into an element the render owns — a chart library's `<canvas>` in a
 * `<div ref>` — stays there through the renders after it, on a page the client built and on one it
 * adopted from the server alike.
 *
 * The two used to differ. A render remembers the children it placed in an element, so a child it did
 * not place is not its business; hydration remembered nothing, so the first update after it read the
 * page and took out the `<canvas>` as a child the render no longer names. Measured before the fix: the
 * adopted page lost it in six of the nine shapes below and in the deferred one without the compiler, and
 * in three of the nine with it.
 */

/** The component under test, set when it mounts, so each case can change its state. */
let current: Library | undefined;

/** Where the library puts its node: after the element's own children, or before them. */
let where: "append" | "prepend" = "append";

/** True while the server renders, for the one case whose server markup differs from the client's. */
let onServer = false;

/** Lets `Deferred` hydrate. */
let release: () => void = () => {};

/** A component handing one of its elements to a library that is not Ramonda. */
abstract class Library extends Component {
  @state n = 0;
  host = createRef<HTMLDivElement>();

  @mounted({ env: "client" })
  start() {
    current = this;
    const canvas = document.createElement("canvas");
    const host = this.host.current!;
    if (where === "append") host.appendChild(canvas);
    else host.insertBefore(canvas, host.firstChild);
  }
}

class Empty extends Library {
  render() {
    return <div ref={this.host} title={String(this.n)} />;
  }
}

class OwnElement extends Library {
  render() {
    return (
      <div ref={this.host}>
        <b>{this.n}</b>
      </div>
    );
  }
}

class OwnText extends Library {
  render() {
    return <div ref={this.host}>{String(this.n)}</div>;
  }
}

class TwoTexts extends Library {
  render() {
    return (
      <div ref={this.host}>
        {`a${this.n}`}
        {`b${this.n}`}
      </div>
    );
  }
}

class Conditional extends Library {
  render() {
    return <div ref={this.host}>{this.n === 1 ? <i>shown</i> : null}</div>;
  }
}

class Reordered extends Library {
  render() {
    const x = <i key="x">x</i>;
    const y = <b key="y">y</b>;
    return <div ref={this.host}>{this.n === 1 ? [x, y] : [y, x]}</div>;
  }
}

class Label extends Component<{ n: number }> {
  render() {
    return <b>{this.props.n}</b>;
  }
}

class OwnComponent extends Library {
  render() {
    return (
      <div ref={this.host}>
        <Label n={this.n} />
      </div>
    );
  }
}

class OwnList extends Library {
  row(k: number) {
    return <i key={k}>{k}</i>;
  }
  render() {
    return <div ref={this.host}>{list(this.n === 1 ? [1, 2] : [1], this.row)}</div>;
  }
}

class Nested extends Library {
  render() {
    return (
      <section>
        <div>
          <div ref={this.host}>{this.n === 1 ? "one" : null}</div>
        </div>
      </section>
    );
  }
}

class Deferred extends Library {
  @deferHydration
  wait() {
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  }
  render() {
    return <div ref={this.host} title={String(this.n)} />;
  }
}

const shapes = [Empty, OwnElement, OwnText, TwoTexts, Conditional, Reordered, OwnComponent, OwnList, Nested];

/** Every pending render, `@mounted` and timer the cases start. */
async function flush() {
  for (let i = 0; i < 4; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Two updates, the second undoing the shape the first made, and what the host holds after each. */
async function update(read: () => unknown) {
  const seen = [];
  for (const n of [1, 2]) {
    current!.n = n;
    await flush();
    seen.push(read());
  }
  return seen;
}

/** Served, then adopted: the container holding the server's markup, after hydration. */
async function adopt(component: () => unknown) {
  onServer = true;
  const html = await renderToString(component() as never);
  onServer = false;
  const container = document.createElement("div");
  document.body.appendChild(container);
  container.innerHTML = html;
  hydrateRoot(component() as never, container);
  await flush();
  return container;
}

describe("a node another library put into an element survives its renders", () => {
  beforeEach(() => {
    current = undefined;
  });
  afterEach(() => {
    where = "append";
  });

  for (const placed of ["append", "prepend"] as const) {
    for (const Shape of shapes) {
      test(`${Shape.name}, ${placed}ed, on a page the client built`, async () => {
        where = placed;
        const { container } = await getDOM(<Shape />);
        await flush();
        const host = current!.host.current!;
        const canvas = host.querySelector("canvas")!;
        expect(canvas).not.toBeNull();

        const seen = await update(() => canvas.parentNode === host && container.contains(host));
        expect(seen).toEqual([true, true]);
      });

      test(`${Shape.name}, ${placed}ed, on a page adopted from the server`, async () => {
        where = placed;
        const container = await adopt(() => <Shape />);
        const host = current!.host.current!;
        const canvas = host.querySelector("canvas")!;
        expect(canvas).not.toBeNull();
        // Adopted, not rebuilt: the server's element is the one the library was handed.
        expect(container.contains(host)).toBe(true);

        const seen = await update(() => canvas.parentNode === host && container.contains(host));
        expect(seen).toEqual([true, true]);
        container.remove();
      });
    }
  }

  test("an element whose hydration waits, once it resumes", async () => {
    const container = await adopt(() => <Deferred />);
    release();
    await flush();
    await flush();
    const host = current!.host.current!;
    const canvas = host.querySelector("canvas")!;
    expect(canvas).not.toBeNull();

    const seen = await update(() => canvas.parentNode === host);
    expect(seen).toEqual([true, true]);
    container.remove();
  });
});

describe("what the server sent and the client did not render", () => {
  /**
   * Hydration records what it adopted only when it adopted everything there was. A node it did not
   * claim is markup nobody owns, and the first update reads the page and takes it out, as it did
   * before the record — a record would keep it forever, as a node some other code had put there.
   */
  class Stale extends Library {
    render() {
      return (
        <div ref={this.host}>
          <b>{this.n}</b>
          {onServer ? <i>stale</i> : null}
        </div>
      );
    }
  }

  test("is taken out on the first update", async () => {
    const container = await adopt(() => <Stale />);
    const host = current!.host.current!;
    expect(host.querySelector("i")).not.toBeNull();

    current!.n = 1;
    await flush();
    expect(host.querySelector("i")).toBeNull();
    expect(host.querySelector("b")!.textContent).toBe("1");
    container.remove();
  });
});
