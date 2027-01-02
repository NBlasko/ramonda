import { computePhase } from "../debug/renderPhase";
import type { ComputeCounters } from "../debug/computeStats";
import { recordCompute } from "../debug/computeChurn";
import { attach, detach } from "../helpers/constants";
import { createId } from "../helpers/createId";
import { displayName } from "../helpers/utils";
import type { State } from "./State";
import { trackDependency, trackerContainer } from "./tracker";

/**
 * The cache of one `@compute` on one instance: what it answered, and the signals it read.
 *
 * One object, which is its own tracker while the body runs, its own listener on what the body read, and what the
 * owner's teardown releases — each was a closure of its own, made for every instance.
 */
export class Computed<R> {
  value: R | null = null;
  isDirty = true;
  readonly deps = new Set<State<unknown>>();
  readonly id = createId();
  /** Development only: the member's name, and how often the cache answered. Never assigned in a production build. */
  declare member: string;
  declare counters?: ComputeCounters;

  // `declare` on what the constructor writes: declared as fields they would be in the bundle twice.
  declare readonly owner: object;
  declare readonly method: (this: object) => R;

  constructor(owner: object, method: (this: object) => R) {
    this.owner = owner;
    this.method = method;
  }

  get onChange(): this {
    return this;
  }

  /** Called by `State.get()` while this compute is the tracker. */
  addDep(signal: State<unknown>): void {
    this.deps.add(signal);
  }

  reBuild(): void {
    this.isDirty = true;
  }

  release(): void {
    if (this.deps.size === 0) return;
    for (const dep of this.deps) dep[detach](this.id);
    this.deps.clear();
  }

  read(): R | null {
    if (__DEV__ && this.counters) {
      // Counted at the top, before the branch clears the flag. A compute whose reads are all
      // misses is paying for a cache it never uses — not necessarily wrong, which is why this
      // is a number in the panel rather than a diagnostic. See `debug/computeStats.ts`.
      if (this.isDirty) this.counters.misses++;
      else this.counters.hits++;
    }
    if (this.isDirty) {
      // Synchronously detach from the old State dependencies.
      this.release();

      // Make this cache object the active tracker.
      const prevTracker = trackerContainer.current;
      trackerContainer.current = this;

      // Name this compute as the active one, so a state write inside its
      // body can be reported against it (RMD018). Saved and restored like
      // the tracker, so a nested read unwinds back to the outer compute.
      const prevComputePhase = __DEV__ ? computePhase.label : undefined;
      if (__DEV__) {
        computePhase.label = `${displayName(this.owner)}.${this.member}`;
      }

      let threw = true;
      try {
        // Run the original getter — this is where this.deps gets filled.
        this.value = this.method.call(this.owner);
        this.isDirty = false;
        threw = false;

        // RMD024: recomputing to the same answer, over and over, means the cache is doing
        // nothing — see computeChurn.ts for why neither RMD020 nor RMD022 can see it.
        if (__DEV__) recordCompute(this.owner, this.member, this.value);
      } finally {
        // Restore the previous tracker — it matters for nested @compute
        // reads, where an inner one would otherwise steal the outer's deps.
        trackerContainer.current = prevTracker;
        if (__DEV__) computePhase.label = prevComputePhase;
        // A getter that threw read what it read before it threw, and whoever read it depends on that too: it
        // runs again once one of those moves — a row whose callback threw waits for exactly that. The cache
        // stays dirty, so the next read computes again.
        if (threw) for (const dep of this.deps) trackDependency(dep);
      }

      // Subscribe to the new dependencies synchronously, so a later write
      // can mark it to compute again.
      for (const dep of this.deps) {
        dep[attach](this);
      }
    }

    // Whatever this compute depends on, whoever is reading it depends on
    // too. Without this, a cache HIT touches no State at all, so the reader
    // records nothing and never invalidates: a @compute reading another
    // @compute returned a stale value forever. Runs on the hit path as well
    // as the miss path — the hit is exactly the broken case.
    //
    // Through `trackDependency` rather than the tracker directly, because a
    // reader can also be an EFFECT, and an effect reading a fresh compute
    // used to subscribe to nothing at all — the deps went to the tracker
    // scope, which an effect is not in.
    for (const dep of this.deps) trackDependency(dep);

    return this.value;
  }
}
