// The page writes `save`, `restore` and `kept` in one block and uses them in the next.
import type { QueryClient } from "@ramonda/query";

export {};

declare global {
  /** The whole client: this page hands it on, and does not only read it. */
  const client: QueryClient;
  const save: (client: QueryClient) => void;
  /** Awaited where it reads IndexedDB, and not where it reads `localStorage`. */
  const restore: (client: QueryClient) => Promise<void>;
  const kept: <T>(fetch: (...args: any[]) => Promise<T>) => (...args: any[]) => Promise<T>;
}
