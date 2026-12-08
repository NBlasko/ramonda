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
 * are written out instead. The seventh found the uses an open list missed; the list is closed now.
 */
describe("the owner handed whole in a hook's props", () => {
  test("every shape that hides what is read is refused, where it is handed", () => {
    const found = run().findings["owner-handed-on-in-hook-props"];
    expect(found.map((one) => `${one.line} ${one.handed} ${one.in}`)).toEqual([
      "53 owner labelOf(self)",
      "54 owner labelOf(this)",
      "55 props pageOf(self.props)",
      "56 props JSON.stringify(self.props)",
      "57 owner readsRest(self)",
      "58 owner (usesArguments as (...all: un…",
      "59 owner second(...([] as []), self)",
      "60 owner labelOf.apply(null, [self])",
      "61 owner labelOf.bind(null, self)",
      "62 owner readsThis.call(self)",
      "63 owner holds({ o: self })",
      "64 owner new Holder(self)",
      "65 owner fns[0](self)",
      // In the own method `a14` calls — reported where it is handed, once.
      "46 owner labelOf(this)",
      "67 props holds({ p: self.props })",
      "69 owner labelOf(self)",
      "69 props pageOf(self.props)",
      // The seventh review: off the closed list of uses, or to a signature that hides a read.
      "84 owner labelOf(self ?? null)",
      "85 owner labelOf(self.tick > 0 ? self …",
      "87 owner [self]",
      "92 owner ({ tick } = self)",
      "95 owner viaProps(self)",
      "96 owner viaArrow(self)",
      "97 owner Object.is(self, self.props)",
      "97 props Object.is(self, self.props)",
      // The eighth review: a bag local used elsewhere; an alias in a `let`, and the write to it; a key
      // only known at run time, read and destructured.
      "125 owner labelOf(self)",
      "130 owner s = self",
      "131 owner s = self",
      "134 owner self[keyName]",
      "136 owner { [keyName]: v } = self",
    ]);
  });

  test("the report names the component, the hook and what is handed", () => {
    const [first] = run().findings["owner-handed-on-in-hook-props"];
    expect(first).toMatchObject({ component: "Card", hook: "Plain", handed: "owner" });
  });
});
