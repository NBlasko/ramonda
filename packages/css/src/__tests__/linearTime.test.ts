import { describe, expect, test } from "vitest";
import { cpuTime } from "./cpuTime";
import { importedSites } from "../compiler/references";
import { parseValueSyntax } from "../compiler/valueSyntax";
import { neverTogether, widthSlot } from "../runtime/conditions";
import { rules } from "./rules/helpers";

/**
 * Text an author writes, read in LINEAR time.
 *
 * Every case is the input a ReDoS checker (`recheck`) produced for one pattern, grown to 160,000
 * characters — and every one of them was MEASURED slow before its fix: a pattern whose two parts can
 * both take the same character tries every way of sharing it. The compiler answers the editor on each
 * keystroke and the runtime answers on each render, so a quadratic pattern is a frozen editor or a
 * stalled page the day somebody pastes the wrong thing.
 *
 * Asked as CPU (see `cpuTime`). Each took 1–3 s at 40,000 before its fix, and one never finished; the
 * attribute bracket, planted back, takes 1.5 s there. At four times that length a quadratic pattern
 * costs sixteen times as much and a linear one four, which is the gap the 2.5 s bound sits in: the
 * bracket planted back costs 27 s here, and the dearest linear case — the same bracket — 820 ms inside
 * the whole css suite with coverage, beside core's suite. Linux laptop, Ryzen 5 2500U.
 */
const N = 160_000;
/** `N` spaces, and one more each round so no round is answered from memory — see `cpuTime`. */
const spaces = (round: number) => " ".repeat(N + round);

/** The CPU a case took (see `cpuTime`); refusing the input is an answer too, so a throw is not a failure. */
const quickly = (input: (round: number) => string, read: (text: string) => unknown) =>
  cpuTime(input, (text) => {
    try {
      read(text);
    } catch {
      // Only the cost is asked here.
    }
  });

describe("read in linear time", () => {
  test.each<[string, (round: number) => string, (text: string) => unknown]>([
    // `runtime/conditions.ts`: a feature's value between two runs of spaces.
    [
      "a media pair that never closes",
      (round) => `@media (min-width:${spaces(round)}x`,
      (text) => neverTogether([text], ["@media (max-width: 1px)"]),
    ],
    // Each opening bracket read on to the end of the text, looking for one that closes.
    [
      "a size that opens again and again",
      (round) => "(max-width:".repeat(N / 4 + round),
      (text) => widthSlot([`@media ${text}`]),
    ],
    [
      "a mode that opens again and again",
      (round) => "(hover:".repeat(N / 4 + round),
      (text) => neverTogether([`@media ${text}`], ["@media (hover: none)"]),
    ],
    // A range group: the text before and after the comparison both took a `<`.
    [
      "a range group of nothing but comparisons",
      (round) => `@media (${"<".repeat(N + round)}`,
      (text) => widthSlot([text]),
    ],
    // And the split around the comparison, spaces on either side of nothing.
    [
      "spaces before a comparison that is not there",
      (round) => `@media (width${spaces(round)}x < 40rem)`,
      (text) => widthSlot([text]),
    ],
    // `compiler/valueSyntax.ts`: spaces before a range that never comes.
    ["spaces inside a registered type", (round) => `<length${spaces(round)}x>`, (text) => parseValueSyntax(text)],
    // `compiler/references.ts`: spaces between two names with no `as`.
    [
      "spaces in an import with no `as`",
      (round) => `import { a${spaces(round)}b } from "./x";\n`,
      (text) =>
        importedSites(text, {
          filename: "/a.tsx",
          read: () => "export const a = @@keyframes(\n  from { opacity: 0; }\n);\n",
        }),
    ],
    // `compiler/rules/selectors.ts`: an attribute bracket that never closes.
    ["an attribute bracket that never closes", (round) => `  &[a${"[".repeat(N + round)} { color: red; }`, rules],
  ])("%s", (_what, input, read) => {
    expect(quickly(input, read)).toBeLessThan(2_500);
  });

  /** Each report told a selector that denies every later state, and read it against all of them: 19 s. */
  test("a hundred states of one weight that set one property", () => {
    const states = (round: number) =>
      Array.from({ length: 100 }, (_, at) => `&.c${round}-${at} { color: rgb(${at}, 0, 0); }`).join(" ");
    expect(quickly(states, rules)).toBeLessThan(2_500);
  });

  /** Every longhand of `all` built the sets of every rule again: 7 s. */
  test("a rule for both states that sets `all`", () => {
    const states = (round: number) =>
      `&:hover { all: unset; } &:focus { all: revert; } &:hover:focus { all: revert; } &.c${round} { gap: 1px; }`;
    expect(quickly(states, rules)).toBeLessThan(1_500);
  });

  /** The message spelled a selector out of each arm of one list against each of the other: 11 s. */
  test("four states of sixty-four arms each", () => {
    const list = (round: number, at: number) =>
      Array.from({ length: 64 }, (_, arm) => `.a${round}-${at}-${arm}`).join(", ");
    const states = (round: number) =>
      [0, 1, 2, 3].map((at) => `&:is(${list(round, at)}) { color: rgb(${at}, 0, 0); }`).join(" ");
    expect(quickly(states, rules)).toBeLessThan(2_500);
  });
});
