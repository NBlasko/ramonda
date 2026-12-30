// A todo list and a user, which every query example fetches, plus the client the reader holds.
export {};

declare global {
  interface Todo {
    id: string;
    title: string;
  }
  interface User {
    id: string;
    name: string;
  }
  interface FetchContext {
    signal: AbortSignal;
  }
  class TodoCard extends Component<any> {
    [key: string]: any;
    render(): any;
  }
  class UserCard extends Component<any> {
    [key: string]: any;
    render(): any;
  }
  /**
   * Both a component and a page of the feed: the infinite-query examples name it as the
   * TYPE one fetch returns (`InfiniteQuery<PostPage>`), so `items` has to be a real
   * field. The index signature below would otherwise make it `any`, and a list over
   * `any` hands the callback an `unknown` rather than a row.
   */
  class PostPage extends Component<any> {
    items: { id: string; title: string }[];
    [key: string]: any;
    render(): any;
  }
  class PostRow extends Component<{ item: { id: string; title: string } }> {
    [key: string]: any;
    render(): any;
  }

  const client: {
    peek<T>(key: unknown[]): { data?: T } | undefined;
    setData<T>(key: unknown[], value: T | ((previous: T | undefined) => T)): void;
    invalidate(key: unknown[]): void;
    remove(key?: unknown[]): void;
  };
  /** An IndexedDB read, for the example of data only the browser has. */
  const readFromIndexedDb: () => Promise<string[]>;
  const loadTodos: (...args: any[]) => Promise<Todo[]>;
  const loadThing: (...args: any[]) => any;
  /**
   * Returns a real `Promise<User>` rather than `any`, because one example turns on what a fetcher's
   * return type does: `Query<User, typeof key>` has to agree with what `fetch` resolves to, and an
   * `any` here would make that example pass whatever it claimed.
   */
  const loadUser: (id: unknown, signal?: AbortSignal) => Promise<User>;
  const payload: string;
  const title: string;
  const page: number;
  const tag: string;
  const waitFor: (...args: any[]) => any;
}
