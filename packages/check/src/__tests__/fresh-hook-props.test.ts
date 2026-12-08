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
      // The member a call finds is the one with a body, wherever a setter or an overload stands.
      "Plain.conf:object <- this.shown",
      "Plain.conf:object <- this.pageOf()",
      // Raised by a review: a private method, an arrow field, the source of the key, the call as written,
      // and a nested destructure of the parameter's props.
      "Plain.conf:object <- this.#currentTick()",
      "Plain.conf:object <- this.arrowTick()",
      "Plain.conf:array <- self.props.page",
      "Plain.conf:object <- this.tickPlus(2)",
      "Plain.conf:array <- _p",
      // `props` handed whole to a parameter that takes them whole: counted, and refused.
      "Plain.conf:object <- holds(props)",
      "Plain.conf:object <- props.page",
      "Plain.conf:object <- props",
      // The second review: every destructure of the owner or its props goes through one reader, in a
      // local as in the parameter; a getter runs on the read; a bracketed key is followed; a cast does
      // not hide a read off `props`.
      "Plain.conf:array <- self.props.page",
      "Plain.conf:array <- props.page",
      "Plain.conf:object <- arrowTick()",
      "Plain.conf:object <- this.fnGetter()",
      "Plain.conf:object <- holds(self.props)",
      "Plain.conf:object <- self.tick",
      'Plain.conf:object <- this["cur"]()',
      "Plain.conf:object <- props",
      // The third review and its siblings: how the owner and its props are reached (an alias, a
      // function handed them, a local destructure), how a member is named (`["x"]`, a quoted key),
      // what runs a member (a getter taken, `.call`, `.apply`, `.bind()()`, a field off the rest copy).
      "Plain.conf:object <- readsPage(self.props)",
      "Plain.conf:object <- p",
      "Plain.conf:object <- s.tick",
      "Plain.conf:object <- readsPage(props)",
      "Plain.conf:object <- Object.keys(self.props)",
      "Plain.conf:object <- shownPage",
      "Plain.conf:object <- self.shownPage",
      "Plain.conf:object <- _g",
      "Plain.conf:object <- props",
      // A hook field destructured is read where it is used.
      "Plain.conf:object <- q",
      "Plain.conf:array <- all.arrowTick()",
      "Plain.conf:object <- this.cur.call(this)",
      "Plain.conf:object <- this.cur.apply(this, [])",
      // `.bind` is a call out of sight since the thirteenth review, named where it is.
      "Plain.conf:object <- this.cur.bind(this)",
      "Plain.conf:object <- this.cur()",
      'Plain.conf:object <- this["tick"]',
      'Plain.conf:object <- self["props"].page',
      'Plain.conf:object <- self.props["page"]',
      "Plain.conf:object <- _q",
      // The owner handed whole to a parameter that takes it whole: counted, and refused. Or spread.
      "Plain.conf:object <- readsTick(self)",
      "Plain.conf:object <- readsTick(this)",
      "Plain.conf:object <- Object.keys({ ...self }).length",
      // Handed on: whole, here or in another file; a destructured parameter that names a signal,
      // wherever it stands, a constructor's too; the props to one that names a prop.
      "Plain.conf:object <- readsTickElsewhere(self)",
      "Plain.conf:object <- readsPlain(self)",
      "Plain.conf:object <- readsDestructured(self)",
      "Plain.conf:object <- readsSecond(1, self)",
      "Plain.conf:object <- new Takes(self)",
      "Plain.conf:object <- pageOf(self.props)",
      "Plain.conf:object <- takesCounter(self)",
      // Since the thirteenth review, handed to ANY function: one naming a plain field, one that receives
      // nothing.
      "Plain.conf:object <- readsPlainDestructured(self)",
      "Plain.conf:object <- new (Empty as new (...all: un…",
      "Plain.conf:object <- (noParameter as (...all: unkn…",
      // The owner spread outside the props: refused, whatever it copies.
      "Plain.conf:object <- holdsProps({ ...self })",
      // What RUNS while the callback runs, by a closed list: a getter read again after a destructure took
      // it; a generator called, iterated or not; a read before an `await` that is not a statement of the
      // body; a function written in the callback or an own method unless the list says it does not run.
      "Plain.conf:array <- self.cur2",
      "Plain.conf:object <- this.ticks()",
      "Plain.conf:object <- self.tick",
      ...Array(6).fill("Plain.conf:object <- this.ticks()"),
      "Plain.conf:object <- this.outer()",
      "Plain.conf:object <- self.tick",
      "Plain.conf:object <- this.afterTry()",
      "Plain.conf:object <- this.forCondition()",
      "Plain.conf:object <- this.inIf(false)",
      "Plain.conf:object <- this.inTernary(false)",
      "Plain.conf:object <- this.inAnd(false)",
      "Plain.conf:object <- this.inWhile(false)",
      "Plain.conf:object <- this.inFor()",
      "Plain.conf:object <- this.inForOf()",
      "Plain.conf:object <- this.inCase(0)",
      "Plain.conf:object <- this.inCatch()",
      "Plain.conf:object <- this.inOptional()",
      "Plain.conf:object <- this.heldAndHanded()",
      "Plain.conf:object <- this.reader",
      "Plain.conf:object <- this.makeReader()",
      ...Array(9).fill("Plain.conf:object <- self.tick"),
      "Plain.conf:object <- this.heldInArray()",
      "Plain.conf:object <- this.heldInObject()",
      "Plain.conf:object <- this.objectHandedOn()",
      "Plain.conf:object <- this.reader()",
      "Plain.conf:object <- this.makeReader()",
      // The seventh review: a bracketed key, a function taken off a local object, `toJSON`, a closure
      // handed back and never called.
      "Plain.conf:array <- self.tick",
      ...Array(3).fill("Plain.conf:object <- self.tick"),
      // The eighth review: a hook field under a bracketed key, through a local rest copy, and read by a
      // getter written in the bag.
      "Plain.conf:object <- h",
      "Plain.conf:object <- all.q",
      "Plain.conf:object <- self.q",
      // The ninth review: a hook field off a local rest copy; the owner spread outside the props; a
      // method bound and called later.
      "Plain.conf:object <- q",
      "Plain.conf:object <- holdsProps({ ...self })",
      "Plain.conf:object <- self.read.bind(self)",
      // The tenth review: a function called in a getter in the bag; a `catch` after an `await` in its
      // `try`; a function declared after an `await`, called before it.
      "Plain.conf:object <- self.tick",
      "Plain.conf:object <- self.tick",
      "Plain.conf:object <- this.catchFirst()",
      "Plain.conf:object <- self.tick",
      // The eleventh review: a function a plain field holds, called through the owner; a key with a cast.
      "Plain.conf:object <- self.tools.run()",
      'Plain.conf:object <- self["tick" as const]',
      // The twelfth review: a function a plain field holds, called through a destructured name; the owner
      // spread into markup in the props; a method of an installed package.
      "Plain.conf:object <- tools.run()",
      "Plain.conf:object <- self",
      "Plain.conf:object <- self.bus.emit()",
      // The thirteenth review: a member called off the owner, holding a function from elsewhere.
      "Plain.conf:object <- self.fmt()",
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
    // One hundred and twenty-six of the `use` calls in the fixture are reported, so a leak shows as a count.
    expect(found).toHaveLength(126);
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
