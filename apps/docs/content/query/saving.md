---
title: Saving queries between visits
description: Show what the reader saw last time at once, from localStorage or IndexedDB, while the new answer is on its way.
section: Async data
order: 97.5
---

# Saving queries between visits

The [cache](/query#what-you-get) lives in memory, so a reload starts empty and shows a loading
state. Save the answers you choose when the reader leaves, and put them back before the app starts:
the page opens with what it showed last time, and each query then asks for the new answer.

Two calls do it: `client.all()` reads the cache, and `client.seed()` puts an answer in it.

## With `localStorage`

```ts
import type { QueryClient, QueryKey } from "@ramonda/query";

interface Saved {
  key: QueryKey;
  data: unknown;
  updatedAt: number;
}

const NAME = "queries-v1";
/** The queries to keep, by the first part of their key. */
const KEPT = new Set(["todos"]);

export function save(client: QueryClient): void {
  const kept = client.all().filter((query) => query.data !== undefined && KEPT.has(String(query.key[0])));
  const saved: Saved[] = kept.map(({ key, data, updatedAt }) => ({ key, data, updatedAt }));
  localStorage.setItem(NAME, JSON.stringify(saved));
}

export function restore(client: QueryClient): void {
  const saved: Saved[] = JSON.parse(localStorage.getItem(NAME) ?? "[]");
  for (const { key, data, updatedAt } of saved) client.seed(key, data, updatedAt);
}
```

Build the client yourself, fill it, and hand it to the app, which passes it to
`this.use(QueryClientProvider, …)` as `client`:

```tsx
const client = new QueryClient();
restore(client);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") save(client);
});

bootstrap(<App client={client} />, document.getElementById("app")!);
```

- **Staleness counts from when the data arrived**, not from the restore, because `seed` is given
  `updatedAt`. With the default `staleTime: 0` every restored query refetches as it mounts. With
  `staleTime: 60_000`, one saved ten seconds ago does not.
- **Offline, the saved data stays on screen.** The refetch fails, and a failed refetch keeps the
  data it had. `isError` is then true as well, so check for `data` before you show an error.
- **`seed` never replaces an answer the cache already has.**

## Choose what to keep

What you save stays on the device after the reader closes the page. Name the queries to keep, as
`KEPT` does, and leave out what the next person at that computer must not see. On logout, clear both:

```ts
client.remove();
localStorage.removeItem("queries-v1");
```

**When the shape of the data changes, change the name**: `queries-v2`. The old entry is not read
any more, so new code never meets old data.

`localStorage` holds text, and about 5 MB of it. A `Date` comes back as a string, and `setItem` throws
when there is no room left.

## With IndexedDB

IndexedDB holds more, and a `Date` stays a `Date`. A page that is closing does not wait for it, so
save each answer as it arrives:

```ts
import type { QueryClient, QueryFetcher } from "@ramonda/query";

function queries(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("queries-v1");
    open.onupgradeneeded = () => open.result.createObjectStore("queries");
    open.onsuccess = () => resolve(open.result.transaction("queries", mode).objectStore("queries"));
    open.onerror = () => reject(open.error);
  });
}

/** A fetch whose answer is also saved. Not being able to save it does not fail the query. */
export function kept<T>(fetch: QueryFetcher<T>): QueryFetcher<T> {
  return async (context) => {
    const data = await fetch(context);
    // As text: in development the key is guarded against changes, and a database cannot copy the guard.
    const key = JSON.stringify(context.key);
    queries("readwrite").then(
      (store) => store.put({ key, data, updatedAt: Date.now() }, key),
      () => {},
    );
    return data;
  };
}

export async function restore(client: QueryClient): Promise<void> {
  const read = (await queries("readonly")).getAll();
  await new Promise((resolve, reject) => {
    read.onsuccess = resolve;
    read.onerror = () => reject(read.error);
  });
  for (const { key, data, updatedAt } of read.result) client.seed(JSON.parse(key), data, updatedAt);
}
```

Wrap the fetch of each query you want to keep:

```tsx
const fetchTodos = kept(loadTodos);

class Todos extends Component {
  private todos = this.use(Query, () => ({ key: ["todos"], fetch: fetchTodos }));

  render() {
    return <p>{this.todos.data?.length} todos</p>;
  }
}
```

Reading is asynchronous, so wait for it before the app starts. The database can be missing, in some
private windows for one, and the app starts without it:

```tsx
await restore(client).catch(() => {});
bootstrap(<App client={client} />, document.getElementById("app")!);
```

## With a server render

Restore **after** `hydrateRoot`:

```tsx
hydrateRoot(<App client={client} />, document.getElementById("app")!);
restore(client);
```

The first render in the browser has to match the HTML the server sent, and the server has no saved
data. Restored earlier, it shows other text, and development reports
[`RMD007`](/reference/diagnostics/rmd007).

A query the server fetched keeps the server's answer. So this helps the queries the server leaves
out, which are the ones with [`clientOnly`](/query/server#data-only-the-browser-has): they show the
saved data until their fetch lands.

## When not to

- **For one query**, [`initialData`](/query/queries#starting-with-something-already-in-hand) with
  `initialDataUpdatedAt` is shorter.
- **For what the reader writes.** This keeps answers. A mutation made offline is not sent later.

## Next

- [Queries](/query/queries) — `staleTime`, and every moment a query asks again.
- [Queries on the server](/query/server) — how the server's answers reach the browser.
