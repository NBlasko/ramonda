import { GLOBAL_RUNTIME, COMPONENT_RUNTIME } from "../core/runtime";
import { createId } from "../helpers/createId";
import { attach, detach } from "../helpers/constants";
import type { BaseComponent } from "../types/vdom";
import type { State } from "./State";
import { reactivityScope } from "./tracker";
import { queuePostCommit } from "../core/commit";
import type { RenderEnv } from "../core/renderEnv";

/** An effect is its own listener: a signal it read calls its `reBuild`, which marks it to run after the next commit. */
export class Effect {
  readonly id = createId();
  /**
   * `unknown`, because that is what the runner actually requires: it guards with
   * `typeof res === "function"` below and ignores anything else. Declared as
   * `undefined | (() => void)` it claimed more than the code asks, and the gap was bridged by an
   * `any` in `attachEffect` — a lifecycle method is free to return whatever it likes.
   */
  declare readonly effect: () => unknown;
  readonly deps = new Set<State<unknown>>();
  shouldRebuild = true;
  cleanup: (() => void) | null = null;
  declare readonly alwaysRebuild: boolean;
  /** The signals this run wrote. Made by the first write: most effects write none. */
  mutated: Set<State<unknown>> | undefined = undefined;

  constructor(effect: () => unknown, alwaysRebuild: boolean) {
    this.effect = effect;
    this.alwaysRebuild = alwaysRebuild;
  }

  get onChange(): this {
    return this;
  }

  reBuild(): void {
    this.shouldRebuild = true;
  }
}

/**
 * A function came back from an effect, so it is treated as the cleanup.
 *
 * `typeof res === "function"` narrows `unknown` to `Function`, which TypeScript will not call — so the
 * one assumption the runtime makes is named here instead of hidden in an `any` on `Effect.effect`: a
 * function returned from a lifecycle is called with no arguments when the effect is torn down.
 */
function isCleanup(value: unknown): value is () => void {
  return typeof value === "function";
}

/**
 * Queues a component's effects to run once the commit's DOM is in — or nothing, for a component that
 * has none.
 *
 * Every effect a component will ever have is registered while it is constructed — by a decorator's
 * initializer, or a hook made with it (RMD063) — so a component with none now has none for life, and
 * queuing it a run that finds nothing to do would be work for nothing: measured on
 * js-framework-benchmark, creating 10,000 rows of five components queued 50,000 such entries, and
 * each re-render of a component queued one more.
 */
export function queueComponentEffects(component: BaseComponent<unknown>): void {
  if (component[GLOBAL_RUNTIME].lifecycles.effects.length === 0) return;
  queuePostCommit(component, runQueuedEffects);
}

function runQueuedEffects(_env: RenderEnv, component: BaseComponent<unknown>): void {
  runComponentEffects(component);
}

export function runComponentEffects(component: BaseComponent<unknown>) {
  // Effects are client-only — never run them during a server render. Read off
  // the component, not the module-level env: this also runs from the task queue,
  // long after the server render has yielded and reset that.
  if (component[COMPONENT_RUNTIME].env === "server") return;

  // No check for the array: `effects` is non-optional on `Lifecycles`, and `createComponentRuntime` —
  // the only producer of a runtime — assigns `lifecycles` outside `if (__DEV__)`. See
  // `helpers/lifecycleMenagement.ts`.
  const effects = component[GLOBAL_RUNTIME].lifecycles.effects;

  // Made by the first one that has to run: a component renders far more often than an effect of it does.
  let dirtyEffects: Effect[] | undefined;
  for (const eff of effects) {
    if (eff.shouldRebuild) {
      eff.cleanup?.();
      eff.cleanup = null;
      if (dirtyEffects === undefined) dirtyEffects = [eff];
      else dirtyEffects.push(eff);
    }
  }
  if (dirtyEffects === undefined) return;

  for (const eff of dirtyEffects) {
    // Asked first: clearing a set that is empty makes it a new table, and an effect may read nothing.
    if (eff.deps.size > 0) {
      for (const dep of eff.deps) dep[detach](eff.id);
      eff.deps.clear();
    }

    // The tracking scope: signals read from here on are recorded as this
    // effect's dependencies.
    reactivityScope.currentEffect = eff;
    eff.mutated = undefined;

    try {
      const res = eff.effect();

      if (isCleanup(res)) {
        eff.cleanup = res;
      }
    } finally {
      /**
       * A `finally`, and that is the whole point of the block.
       *
       * `currentEffect` is a module-global, so leaving it set does not fail
       * here — it fails everywhere else. Every `State.get()` in the entire app
       * would then record itself onto a dead effect's `deps`: an unbounded set
       * holding a strong reference to every signal read from that moment on,
       * and `State.set` marking `mutated` on it. Measured after one throwing
       * `connect`: the scope stayed set, and two unrelated reads landed in it
       * immediately. Nothing reset it until the next effect flush — and if the
       * component that threw was the only one with effects, nothing ever did.
       *
       * The bookkeeping below is in here for the same reason. An effect that
       * threw part-way still read real signals before it did, and those are
       * real dependencies: attaching them is what lets it run again when they
       * change. Resetting `shouldRebuild` is what stops it retrying on every
       * single commit forever.
       */
      reactivityScope.currentEffect = null;

      // Widened: the run above may have written it, which the compiler does not see.
      const mutated = eff.mutated as Set<State<unknown>> | undefined;
      if (mutated !== undefined) {
        for (const mutatedDep of mutated) {
          mutatedDep[detach](eff.id);
          eff.deps.delete(mutatedDep);
        }
      }

      for (const dep of eff.deps) {
        dep[attach](eff);
      }

      eff.shouldRebuild = eff.alwaysRebuild;
    }
  }
}
