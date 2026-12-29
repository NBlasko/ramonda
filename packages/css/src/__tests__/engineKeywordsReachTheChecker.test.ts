import { describe, expect, test } from "vitest";
import { checkSource } from "../compiler";
import { ENGINE_KEYWORDS } from "../compiler/keywords.engine.generated";
import { KEYWORDS } from "../compiler/keywords.generated";

/**
 * A word an engine was measured accepting is a word the checker accepts, whatever shape the
 * property's grammar has.
 *
 * The merge used to happen only where the grammar is a union of single keywords. mdn-data 2.39 gave
 * `margin-trim` a grammar with a `||` in it, so the row came from the grammar alone and
 * `margin-trim: inline` — taken by an older WebKit, and passed before — was refused (review).
 */
describe("the words the engines added", () => {
  const pairs = Object.entries(ENGINE_KEYWORDS).flatMap(([name, words]) => words.map((word) => [name, word] as const));

  test.each(pairs)("%s: %s is in the checker's row", (name, word) => {
    const row = KEYWORDS[name];
    if (row === undefined) return;
    expect(row.split(" ")).toContain(word.toLowerCase());
  });

  /** Asked for NO finding, not for one rule's silence: past `unknown-value`, `invalid-value` refused it. */
  test.each(pairs)("%s: %s is not reported at all", (name, word) => {
    const found = checkSource(`export const a = <div className={@@( ${name}: ${word}; )}>x</div>;\n`, "A.tsx");
    expect(found).toEqual([]);
  });

  /** Measured: all three engines refuse each of these. */
  test.each([
    ["margin-trim", "inlin"],
    ["margin-trim", "3px"],
    ["margin-trim", "#fff"],
    ["margin-trim", "inline 3px"],
    ["margin-trim", "block inline"],
    ["margin-trim", "none inline"],
    ["margin-trim", "inline inline"],
    ["margin-trim", "block-start inline"],
    ["flex-wrap", "3px"],
    ["flex-wrap", "wrap nowrap"],
  ])("and %s: %s, which no engine takes, still is", (name, value) => {
    const found = checkSource(`export const a = <div className={@@( ${name}: ${value}; )}>x</div>;\n`, "A.tsx");
    expect(found).toHaveLength(1);
  });
});

/** What a page substitutes, no grammar can read. Measured in WebKit, which takes each. */
describe("a value the page substitutes", () => {
  test.each([
    "width: inherit(--x)",
    "margin: inherit(--x) 2px",
    "color: inherit(--x)",
    "width: random-item(--a, 1px, 2px)",
  ])("%s is not reported", (written) => {
    expect(checkSource(`export const a = <div className={@@( ${written}; )}>x</div>;\n`, "A.tsx")).toEqual([]);
  });
});
