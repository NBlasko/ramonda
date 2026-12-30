import { positionOf } from "../syntax";
import { openingOf } from "./element";
import { NEEDS_PARENT } from "./html";
import { givenHere, surroundingsOf } from "./markup";
import type { ElementRule } from "./rule";
import { mayMeet } from "./when";

/**
 * A tag that only means anything inside a particular parent, written somewhere else.
 *
 * `<tr>` outside a table, `<option>` outside a select, `<summary>` outside a details. The HTML
 * parser does not keep these where they were written — it moves them, or drops them, or closes the
 * element it was in the middle of. So the tree the browser builds is not the tree in the source,
 * and everything downstream reasons about the wrong one.
 *
 * ## Why this is worth a static rule
 *
 * Nothing catches it at runtime any more, and what used to come closest was about a different
 * fault: `RMD010` reported a COMPONENT's host element landing in a parent that would not take it,
 * and a component has no element now — the tag this rule reads is one somebody wrote.
 *
 * What is left at runtime is worse than nothing: hydration reports a bad nesting as `RMD007`, a
 * server/client MISMATCH, because the parser moved the node and the client's tree no longer matches
 * the server's. The advice RMD007 gives is about non-determinism, so a reader is sent looking for a
 * clock or a random number that is not there.
 */
export interface TagNeedsItsParentIssue {
  /** The tag that was misplaced. */
  tag: string;
  /** The component that gives the tag, when it is not written here. */
  givenBy?: string;
  /** What it was found inside, or `undefined` when it was found at the top of a render. */
  found?: string;
  /** The component that puts that around it, when it is not written here. */
  foundBy?: string;
  /** The parents it may have, for advice that does not make the reader look them up. */
  wants: readonly string[];
  file: string;
  line: number;
  column: number;
}

/** Where a row stays put once its page goes through a parser. */
const ROW_PARENTS_ON_A_SERVER = ["tbody", "thead", "tfoot"] as const;

export const tagNeedsItsParent = {
  id: "tag-needs-its-parent",

  report: {
    severity: "error",
    reportedWhen:
      "a tag is written outside the parent it requires — `<tr>` with no table above it, " +
      "`<option>` with no select; `<tr>` straight in a `<table>`, where a server surely sends it",
    alsoReportedAs: "RMD028",
    heading: (found) => `${found.length} tag(s) written outside the parent they need:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.tag}>${issue.givenBy ? `, which <${issue.givenBy}> gives,` : ""} is ` +
        (issue.found ? `inside <${issue.found}>` : "not inside any element here") +
        `${issue.foundBy ? `, which <${issue.foundBy}> puts around it` : ""}, ` +
        `and belongs in ${issue.wants.map((tag) => `<${tag}>`).join(" or ")}.`,
    ],
    advice:
      "The HTML parser does not leave these where they are written. It moves them, drops them, or\n" +
      "closes the element it was in the middle of — so the tree the browser builds is not the tree\n" +
      "in your source, and every measurement, selector and hydration step after that reasons about\n" +
      "the wrong one.\n\n" +
      "On a server-rendered page the symptom is especially misleading: the parser moves the node,\n" +
      "the client's tree stops matching the server's, and it is reported as a hydration mismatch\n" +
      "whose advice is about clocks and random numbers. A `<tr>` straight in a `<table>` is that case and\n" +
      "no other: legal, and the parser puts a `<tbody>` around it. Write the `<tbody>` yourself.\n\n" +
      "A component adds nothing of its own to the page, so what it gives and what it puts around its\n" +
      "children count as if they were written here. One this cannot follow is left alone.\n\n",
  },

  /**
   * Neither half of this is an attribute, so the family's spread guard has nothing to protect.
   *
   * The subject is the TAG and the element ENCLOSING it. `<li {...rest}>` is an `<li>` whatever
   * `rest` carries, and what it sits inside is decided by the markup around it. Measured on
   * `fixtures/spread-sweep`: an `<li>` with no list around it went unreported for a spread that
   * could not have changed the answer.
   */
  evenWhenSpreading: true,

  read(element, { tag, resolve }) {
    const opening = openingOf(element);
    const givenBy = tag === undefined ? opening.tagName.getText() : undefined;
    const given =
      tag === undefined
        ? givenHere(opening, resolve).filter((one) => !one.inside)
        : [{ tag, isSometimes: false, when: [] }];
    const needy = given.filter((one) => NEEDS_PARENT[one.tag] !== undefined);
    if (needy.length === 0) return [];
    const mayBeNothing = tag === undefined && resolve.markupOf(opening.tagName)?.mayBeNothing === true;

    /**
     * Nothing around it means this is the root of a render, was returned from somewhere this cannot follow, or
     * stands in a component whose markup is not known. Either way the parent is decided elsewhere, so nothing is
     * claimed about it.
     */
    const around = surroundingsOf(element, resolve);

    const reported = new Set<string>();
    return needy.flatMap(({ tag: one, isSometimes, when }) => {
      if (reported.has(one)) return [];
      const wants = NEEDS_PARENT[one] ?? [];
      /**
       * `<table><tr>` is legal HTML, and a browser's `appendChild` keeps it as written. The PARSER puts a
       * `<tbody>` around the row, so the page a server sends has an element the client's tree does not:
       * planted in an app with a test for every page, only hydrating the page said so, as `RMD007`.
       */
      const isSure = !isSometimes && !mayBeNothing && around.isSure;
      const isMovedByTheParser = (found: string): boolean =>
        one === "tr" && found === "table" && isSure && resolve.firstRender().sends(element);
      const wrong = around.nearest.find(
        ({ tag: found, when: isThere }) =>
          (!wants.includes(found) || isMovedByTheParser(found)) && mayMeet(when, isThere),
      );
      if (wrong === undefined) return [];
      reported.add(one);
      return [
        {
          tag: one,
          ...(givenBy === undefined ? {} : { givenBy }),
          found: wrong.tag,
          ...(wrong.by === undefined ? {} : { foundBy: wrong.by }),
          wants: isMovedByTheParser(wrong.tag) ? ROW_PARENTS_ON_A_SERVER : wants,
          ...positionOf(opening),
        },
      ];
    });
  },
} as const satisfies ElementRule<TagNeedsItsParentIssue>;
