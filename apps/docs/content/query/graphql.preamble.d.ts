// The page writes these in one block, as a file of the app, and uses them in the next.
import type { QueryClient, QueryFetcher, QueryKey } from "@ramonda/query";

export {};

declare global {
  const send: <Data>(text: string, variables: object, signal?: AbortSignal) => Promise<Data>;
  const query: <Data, Variables extends object = {}>(
    types: string[],
    text: string,
  ) => (variables: Variables) => { key: QueryKey; fetch: QueryFetcher<Data> };
  const changed: (client: QueryClient, ...types: string[]) => void;
}
