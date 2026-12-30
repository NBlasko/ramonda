import type { QueryKey } from "./types";

/**
 * In development, a copy of the key that nothing can change.
 *
 * Core guards the arrays and objects a prop or a state field holds, to report a change made in place, and
 * a guard cannot be copied: a fetcher that sent its key to a worker, or put it in IndexedDB, failed with a
 * `DataCloneError` in development and worked in production.
 *
 * A copy and not the object behind the guard: that one is the component's own state, and a fetcher that
 * sorted `key[1].tags` would change it with nothing reported. Frozen, so that such a change throws.
 */
export function plainKey(key: QueryKey): QueryKey {
  return __DEV__ ? (plain(key) as QueryKey) : key;
}

function plain(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(plain));
  if (value === null || typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([name, one]) => [name, plain(one)])));
}
