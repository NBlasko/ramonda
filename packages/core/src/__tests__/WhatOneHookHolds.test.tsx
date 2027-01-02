import { afterEach, describe, expect, test } from "vitest";
import { Component, Hook, bootstrap, compute, createContext, state, unmount } from "../index";
import { flushSync } from "../testing";
import { GLOBAL_RUNTIME, INTERNAL_HOOKS } from "../core/runtime";
import { Computed } from "../reactivity/Computed";
import { State } from "../reactivity/State";
import { attach } from "../helpers/constants";

/**
 * What a hook, a `@compute` and a context's reader hold: one object each, and no function of their own.
 *
 * Measured in Chromium, creating 1,000 components of two hooks, two computes and a context each: every one of
 * them made four to seven closures and the scope they shared, 11.2 MB in all, and 7.9 MB without. A function
 * made for each instance does nothing anyone can see, so these read the internal fact on purpose.
 */

const containers: HTMLElement[] = [];

function mount(node: unknown): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  containers.push(container);
  bootstrap(node as never, container);
  flushSync();
  return container;
}

afterEach(() => {
  for (const container of containers.splice(0)) {
    unmount(container);
    container.remove();
  }
});

const getterOf = (object: object, key: string) => Object.getOwnPropertyDescriptor(object, key)?.get;

const [Provider, Consumer] = createContext({ theme: "light", size: 1 }, { label: "Look" });

const seen: Reader[] = [];

class Doubled extends Hook<{ n: number }> {
  @compute get value() {
    return this.props.n * 2;
  }
}

class Reader extends Component<{ n: number }> {
  look = this.use(Consumer);
  doubled = this.use(Doubled, (self: Reader) => ({ n: self.props.n }));
  @compute get label() {
    return `${this.props.n}:${this.doubled.value}`;
  }
  constructor(...args: ConstructorParameters<typeof Component<{ n: number }>>) {
    super(...args);
    seen.push(this);
  }
  render() {
    return (
      <b>
        {this.label} {this.look.theme}
      </b>
    );
  }
}

class Page extends Component {
  @state n = 1;
  @state theme = "dark";
  provide = this.use(Provider, (self: Page) => ({ theme: self.theme, size: 2 }));
  render() {
    return (
      <div onclick={() => this.n++} onfocus={() => (this.theme = "blue")}>
        <Reader n={this.n} />
        <Reader n={this.n + 10} />
      </div>
    );
  }
}

describe("two instances of one class", () => {
  test("share the getter of a compute and of a context's key", () => {
    seen.length = 0;
    mount(<Page />);
    const [a, b] = seen;
    expect(getterOf(a, "label")).toBeDefined();
    expect(getterOf(a, "label")).toBe(getterOf(b, "label"));
    expect(getterOf(a.look, "theme")).toBe(getterOf(b.look, "theme"));
  });

  test("and each has its own answer, before and after a change", () => {
    const container = mount(<Page />);
    expect(container.textContent).toBe("1:2 dark11:22 dark");
    container.querySelector("div")?.dispatchEvent(new Event("click"));
    flushSync();
    expect(container.textContent).toBe("2:4 dark12:24 dark");
    container.querySelector("div")?.dispatchEvent(new Event("focus"));
    flushSync();
    expect(container.textContent).toBe("2:4 blue12:24 blue");
  });

  test("a context's reader can still be spread: its keys are its own", () => {
    seen.length = 0;
    mount(<Page />);
    expect(Object.keys(seen[0].look)).toEqual(expect.arrayContaining(["theme", "size"]));
    expect({ ...seen[0].look }).toMatchObject({ theme: "dark", size: 2 });
  });
});

test("a compute overridden in a subclass keeps a cache beside its parent's", () => {
  class Base extends Component {
    @compute get label() {
      return "base";
    }
    render() {
      return <i>{this.label}</i>;
    }
  }
  class Derived extends Base {
    @compute override get label() {
      return `derived ${super.label}`;
    }
  }
  expect(mount(<Derived />).textContent).toBe("derived base");
  expect(mount(<Base />).textContent).toBe("base");
});

test("what a signal calls for a hook's props and for a compute is the object itself, not a function", () => {
  const real = State.prototype[attach];
  const heard: unknown[] = [];
  State.prototype[attach] = function (listener) {
    heard.push(listener.onChange);
    return real.call(this, listener);
  };
  try {
    seen.length = 0;
    mount(<Page />);
  } finally {
    State.prototype[attach] = real;
  }
  expect(heard.some((listener) => listener instanceof Computed)).toBe(true);
  expect(heard.filter((listener) => typeof listener === "function")).toEqual([]);
  const [use] = (seen[0] as unknown as { [INTERNAL_HOOKS]: object[] })[INTERNAL_HOOKS];
  expect(Object.values(use).filter((held) => typeof held === "function" && held !== Consumer)).toEqual([]);
  expect(seen[0][GLOBAL_RUNTIME].lifecycles.clearReactives.length).toBeGreaterThan(0);
});
