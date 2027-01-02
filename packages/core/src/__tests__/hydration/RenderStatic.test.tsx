import { describe, expect, test, vi } from "vitest";
import { Component } from "../../base/Component";
import { state, created, destroyed, mounted } from "../../base/decorators";
import { AsyncLoad } from "../../base/AsyncLoad";
import { ErrorBoundary } from "../../base/ErrorBoundary";
import type { RamondaNode } from "../../types/vdom";
import { reportServerFailure } from "../../hydration/serverFailure";
import { renderPage, renderStatic } from "../../hydration/ssr";
import { requestContext, requestKey, seedRequest } from "../../hydration/requestContext";

/**
 * The build guard: `renderStatic` renders a route with the request context poisoned, so a
 * route that reads per-request data reports `blockedBy` instead of markup — it cannot be baked.
 * A route that reads nothing per-request bakes to `{ html }`.
 */

const currentUser = requestKey<{ name: string } | null>("currentUser");
const url = new URL("https://example.com/");

describe("renderStatic — bakes what is request-independent", () => {
  test("a route that reads nothing per-request produces html", async () => {
    class Plain extends Component {
      render() {
        return (
          <main>
            <h1>Static</h1>
          </main>
        );
      }
    }
    const result = await renderStatic(<Plain />, url);
    expect(result.blockedBy).toBeUndefined();
    expect(result.html).toContain("<h1>Static</h1>");
  });

  test("reading the url is fine — it is the page identity, not per-request data", async () => {
    class ReadsUrl extends Component {
      @state path = "";
      @created init() {
        this.path = requestContext().url.pathname;
      }
      render() {
        return (
          <main>
            <h1>{this.path}</h1>
          </main>
        );
      }
    }
    const result = await renderStatic(<ReadsUrl />, new URL("https://example.com/docs"));
    expect(result.blockedBy).toBeUndefined();
    expect(result.html).toContain("/docs");
  });
});

describe("renderStatic — blocks a route that reads the request", () => {
  test("a synchronous read in render() blocks, naming the field", async () => {
    class ReadsCookieInRender extends Component {
      render() {
        const session = requestContext().cookies.get("session");
        return (
          <main>
            <h1>{session ?? "?"}</h1>
          </main>
        );
      }
    }
    const result = await renderStatic(<ReadsCookieInRender />, url);
    expect(result.html).toBeUndefined();
    expect(result.blockedBy).toBe('cookies.get("session")');
  });

  test("a read in @created blocks", async () => {
    class ReadsInCreate extends Component {
      @state name = "";
      @created init() {
        this.name = requestContext().get(currentUser)?.name ?? "";
      }
      render() {
        return (
          <main>
            <h1>{this.name}</h1>
          </main>
        );
      }
    }
    const result = await renderStatic(<ReadsInCreate />, url);
    expect(result.blockedBy).toBe('get("currentUser")');
  });

  test("a read in an ASYNC @mounted blocks too — recorded even when the throw is swallowed", async () => {
    class ReadsInAsyncMount extends Component {
      @state name = "";
      @mounted async load() {
        await Promise.resolve();
        // This throws into the drain's allSettled (swallowed), but the scope records the read.
        this.name = requestContext().get(currentUser)?.name ?? "";
      }
      render() {
        return (
          <main>
            <h1>{this.name || "…"}</h1>
          </main>
        );
      }
    }
    const result = await renderStatic(<ReadsInAsyncMount />, url);
    expect(result.blockedBy).toBe('get("currentUser")');
  });

  test("seedRequest during build does not un-block a read", async () => {
    class ReadsSeeded extends Component {
      render() {
        // Even if something seeded a value, READING it per-request is what blocks baking.
        seedRequest(currentUser, { name: "Ada" });
        const user = requestContext().get(currentUser);
        return (
          <main>
            <h1>{user?.name ?? "?"}</h1>
          </main>
        );
      }
    }
    const result = await renderStatic(<ReadsSeeded />, url);
    expect(result.blockedBy).toBe('get("currentUser")');
  });

  test("a genuine error is the caller's, not a blocked read", async () => {
    /**
     * `renderStatic` answers `blockedBy` for the one thing it is looking for — a per-request read
     * during a build — and passes everything else through. The distinction matters because the two
     * mean opposite things to a build: `blockedBy` says "bake this per request instead", while an
     * error says "this route is broken and the build should stop".
     *
     * The pass-through had no test, so nothing said which of the two a plain throw would become.
     */
    class Broken extends Component {
      render(): never {
        throw new Error("route is broken");
      }
    }

    await expect(renderStatic(<Broken />, new URL("https://example.com/broken"))).rejects.toThrow("route is broken");
  });
});

describe("a page whose data did not arrive", () => {
  class Loads extends Component<{ how: "arrives" | "caught" | "rejects" | "recovers" }> {
    @state shown = "empty";
    private problem: unknown;
    @mounted async load() {
      reportServerFailure(() => this.problem);
      await Promise.resolve();
      if (this.props.how === "rejects") throw "api down";
      if (this.props.how !== "arrives") {
        this.problem = "api down";
        this.shown = "could not load";
      }
      if (this.props.how === "caught") return;
      await Promise.resolve();
      this.problem = undefined;
      this.shown = "data";
    }
    render() {
      return <p>{this.shown}</p>;
    }
  }
  const at = new URL("http://localhost/");

  test("says so, and gives the page as it is", async () => {
    const caught = await renderStatic(<Loads how="caught" />, at);
    expect(caught.html).toContain("could not load");
    expect(caught.failed).toBeInstanceOf(Error);
    expect(caught.failed?.message).toBe("api down");
    expect((await renderPage(<Loads how="caught" />)).failed?.message).toBe("api down");
  });

  test("also for a load that rejects, with anything", async () => {
    const { html, failed } = await renderStatic(<Loads how="rejects" />, at);
    expect(html).toContain("empty");
    expect(failed).toBeInstanceOf(Error);
    expect(failed?.message).toBe("api down");
  });

  test("also for a part of the page whose code did not load", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const lazy = () => Promise.reject(new Error("no chunk"));
    const page = (
      <AsyncLoad cacheKey="render-static-no-chunk" lazy={lazy} onLoading={null} errorFallback={<p>sorry</p>} />
    );
    const { html, failed } = await renderStatic(page, at);
    expect(html).toContain("sorry");
    expect(failed?.message).toBe("no chunk");
    error.mockRestore();
  });

  test("and nothing where it arrived, at once or in the end", async () => {
    for (const how of ["arrives", "recovers"] as const) {
      const page = await renderStatic(<Loads how={how} />, at);
      expect(page.html).toContain("data");
      expect(page).not.toHaveProperty("failed");
      expect(await renderPage(<Loads how={how} />)).not.toHaveProperty("failed");
    }
  });

  /** Its child, and then something else in its place. */
  class Swaps extends Component<{ child: () => RamondaNode }> {
    @state swapped = false;
    @mounted async swap() {
      await new Promise((done) => setTimeout(done, 1));
      this.swapped = true;
      await new Promise((done) => setTimeout(done, 5));
    }
    render() {
      return this.swapped ? <p>whole</p> : this.props.child();
    }
  }

  test("does not ask what left the page, whether it showed its failure or rejected", async () => {
    class Aborted extends Component {
      private abort = new AbortController();
      @mounted load() {
        return new Promise((_, reject) =>
          this.abort.signal.addEventListener("abort", () => reject(new Error("aborted"))),
        );
      }
      @destroyed stop() {
        this.abort.abort();
      }
      render() {
        return <p>loading</p>;
      }
    }
    for (const child of [() => <Loads how="caught" />, () => <Aborted />]) {
      const page = await renderStatic(<Swaps child={child} />, at);
      expect(page.html).toContain("whole");
      expect(page).not.toHaveProperty("failed");
    }
  });

  test("an ErrorBoundary that shows its fallback is a failure, though what threw is gone", async () => {
    class Breaks extends Component {
      @state user: { name: string } | undefined = { name: "ana" };
      @mounted async load() {
        await Promise.resolve();
        this.user = undefined;
      }
      render() {
        return <p>{(this.user as { name: string }).name}</p>;
      }
    }
    const page = await renderStatic(
      <ErrorBoundary fallback={() => <p>sorry</p>}>
        <Breaks />
      </ErrorBoundary>,
      at,
    );
    expect(page.html).toContain("sorry");
    expect(page.failed).toBeInstanceOf(TypeError);
  });

  test("`false` is no failure, and a part of the page that rejected without a reason is one", async () => {
    class Says extends Component {
      @mounted load() {
        reportServerFailure(() => false);
      }
      render() {
        return <p>all</p>;
      }
    }
    expect(await renderStatic(<Says />, at)).not.toHaveProperty("failed");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const page = (
      <AsyncLoad cacheKey="no-reason" lazy={() => Promise.reject()} onLoading={null} errorFallback={<p>sorry</p>} />
    );
    expect((await renderStatic(page, at)).failed).toBeInstanceOf(Error);
    error.mockRestore();
  });

  test("a part of the page that failed to load at first counts by what the page shows in the end", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    class Part extends Component {
      render() {
        return <p>part</p>;
      }
    }
    /** Two of the same module: the first fails, and the second, added later, loads it. */
    class Twice extends Component<{ id: string; first: "rendered again" | "left as it was" }> {
      @state step = 0;
      private tries = 0;
      load() {
        return ++this.tries === 1 ? Promise.reject(new Error("no chunk")) : Promise.resolve({ default: Part });
      }
      @mounted async later() {
        for (const step of [1, 2]) {
          await new Promise((done) => setTimeout(done, 2));
          this.step = step;
        }
      }
      part(loadedProps: unknown) {
        return (
          <AsyncLoad
            cacheKey={this.props.id}
            lazy={this.load}
            loadedProps={loadedProps}
            onLoading={null}
            errorFallback={<p>sorry</p>}
          />
        );
      }
      render() {
        return (
          <div>
            {this.part(this.props.first === "rendered again" ? { step: this.step } : undefined)}
            {this.step > 0 ? this.part(undefined) : null}
          </div>
        );
      }
    }
    const whole = await renderStatic(<Twice id="again" first="rendered again" />, at);
    expect(whole.html).not.toContain("sorry");
    expect(whole).not.toHaveProperty("failed");
    const broken = await renderStatic(<Twice id="left" first="left as it was" />, at);
    expect(broken.html).toContain("sorry");
    expect(broken.html).toContain("part");
    expect(broken.failed?.message).toBe("no chunk");
    error.mockRestore();
  });
});
