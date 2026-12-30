import { positionOf } from "../syntax";
import { openingOf } from "./element";
import { NEEDS_PARENT, enclosingElement, enclosingTag } from "./html";
import type { ElementRule } from "./rule";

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
  /** What it was found inside, or `undefined` when it was found at the top of a render. */
  found?: string;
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
      `    <${issue.tag}> is ${issue.found ? `inside <${issue.found}>` : "not inside any element here"}, ` +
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
      "An element reached through a component is NOT reported here — what a component renders is\n" +
      "decided inside it, and it may well be the parent this tag needs.\n\n",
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
    if (tag === undefined) return [];

    const wants = NEEDS_PARENT[tag];
    if (wants === undefined) return [];

    /**
     * No enclosing element at all means this is the root of a render, or was returned from
     * somewhere this cannot follow. Either way the parent is decided elsewhere, so nothing is
     * claimed about it.
     */
    if (enclosingElement(element) === undefined) return [];

    /**
     * A COMPONENT in between makes the real parent unknowable: what `<Layout>` renders is decided
     * inside `Layout`, and it may well be the `<table>` this row needs. Going quiet here is the
     * same silence contract every other rule keeps.
     */
    const found = enclosingTag(element);
    if (found === undefined) return [];

    /**
     * `<table><tr>` is legal HTML, and a browser's `appendChild` keeps it as written. The PARSER puts a
     * `<tbody>` around the row, so the page a server sends has an element the client's tree does not:
     * planted in an app with a test for every page, only hydrating the page said so, as `RMD007`.
     */
    if (tag === "tr" && found === "table" && resolve.firstRender().sends(element)) {
      return [{ tag, found, wants: ROW_PARENTS_ON_A_SERVER, ...positionOf(openingOf(element)) }];
    }
    if (wants.includes(found)) return [];

    return [{ tag, found, wants, ...positionOf(openingOf(element)) }];
  },
} as const satisfies ElementRule<TagNeedsItsParentIssue>;
