import { afterEach, expect, test, vi } from "vitest";
import { Component, ErrorBoundary, bootstrap, catchError, mounted, state, unmount } from "../../index";
import { flushSync } from "../../testing";

/**
 * A caught error that repeats, where `__DEV__` is false: no count of rebuilds stops a component by name here, so the
 * limit on what a handler is told is what ends it. The shapes that are no loop are in the development run.
 */
const page = document.createElement("div");
let held: Hands;

class Breaks extends Component<{ n: number; failed: number }> {
  render() {
    if (this.props.n === 1) throw new Error("broken");
    return <i>fine</i>;
  }
}

class Hands extends Component<{ children: number }> {
  @state n = 0;
  @state failed = 0;
  @catchError whenItBreaks() {
    this.failed++;
  }
  render() {
    held = this;
    return (
      <div>
        {Array.from({ length: this.props.children }, (_, i) => (
          <Breaks key={i} n={this.n} failed={this.failed} />
        ))}
      </div>
    );
  }
}

afterEach(() => unmount(page));

test("a boundary above shows its fallback, for one that throws and for two", async () => {
  expect(__DEV__).toBe(false);
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const children of [1, 2]) {
    class App extends Component {
      render() {
        return (
          <ErrorBoundary fallback={() => <b>sorry</b>}>
            <Hands>{children}</Hands>
          </ErrorBoundary>
        );
      }
    }
    bootstrap(<App />, page);
    held.n = 1;
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(page.textContent).toBe("sorry");
    expect(held.failed).toBeLessThanOrEqual(1_000 * children);
    unmount(page);
  }
});

test("what is healthy goes on after a loop beside it was stopped", async () => {
  class Fresh extends Component {
    @state now = "loading";
    @mounted shown() {
      this.now = "ready";
    }
    render() {
      return <i>{this.now}</i>;
    }
  }
  class Loops extends Component {
    @state n = 0;
    render() {
      this.n++;
      return null;
    }
  }
  let app!: App;
  class App extends Component {
    @state isOpen = false;
    render() {
      app = this;
      return <div>{this.isOpen ? [<Fresh key="fresh" />, <Loops key="loops" />] : null}</div>;
    }
  }
  bootstrap(<App />, page);
  app.isOpen = true;
  expect(() => flushSync()).toThrow("Update loop");
  flushSync();
  expect(page.textContent).toBe("ready");
});
