import { State } from "../reactivity/State";
import { GLOBAL_RUNTIME, type Runtime } from "../core/runtime";
import { STATE_KEYS } from "../helpers/constants";
import { displayName } from "../helpers/utils";
import { reportNonSerializableState } from "../debug/serializableState";
import { labelState } from "../debug/stateLabels";
import { claimMember } from "../debug/claimMember";
import { assertNotRender } from "../debug/validateDecorator";

/**
 * What `@ramonda/build` writes for `@state name = initial`, in place of the decorator: the field's signal, made
 * where the field's initializer ran, held in a slot of the instance; a getter and a setter on the class read and
 * write it. The same signal and the same development checks as `@state` makes — only nothing is defined on the
 * instance, which was most of what a `@state` field cost to construct. See `compiledWrite`, `compiledStateNames`.
 */
export function compiledState(instance: object, name: string, initial: unknown): State<unknown> {
  const runtime = (instance as { [GLOBAL_RUNTIME]: Runtime })[GLOBAL_RUNTIME];
  const state = State.heardBy(initial, runtime.id, runtime);
  if (__DEV__) {
    const owner = displayName(instance);
    reportNonSerializableState(initial, name, owner);
    labelState(state, name, owner);
    claimMember(instance, name, "state", "state");
    claimMember(instance, name, "state", "serialized");
  }
  return state;
}

/** The setter the build writes for a `@state` field: `@state`'s own. */
export function compiledWrite(instance: object, name: string, state: State<unknown>, value: unknown): void {
  if (__DEV__) reportNonSerializableState(value, name, displayName(instance));
  state.set(value);
}

/**
 * The names of a class's `@state` fields, written by the build once, right after the class's definition — where
 * development refuses `@state` on `render`, as the decorator does when the class is defined.
 */
export function compiledStateNames(definition: { prototype: object }, names: readonly string[]): void {
  if (__DEV__) for (const name of names) assertNotRender("state", name);
  const prototype = definition.prototype as Record<symbol, Set<string> | undefined>;
  const all = new Set<string>(prototype[STATE_KEYS]);
  for (const name of names) all.add(name);
  Object.defineProperty(prototype, STATE_KEYS, { value: all, configurable: true });
}
