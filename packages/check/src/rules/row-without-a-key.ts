import { positionOf } from "../syntax";
import { openingOf } from "./element";
import { rowCallbackFor } from "./row-callback";
import type { ElementRule } from "./rule";

/**
 * A row built from data, with no `key` on it.
 *
 * Two ways to build rows and both are covered, because the argument for writing a key is the same
 * on both sides and the consequence of leaving it out only differs in how quietly it fails.
 *
 * **From `.map()`**, rows have no identity at all without a key: they are matched by POSITION. Add
 * or remove anywhere but the end and every row below it inherits the previous row's state and DOM —
 * a half-typed input, an open menu, a scroll position, all one row off, while the page still looks
 * right. That is `RMD023` at runtime.
 *
 * **From `list()`**, a row without a key throws, in every build — that is `RMD067` at runtime. A
 * list finds a row by its item while the item is the same object, and by its key once a new object
 * stands for it: a refetch, a `JSON.parse`, a `.map()` over a response. There the key is all there
 * is, so the list refuses a row that has none, and this rule finds it before anything runs.
 */
export interface RowWithoutAKeyIssue {
  /** The tag of the row. */
  tag: string;
  /** How the rows are built, because the two need different advice. */
  via: "map" | "list";
  file: string;
  line: number;
  column: number;
}

export const rowWithoutAKey = {
  id: "row-without-a-key",

  report: {
    severity: "error",
    reportedWhen: "a row built by `map` or by `list()` has no `key`",
    // `RMD023` is the `map` half — rows matched by position. `RMD067` is the `list()` half: the
    // row throws. This rule reports the source of both, which is a row with no key.
    alsoReportedAs: ["RMD023", "RMD067"],
    /**
     * The heading names WHICH way the rows were built, when they were all built one way.
     *
     * Read against this repository, every one of the seven reports was a `list()` — and the advice
     * below has to cover both, so it opens with the other case. A heading that said only "rows
     * built from data" left a reader matching a paragraph about position-matching against seven
     * reports none of which is about it.
     */
    heading: (found) => {
      const kinds = new Set(found.map((issue) => issue.via));
      const built = kinds.size === 1 ? ` built by \`${[...kinds][0]}\`` : " built from data";
      return `${found.length} row(s)${built} with no \`key\`:`;
    },
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      issue.via === "map"
        ? `    <${issue.tag}> comes from a \`map\`, so without a key these rows are matched by position.`
        : `    <${issue.tag}> comes from a \`list\`, which throws for a row without a key.`,
    ],
    advice:
      "Give each row a `key` from your data — an id. Not the array index, which IS the position and\n" +
      "so says nothing a position did not already say.\n\n" +
      "A finding names which of the two it found, and they fail differently.\n\n" +
      "`map` has no identity without a key at all: rows are matched by position, so inserting or\n" +
      "removing anywhere but the end hands every row below it the previous row's state and DOM.\n\n" +
      "`list` requires a key on every row, and throws without one, in every build: once its data\n" +
      "arrives fresh, every object is new, and the key is what names the row each one replaces.\n\n",
  },

  read(element, { has, resolve }) {
    if (has("key")) return [];

    // `row-callback.ts` carries the walk and the note on what it can and cannot reach. A callback
    // lifted into a `const` is the same callback, and this rule was silent on every one of them.
    const built = rowCallbackFor(element, resolve);
    if (built === undefined) return [];

    /**
     * The tag as WRITTEN, host or component alike — unlike every other rule in this family, which
     * asks about markup and so ignores a component. A row is usually `<Row item={…} />`, and a key
     * on a component is exactly as meaningful as one on a `<tr>`: it is what the diff matches on,
     * and the component is what holds the state that goes to the wrong row without it.
     */
    const tag = openingOf(element).tagName.getText();
    return [{ tag, via: built.via, ...positionOf(openingOf(element)) }];
  },
} as const satisfies ElementRule<RowWithoutAKeyIssue>;
