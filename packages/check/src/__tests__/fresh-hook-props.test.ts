import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const run = () => analyzeProject(join(here, "fixtures", "fresh-hook-props", "tsconfig.json"));
const fixture = readFileSync(join(here, "fixtures", "fresh-hook-props", "app.tsx"), "utf8").split("\n");
/**
 * The line a member's `conf` key is written on — where an issue is reported — read off the fixture so it
 * cannot go stale: the first `conf:` or `{ conf,` at or after the member's own line.
 */
const lineOf = (start: string): number => {
  const from = fixture.findIndex((line) => line.trimStart().startsWith(start));
  if (from < 0) throw new Error(`no line starts with ${start}`);
  const at = fixture.findIndex((line, index) => index >= from && /(^\s*|[{,(]\s*)conf\s*[:,}]/.test(line));
  if (at < 0) throw new Error(`no conf after ${start}`);
  return at + 1;
};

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
      "Plain.conf:object <- ...all",
      // Any use of the owner, by the use itself: a method called, the owner handed on, a function taken
      // off it and run elsewhere, a function the callback runs, a getter in the props, a name taken
      // beside the value — the shapes thirteen review rounds found the following walk missing.
      "Plain.conf:object <- self.load()",
      "Plain.conf:object <- labelOf(self)",
      "Plain.conf:object <- run",
      "Plain.conf:object <- self.tools",
      "Plain.conf:object <- self.arrowTick",
      "Plain.conf:object <- self.plain",
      "Plain.conf:object <- self.plain",
      "Plain.conf:array <- tick",
      "Plain.conf:array <- page",
      "Plain.conf:object <- self",
      // A plain field used other than as a value in the props: any use counts, signal or not.
      "Plain.conf:object <- self.plain",
      // The fifteenth review: the props spread, into the props or markup there; `this` in a method's
      // computed key; a local alias of the owner or its props, used beside the value; an inherited
      // member a declaration file declares.
      "Plain.conf:object <- self.props",
      "Plain.conf:object <- self.props",
      "Plain.conf:object <- this.tick",
      "Plain.conf:array <- s.plain",
      "Plain.conf:array <- page",
      // The sixteenth review: an alias through a written-out array; a nested destructure of a written-out
      // object, a read beside the part taken; an instantiation expression; a getter in the props
      // reaching a function beside it through `this`.
      "Plain.conf:array <- s.tick",
      "Plain.conf:array <- self.tick",
      "Plain.conf:object <- self.maker",
      "Plain.conf:object <- self.tick",
      // The seventeenth review: a name taken beside the value through a literal written there; a read
      // beside a spread in one; `this` in a class's member name and in its `extends`.
      "Plain.conf:array <- page",
      "Plain.conf:array <- self.tick",
      "Plain.conf:object <- this.tick",
      "Plain.conf:object <- this.tick",
      // The eighteenth review: an alias through a conditional; a member read off an alias of the props;
      // a decorator on a method of a class built in the callback; a name under a parameter's default.
      "Plain.conf:array <- s.tick",
      "Plain.conf:array <- p.load",
      "Plain.conf:object <- this.tick",
      "Plain.conf:array <- page",
      // The twenty-second review: `super`, `arguments`, a computed key under a default.
      "Plain.conf:object <- super.render()",
      "Plain.conf:object <- arguments[0]",
      // The twenty-fifth review: a callback handed by name.
      "Plain.conf:object <- self.tick",
      // The twenty-seventh review: `arguments` in a shared `function`, an overloaded function, a bag
      // held by a `const`, and both arms of a branch.
      "Plain.conf:object <- arguments[0]",
      "Plain.conf:object <- self?.tick",
      "Plain.conf:object <- self.tick",
      "Plain.conf:object <- self.tick",
      "Plain.conf:array <- self.tick",
      // The twenty-eighth review: a method handed as `this.build`, `this` bound by core.
      "Plain.conf:object <- this.tick",
      // Round 2 of fix/hook-props-followups: a side read in a called local function; round 4: a bag
      // returned through a `let`; round 3: the helper held by a `const`.
      "Plain.conf:object <- self.tick",
      "Plain.conf:object <- self.tick",
      "Plain.conf:object <- self.tick",
      // The cost, accepted: a method of a class written in the callback (twenty-first review).
      "Plain.conf:object <- self.tick",
      // The cost, accepted: a value read off the owner used again beside the value.
      "Plain.conf:array <- id.length",
      "Plain.conf:object <- self.count",
      // A `declare` re-declaring a base's `@state`, and an `accessor` with a decorator of the app's own.
      "Plain.conf:object <- self.tick",
      "Plain.conf:object <- self.theme",
      // TODO item 7: a subclass redeclares the plain field handed over as a `@state`.
      "Plain.conf:object <- self.mode",
      "Plain.conf:object <- self.mode",
      "Plain.conf:object <- self.mode",
      "Plain.conf:object <- self.mode",
    ]);
  });

  /**
   * The silence this rule stands on, and the reason it is not just "a literal in a callback".
   *
   * The props callback is CACHED on the signals it read: one that reads none is called once, at
   * mount, and a literal inside it then keeps one identity for the life of the component. That is
   * not a fault, it is what `apps/playground-core` relies on for its query defaults — and a rule
   * reporting it would be reporting correct code at the one place the framework is at its best.
   *
   * So a callback that does not use its owner is silent, and so is one that uses it only inside the
   * value, or only inside a function in the props — which runs later, not while the callback does.
   */
  test("a callback that does not use its owner where it runs is silent", () => {
    const found = run().findings["fresh-object-in-hook-props"];
    const lines = found.map((issue) => issue.line);
    // `f`, a plain field handed over as it is (`g`, `o`), the keys made of what they read (`r`, `t`,
    // `u`, `v`), the function handed over (`s2`), and `v1` to `v27` in `AnyUse`.
    for (const silent of [
      "f = ",
      "g = ",
      "o = ",
      "r = ",
      "s2 = ",
      "t = ",
      "u = ",
      "v = ",
      "v1 = ",
      "v2 = ",
      "v3 = ",
      "v4 = ",
      "v5 = ",
      "v6 = ",
      "v7 = ",
      "v8 = ",
      "v9 = ",
      "v10 = ",
      "v11 = ",
      "v12 = ",
      "v13 = ",
      "v14 = ",
      "v15 = ",
      "v16 = ",
      "v17 = ",
      "v18 = ",
      "v19 = ",
      "v20 = ",
      "v21 = ",
      "v22 = ",
      "v23 = ",
      "v24 = ",
      "v25 = ",
      "v26 = ",
      "v27 = ",
    ]) {
      expect(lines).not.toContain(lineOf(silent));
    }
    // Fifty-nine of the `use` calls in the fixture are reported, so a leak shows as a count.
    expect(found).toHaveLength(59);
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
