import { describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const run = () => analyzeProject(join(here, "fixtures", "owner-handed-on", "tsconfig.json"));

/**
 * The owner, or all of its props, used whole while a hook's props callback runs — handed to a function,
 * or anywhere off a closed list. What such a function reads is in its body, and following bodies did
 * not converge — six review rounds, each finding new shapes — so the shape is refused, and the reads
 * are written out instead. The seventh found the uses an open list missed; the list is closed now. The
 * thirteenth narrowed it after six more rounds on which functions could be trusted with the owner: none
 * is, a signature that names what it reads included.
 */
describe("the owner handed whole in a hook's props", () => {
  test("every shape that hides what is read is refused, where it is handed", () => {
    const found = run().findings["owner-handed-on-in-hook-props"];
    expect(found.map((one) => `${one.line} ${one.handed} ${one.in}`)).toEqual([
      "54 owner labelOf(self)",
      "55 owner labelOf(this)",
      "56 props pageOf(self.props)",
      "57 props JSON.stringify(self.props)",
      "58 owner readsRest(self)",
      "59 owner (usesArguments as (...all: un…",
      "60 owner second(...([] as []), self)",
      "61 owner labelOf.apply(null, [self])",
      "62 owner labelOf.bind(null, self)",
      "63 owner readsThis.call(self)",
      "64 owner holds({ o: self })",
      "65 owner new Holder(self)",
      "66 owner fns[0](self)",
      // In the own method `a14` calls — reported where it is handed, once.
      "47 owner labelOf(this)",
      "68 props holds({ p: self.props })",
      "70 owner labelOf(self)",
      "70 props pageOf(self.props)",
      // The ninth review: the owner spread outside the props.
      // The thirteenth review narrowed the rule: handed to ANY function is refused — a signature that
      // names what it reads, a constructor's, one that receives nothing; the owner as `this` by `.call`,
      // `.apply` or `.bind`.
      "77 owner labelOfDeclared(self)",
      "78 props pageOfDeclared(self.props)",
      "79 owner new Takes(self)",
      "83 owner holds({ ...self }) + holds({ …",
      // The seventh review: off the closed list of uses, or to a signature that hides a read.
      "85 owner new (Empty as new (...all: un…",
      "89 owner labelOf(self ?? null)",
      "90 owner labelOf(self.tick > 0 ? self …",
      "92 owner [self]",
      "97 owner ({ tick } = self)",
      "100 owner viaProps(self)",
      "101 owner viaArrow(self)",
      "102 owner Object.is(self, self.props)",
      "102 props Object.is(self, self.props)",
      // The eighth review: a bag local used elsewhere; an alias in a `let`, and the write to it; a key
      // only known at run time, read and destructured.
      "120 owner labelOfX(self)",
      "121 owner self.helper.call(self)",
      "121 owner self.helper.apply(self, [])",
      "122 owner self.helper.bind(self)",
      "130 owner labelOf(self)",
      "135 owner s = self",
      "136 owner s = self",
      "139 owner self[keyName]",
      "141 owner { [keyName]: v } = self",
      // The ninth review: a method bound and handed on; a rest copy handed on whole; a key only known at
      // run time beside a signal, in a local and in the parameter, and under `props`.
      "147 owner self.helper.bind(self)",
      "150 owner holds(all)",
      "153 owner { tick, [keyName]: v } = self",
      "156 owner { [keyName]: v, props }: Card",
      "158 owner { props: { [propKey]: v }, } …",
      "163 owner byKey(self)",
      // The tenth review: the props to a signature with a key only known at run time; the owner to one
      // that also reads `arguments`.
      "166 props pick(self.props)",
      "167 owner labelArgs(self)",
      // The eleventh review: a signature taking a rest copy; a helper in a `let` or a field; a call through
      // the owner to a function none of its members declares; a signature naming a plain field holding
      // functions; a default and a computed key in a local destructure, beside a signal.
      "172 owner restSig(self)",
      "173 owner letHelper(self)",
      "174 owner helpers.take(self)",
      "175 owner self.tools.run()",
      "175 owner self.made.read()",
      "176 owner takesTools(self)",
      "176 owner takesMade(self)",
      "178 owner labelOf(self)",
      "182 owner { tick, [labelOf(self)]: v } …",
      "182 owner labelOf(self)",
      // The twelfth review: a helper in an object or a method of another class; a function a plain field
      // holds, called through a destructured name or a `const`; the owner spread into markup handed on; a
      // method of an installed package; `.call` on a name a subclass holds in a field.
      "188 owner helpers.fixed(self)",
      "188 owner constHelper(self)",
      "190 owner takesLabel(self)",
      "194 owner objHelpers.labelOf(self)",
      "194 owner util.labelOf(self)",
      "195 owner tools.run()",
      "198 owner t.run()",
      "200 owner {...self}",
      "201 owner self.bus.emit()",
      // The thirteenth review: a member called off the owner, or a destructured name, holding a function
      // from elsewhere; `.call` on a member, whatever `this`, a static twin's too; `==`; an array spread.
      "207 owner self.fmt()",
      "207 owner runner()",
      "209 owner self.runner.call(null)",
      "209 owner self.twin.call(self)",
      '210 owner self == ("0" as unknown)',
      "211 owner [...(self as unknown as numbe…",
      "245 owner self.helper.call(self)",
    ]);
  });

  test("the report names the component, the hook and what is handed", () => {
    const [first] = run().findings["owner-handed-on-in-hook-props"];
    expect(first).toMatchObject({ component: "Card", hook: "Plain", handed: "owner" });
  });
});
