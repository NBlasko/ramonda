import { describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const run = () => analyzeProject(join(here, "fixtures", "fresh-hook-props", "tsconfig.json"));

/**
 * An object literal written into a HOOK's props — a context value above all.
 *
 * The sister of `fresh-object-in-props`, where a PARENT writes the literal in JSX. Measured in
 * core before this was written, counting a CONSUMER's renders while a different key of the same
 * provider moved three times: four renders with the literal, one with `@StableProps` on the
 * provider, and one when the callback reads nothing at all.
 */
describe("a hook prop rebuilt when the callback runs again", () => {
  test("every reactive read that can make the callback run again is followed", () => {
    const found = run().findings["fresh-object-in-hook-props"];

    expect(found.map((issue) => `${issue.hook}.${issue.prop}:${issue.kind} <- ${issue.rebuiltBecauseOf}`)).toEqual([
      "Plain.conf:object <- this.tick",
      "Plain.conf:object <- this.n",
      "Plain.conf:object <- this.props.id",
      "Plain.conf:object <- this.upstream",
      "BaseProvider.conf:array <- this.tick",
      "Plain.conf:object <- self.tick",
      "Plain.conf:object <- self.props.id",
      "Plain.conf:object <- self.tick",
      "Plain.conf:object <- tick",
      "Plain.conf:object <- all.tick",
      // A destructure takes more than the key is made of: only the binding the key reads is its own.
      "Plain.conf:array <- self.props.page",
      "Plain.conf:array <- self.tick",
      // One method or getter away: what it reads is read when the callback runs.
      "Plain.conf:object <- this.currentPage()",
      "Plain.conf:object <- self.shownPage",
      // A rest copy of the owner reads every `@state` it copies, wherever `all` is then used.
      "Plain.conf:object <- ...all",
      // The owner destructured reads what it names at the call, used or not.
      "Plain.conf:object <- _unused",
    ]);
  });

  /**
   * The silence this rule stands on, and the reason it is not just "a literal in a callback".
   *
   * The props callback is CACHED on the signals it read: one that reads none is called once, at
   * mount, and a literal inside it then keeps one identity for the life of the component. That is
   * not a fault, it is what `apps/playground-core` relies on for its query defaults — and a rule
   * reporting it would be reporting correct code at the one place the framework is at its best.
   */
  test("a callback that reads nothing reactive is silent", () => {
    const found = run().findings["fresh-object-in-hook-props"];
    expect(found.map((issue) => issue.rebuiltBecauseOf)).not.toContain("this.plain");
    expect(found.map((issue) => issue.rebuiltBecauseOf)).not.toContain("self.plain");
    // Sixteen of the `use` calls in the fixture are reported, so a leak shows as a count.
    expect(found).toHaveLength(16);
  });

  /**
   * A declared key, on a hook and on a Provider — which takes it on a SUBCLASS, because
   * `createContext` hands back a class rather than a declaration site.
   */
  test("a key the hook declared with @StableProps is not reported", () => {
    const hooks = run().findings["fresh-object-in-hook-props"].map((issue) => issue.hook);
    expect(hooks).not.toContain("Settled");
    expect(hooks).not.toContain("SettledProvider");
  });

  /**
   * The declaration made at the context's CREATION, which is the spelling the advice now gives.
   *
   * It has to be read here or the rule reports the very fix it recommends — the failure this rule
   * has already had once, when an alias hid a subclass's decorator.
   */
  test("a key declared in createContext's stableProps is not reported either", () => {
    const hooks = run().findings["fresh-object-in-hook-props"].map((issue) => issue.hook);
    expect(hooks).not.toContain("SettledAtCreation");
  });

  /**
   * The guard that keeps this shippable: a `.d.ts` carries no decorators, so `@StableProps` on an
   * installed hook cannot be seen from outside the package that wrote it — `@ramonda/query`
   * declares `key` and `invalidates` exactly that way. A rule that cannot tell a missing
   * declaration from an invisible one may not report either.
   */
  test("a hook reached through a declaration file is never reported", () => {
    const hooks = run().findings["fresh-object-in-hook-props"].map((issue) => issue.hook);
    expect(hooks).not.toContain("InstalledHook");
  });
});
