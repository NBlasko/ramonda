import type { QueryKey } from "./types";

/** What core's development guard answers with the value behind it — see `debug/mutationGuard.ts` there. */
const RAW = Symbol.for("ramonda.raw");

/**
 * The key without what development wraps it in.
 *
 * Core guards the arrays and objects a prop or a state field holds, to report a change made in place, and
 * a guard cannot be copied: a fetcher that sent its key to a worker, or put it in IndexedDB, failed with a
 * `DataCloneError` in development and worked in production. Walked, because a key may hold a guarded part
 * of its own: `["posts", this.filter]`.
 */
export function plainKey(key: QueryKey): QueryKey {
  return __DEV__ ? (plain(key) as QueryKey) : key;
}

function plain(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  const raw = (value as { [RAW]?: object })[RAW] ?? value;
  if (Array.isArray(raw)) {
    const parts = raw.map(plain);
    return parts.every((one, index) => Object.is(one, raw[index])) ? raw : parts;
  }
  const prototype = Object.getPrototypeOf(raw);
  if (prototype !== Object.prototype && prototype !== null) return raw;
  const fields = Object.entries(raw).map(([name, one]) => [name, plain(one), one] as const);
  if (fields.every(([, one, before]) => Object.is(one, before))) return raw;
  return Object.fromEntries(fields.map(([name, one]) => [name, one]));
}
