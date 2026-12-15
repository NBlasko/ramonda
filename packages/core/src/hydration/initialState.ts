import { STATE_KEYS, PERSIST_KEYS, INITIAL_PRIMITIVES } from "../helpers/constants";
import { CHILD_HOOKS } from "../core/runtime";

interface Remembering {
  [STATE_KEYS]?: Set<string>;
  [PERSIST_KEYS]?: Set<string>;
  [INITIAL_PRIMITIVES]?: Record<string, unknown>;
  [CHILD_HOOKS]?: Remembering[];
}

/**
 * Remembers, on the server, what each serialized field of a component and of its hooks holds once it is
 * constructed, so the serializer can leave a field out of the hydration blob while it still holds that value.
 *
 * On the server only: nothing but the server's serializer reads the record, so a client makes none — not one
 * object per instance with primitive state, as when every instance made it while its fields were initialized. It
 * is taken here, when the component learns which side it is on: during construction it does not know yet.
 *
 * Only a PRIMITIVE is remembered, and the reason is correctness rather than thrift: an in-place mutation keeps the
 * very object the initializer produced, so an identity test on an object would call a filled array untouched and
 * hand the client an empty one. Measured — `this.rows.push(…)` reaches the blob today, RMD005 and all. A primitive
 * has no in-place to mutate.
 */
export function rememberInitialState(instance: Remembering): void {
  const values = instance as unknown as Record<string, unknown>;
  const remember = (keys: Set<string> | undefined) => {
    if (keys === undefined) return;
    for (const key of keys) {
      const value = values[key];
      if (value !== null && (typeof value === "object" || typeof value === "function")) continue;
      (instance[INITIAL_PRIMITIVES] ??= {})[key] = value;
    }
  };
  remember(instance[STATE_KEYS]);
  remember(instance[PERSIST_KEYS]);
  for (const hook of instance[CHILD_HOOKS] ?? []) rememberInitialState(hook);
}
