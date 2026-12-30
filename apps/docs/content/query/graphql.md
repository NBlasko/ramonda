---
title: GraphQL
description: Send GraphQL queries and mutations through the same cache, and refetch what a mutation changed by naming its types.
section: Async data
order: 97.7
---

# GraphQL

A GraphQL request is a `POST` with a text and its variables, so [`Query`](/query/queries) and
[`Mutation`](/query/mutations) work with it as they are. What the app adds is one small file: how to
send a request, and which queries to ask again after a write.

## One file for the app

```ts
import type { FetchContext, QueryClient, QueryFetcher } from "@ramonda/query";

/** The full address: a server render sends the request too, and has no page to complete `/graphql` from. */
const ENDPOINT = "https://api.example.com/graphql";

/** Sends one request. GraphQL answers a failed query with status 200, so `errors` is read too. */
export async function send<Data>(text: string, variables: object, signal?: AbortSignal): Promise<Data> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: text, variables }),
    signal,
  });
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
  const { data, errors } = await response.json();
  if (errors) throw new Error(errors[0].message);
  return data;
}

type Key = readonly ["graphql", types: string[], text: string, variables: object];

const ask = ({ key: [, , text, variables], signal }: FetchContext<Key>) => send(text, variables, signal);

/** A query, with the schema types its answer is made of. */
export function query<Data, Variables extends object = {}>(types: string[], text: string) {
  return (variables: Variables) => ({
    key: ["graphql", types, text, variables] as Key,
    fetch: ask as QueryFetcher<Data, Key>,
  });
}

/** Asks again every query made of one of these types. */
export function changed(client: QueryClient, ...types: string[]): void {
  for (const { key } of client.all()) {
    if (key[0] === "graphql" && types.some((type) => (key as Key)[1].includes(type))) client.invalidate(key);
  }
}
```

## Reading

Write the query once, outside the component, with the types it reads and the shape of its answer:

```tsx
interface Task {
  id: string;
  title: string;
}

const tasksOf = query<{ tasks: Task[] }, { project: string }>(
  ["Task"],
  `query Tasks($project: ID!) { tasks(project: $project) { id title } }`,
);

class Tasks extends Component<{ project: string }> {
  private tasks = this.use(Query, (self: Tasks) => tasksOf({ project: self.props.project }));

  render() {
    if (this.tasks.isPending) return <p>Loading…</p>;
    if (this.tasks.isError) return <p>Could not load the tasks.</p>;
    return <ul>{list(this.tasks.data?.tasks ?? [], (task) => <li key={task.id}>{task.title}</li>)}</ul>;
  }
}
```

The text and the variables are both in the key, so another project is another entry in the cache, and
two components asking for the same one make one request. To set `staleTime` or another option, spread
the query: `({ ...tasksOf({ project }), staleTime: 60_000 })`.

With a server render the query runs there first, without the reader's cookies. One whose answer
depends on who is signed in takes [`clientOnly: true`](/query/server#data-only-the-browser-has) the
same way. In the browser, an API on another origin gets the cookies only when `send` passes
`credentials: "include"` to `fetch`, and the API has to allow it.

## Writing

After a write, say which types changed. Every query made of them asks again, and the others do not:

```tsx
const ADD = `mutation AddTask($title: String!) { addTask(title: $title) { id } }`;

class NewTask extends Component {
  private add = this.use(Mutation<unknown, string>, () => ({
    mutate: (title) => send(ADD, { title }),
    onSuccess: (_answer, _title, { client }) => changed(client, "Task"),
  }));

  buyMilk() {
    this.add.mutate("Buy milk");
  }

  render() {
    return <button onclick={this.buyMilk}>Add</button>;
  }
}
```

**A query that leaves out one of its types is not asked again** when that type changes. Name every
type in its selection, the nested ones too: a task with its author is `["Task", "User"]`.

## Each query keeps its own answer

A task in two queries is in the cache twice, once in each answer. There is no shared copy of every
object by its `id`, so a write refetches the queries that show the task rather than editing it in
place. To show the change before the server answers, write it with `setData`, as in
[optimistic updates](/query/mutations).

## Next

- [Queries](/query/queries) — `staleTime`, and every moment a query asks again.
- [Mutations](/query/mutations) — writing, optimistically.
