import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { getDOM } from "../test/setup";
import { Component, state, createRef } from "../index";
import { resetDiagnostics } from "../debug/diagnostics";

/**
 * RMD068 — a node the render placed was taken out by other code.
 *
 * Unreachable from inside a pure Ramonda app: the diff takes out every node it placed itself. It is a
 * boundary problem, as RMD016 is — a library handed an element with children of its own writes
 * `innerHTML`, code writes `textContent` — and what follows differs by shape: one pass puts the node back
 * and takes out the library's, another writes into the node that is gone. Nothing said so before.
 *
 * Asked where a pass reads what it placed last time: an element's own children, an element with a
 * component among them, a component rendering on its own, a compiled block. A text node replaced by text
 * loses nothing — the next pass writes into the replacement — and is not reported.
 */

let codes: string[] = [];
const handler = (event: Event) => {
  const message = (event as CustomEvent).detail?.message as string;
  const code = message?.match(/^\[(RMD\d+)\]/)?.[1];
  if (code) codes.push(code);
};

beforeEach(() => {
  codes = [];
  resetDiagnostics();
  window.addEventListener("ramonda:dev-log", handler);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  window.removeEventListener("ramonda:dev-log", handler);
  vi.restoreAllMocks();
});

class Kid extends Component {
  @state n = 0;
  render() {
    return <b>{String(this.n)}</b>;
  }
}

/** Builds `make`'s component, lets `act` touch the element its ref holds, and renders again. */
async function after(
  make: (n: number, host: ReturnType<typeof createRef<HTMLElement>>) => unknown,
  act: (host: HTMLElement) => void,
) {
  let owner: Host | undefined;
  class Host extends Component {
    @state n = 0;
    host = createRef<HTMLElement>();
    self = (owner = this);
    render() {
      return make(this.n, this.host) as never;
    }
  }
  const app = await getDOM(<Host />);
  await app.settle();
  act((owner as Host).host.current as HTMLElement);
  (owner as Host).n++;
  await app.settle();
  return app.container;
}

const drawn = (host: HTMLElement) => {
  host.innerHTML = "<canvas></canvas>";
};

describe("RMD068: a node the render placed, taken out by other code", () => {
  test("is reported for an element's own children", async () => {
    await after(
      (n, host) => (
        <div ref={host}>
          <p>{String(n)}</p>
        </div>
      ),
      drawn,
    );
    expect(codes).toEqual(["RMD068"]);
  });

  test("is reported for an element with a component among its children", async () => {
    await after(
      (n, host) => (
        <div ref={host}>
          <p>{String(n)}</p>
          <Kid />
        </div>
      ),
      drawn,
    );
    expect(codes).toEqual(["RMD068"]);
  });

  test("is reported for an element's own text, with no text in its place", async () => {
    await after((n, host) => <div ref={host}>{String(n)}</div>, drawn);
    expect(codes).toEqual(["RMD068"]);
  });

  test("is reported when the component that placed it renders on its own", async () => {
    let kid: Kid | undefined;
    class Watched extends Kid {
      self = (kid = this);
    }
    const host = createRef<HTMLElement>();
    class Page extends Component {
      render() {
        return (
          <section ref={host}>
            <Watched />
          </section>
        );
      }
    }
    const app = await getDOM(<Page />);
    await app.settle();
    host.current?.replaceChildren(document.createElement("canvas"));
    (kid as Kid).n++;
    await app.settle();
    // Its own node is out of the document too, which RMD016 says of the component.
    expect(codes).toEqual(["RMD016", "RMD068"]);
  });

  test("is reported once for the same element and node", async () => {
    let owner: { n: number } | undefined;
    class Twice extends Component {
      @state n = 0;
      host = createRef<HTMLElement>();
      self = (owner = this);
      render() {
        return (
          <div ref={this.host}>
            <p>{String(this.n)}</p>
          </div>
        );
      }
    }
    const app = await getDOM<Twice>(<Twice />);
    await app.settle();
    for (let i = 0; i < 2; i++) {
      app.instance.host.current?.replaceChildren();
      (owner as { n: number }).n++;
      await app.settle();
    }
    expect(codes).toEqual(["RMD068"]);
  });
});

describe("RMD068: not reported", () => {
  test("for nodes a library adds to an element with no children of its own", async () => {
    await after((n, host) => <div ref={host} data-n={String(n)} />, drawn);
    expect(codes).toEqual([]);
  });

  test("for a text node replaced by text", async () => {
    await after(
      (n, host) => <div ref={host}>{String(n)}</div>,
      (host) => {
        host.textContent = "written by hand";
      },
    );
    expect(codes).toEqual([]);
  });

  test("for an <output> a form's reset writes", async () => {
    const container = await after(
      (n, host) => (
        <form ref={host}>
          <output>{String(n)}</output>
        </form>
      ),
      (host) => (host as HTMLFormElement).reset(),
    );
    expect(container.querySelector("output")?.textContent).toBe("1");
    expect(codes).toEqual([]);
  });

  test("for what the render takes out itself", async () => {
    await after(
      (n, host) => (
        <div ref={host}>
          {n === 0 ? <p>first</p> : null}
          <Kid />
          {n === 0 ? "text" : <i>then</i>}
        </div>
      ),
      () => {},
    );
    expect(codes).toEqual([]);
  });
});
