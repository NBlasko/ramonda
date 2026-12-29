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

  test("margin-trim: inline is not reported", () => {
    const found = checkSource(`export const a = <div className={@@( margin-trim: inline; )}>x</div>;\n`, "A.tsx");
    expect(JSON.stringify(found)).not.toContain("unknown-value");
  });
});
