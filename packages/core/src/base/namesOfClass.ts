import type { STATE_KEYS, PERSIST_KEYS } from "../helpers/constants";

type Holder = Record<symbol, Set<string> | undefined>;
const ownSet = (holder: object, key: symbol): Set<string> | undefined =>
  Object.prototype.hasOwnProperty.call(holder, key) ? (holder as Holder)[key] : undefined;

/**
 * The names a class marks with `key`'s decorator — `@state`, `@persist` — held once, on the instance's own class
 * prototype, where `instance[key]` reads it: made by the class's first instance, not by every one. A subclass's
 * instance runs its base class's initializers too, so its prototype's set holds the base's names as well.
 *
 * A prototype that takes no new property — `Object.freeze(Widget.prototype)` — holds no set: each instance holds its
 * own, where `instance[key]` finds it first.
 */
export function namesOfClass(instance: object, key: typeof STATE_KEYS | typeof PERSIST_KEYS): Set<string> {
  const prototype = Object.getPrototypeOf(instance) as object;
  const shared = ownSet(prototype, key);
  if (shared !== undefined) return shared;
  const holder = Object.isExtensible(prototype) ? prototype : instance;
  const held = ownSet(holder, key);
  if (held !== undefined) return held;
  // Seeded with what a base class already holds — a base the build wrote its names for at its definition.
  const names = new Set<string>((holder as Holder)[key]);
  Object.defineProperty(holder, key, { value: names, configurable: true });
  return names;
}
