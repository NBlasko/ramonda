import { Component, state } from "@ramonda/core";
import type { RamondaNode } from "@ramonda/core";
import { act, render } from "@ramonda/testing-library";
import { afterEach, describe, expect, test } from "vitest";
import { InfiniteQuery } from "../InfiniteQuery";
import { Query } from "../Query";
import { QueryClient } from "../QueryClient";
import { QueryClientProvider } from "../context";
import type { QueryKey } from "../types";

/**
 * In development core wraps what a prop and a state field hold, to report a change made in place. A
 * fetcher that hands its key to a worker or to IndexedDB then failed with a `DataCloneError`, and
 * worked in production.
 */
const got: QueryKey[] = [];
let app: ReturnType<typeof render> | undefined;
afterEach(() => {
  app?.unmount();
  got.length = 0;
});

const shown = async (Reader: new (...args: never[]) => Component) => {
  const client = new QueryClient();
  const Shown = Reader as unknown as typeof Component & (new () => Component);
  class App extends Component {
    provider = this.use(QueryClientProvider, () => ({ client }));
    render(): RamondaNode {
      void this.provider;
      return (
        <div>
          <Shown />
        </div>
      );
    }
  }
  app = render(<App />);
  await act(async () => {});
  return client;
};

describe("a key can be copied", () => {
  test("the one a fetcher gets, and the one the cache holds", async () => {
    class Posts extends Component {
      posts = this.use(Query, () => ({
        key: ["posts", { page: 1, tags: ["a"] }],
        fetch: async ({ key }: { key: QueryKey }) => got.push(key),
      }));
      render(): RamondaNode {
        return <p>{this.posts.data}</p>;
      }
    }
    const client = await shown(Posts);
    expect(structuredClone(got)).toEqual([["posts", { page: 1, tags: ["a"] }]]);
    expect(structuredClone(client.all().map((one) => one.key))).toEqual(got);
  });

  test("with a part that is the component's own state", async () => {
    class Posts extends Component {
      @state filter = { tags: ["a"], by: { name: "ada" } };
      posts = this.use(Query, (self: Posts) => ({
        key: ["posts", self.filter, [self.filter.by]],
        fetch: async ({ key }: { key: QueryKey }) => got.push(key),
      }));
      render(): RamondaNode {
        return <p>{this.posts.data}</p>;
      }
    }
    await shown(Posts);
    expect(structuredClone(got)).toEqual([["posts", { tags: ["a"], by: { name: "ada" } }, [{ name: "ada" }]]]);
  });

  test("a fetcher that changes its key is told, and the component's state stays as it was", async () => {
    class Posts extends Component {
      @state filter = { tags: ["b", "a"] };
      posts = this.use(Query, (self: Posts) => ({
        key: ["posts", self.filter],
        fetch: async ({ key }: { key: QueryKey }) => (key[1] as { tags: string[] }).tags.sort().length,
        retry: false,
      }));
      render(): RamondaNode {
        return (
          <p>
            {this.posts.error?.name} {this.filter.tags.join()}
          </p>
        );
      }
    }
    await shown(Posts);
    expect(app?.container.textContent).toBe("TypeError b,a");
  });

  test("an infinite query's too", async () => {
    class Feed extends Component {
      feed = this.use(InfiniteQuery<number>, () => ({
        key: ["feed", { tag: "a" }],
        initialPageParam: 0,
        loadPage: async ({ key }: { key: QueryKey }) => got.push(key),
        getNextPageParam: () => undefined,
      }));
      render(): RamondaNode {
        return <p>{this.feed.pages.length}</p>;
      }
    }
    await shown(Feed);
    expect(structuredClone(got)).toEqual([["feed", { tag: "a" }]]);
  });
});
