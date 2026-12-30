import { positionOf } from "../syntax";
import { openingOf } from "./element";
import { NOT_INSIDE_ITSELF } from "./html";
import { givenHere, surroundingsOf } from "./markup";
import type { ElementRule } from "./rule";
import { mayMeet } from "./when";

/**
 * A link inside a link, a button inside a button, a form inside a form, a label inside a label.
 *
 * None of these survives the parser. Meeting the second, it closes the first — so the markup that
 * reaches the page is not the markup that was written, and the failure is behavioural rather than
 * visual: the inner control ends up a sibling of the outer, a click lands on whichever the browser
 * decided is on top, and a nested form submits fields the outer one thought were its own.
 *
 * Written in JSX it looks perfectly reasonable, because JSX has no content model — it nests
 * whatever you nest. This is the one place a checker can see what the parser will do and the
 * compiler cannot.
 */
export interface InteractiveInsideInteractiveIssue {
  /** The tag, which is the same on both sides — that is what makes it this fault. */
  tag: string;
  /** The component that gives the inner one, when it is not written here. */
  givenBy?: string;
  /** The component that gives the outer one, when it is not written here. */
  outerBy?: string;
  file: string;
  line: number;
  column: number;
}

export const interactiveInsideInteractive = {
  id: "interactive-inside-interactive",

  report: {
    severity: "error",
    reportedWhen:
      "an interactive element is nested inside another of the same kind: a link in a " +
      "link, a button in a button, a form in a form",
    heading: (found) => `${found.length} element(s) nested inside another of the same kind:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.tag}>${issue.givenBy ? `, which <${issue.givenBy}> gives,` : ""} is inside another <${issue.tag}>` +
        `${issue.outerBy ? `, the one <${issue.outerBy}> gives` : ""}. The HTML parser will not keep it there.`,
    ],
    advice:
      "Meeting the second, the parser closes the first. The inner element becomes a SIBLING of the\n" +
      "outer one, so the tree the browser builds is not the tree in your source — and the failure is\n" +
      "behavioural rather than visual: a click lands on whichever ended up on top, and a nested form\n" +
      "submits fields the outer one believed were its own.\n\n" +
      "Put them side by side, or make the inner one something that is not interactive — a `<span>`\n" +
      "styled to look like a button is not a button, and that is the point.\n\n" +
      "A component adds nothing of its own to the page, so `<a>` around a `<Link>` is a link in a link.\n" +
      "One this cannot follow is left alone.\n\n",
  },

  /** The subject is the tag and what it stands in, and no attribute that a spread may carry changes either. */
  evenWhenSpreading: true,

  /**
   * Any element around it, not just the nearest: `<a><span><a/></span></a>` is the same fault with a wrapper in it,
   * and a wrapper is exactly how it gets written.
   */
  read(element, { tag, resolve }) {
    const opening = openingOf(element);
    const givenBy = tag === undefined ? opening.tagName.getText() : undefined;
    const given = tag === undefined ? givenHere(opening, resolve) : [{ tag, when: [] }];
    const nested = given.filter((one) => NOT_INSIDE_ITSELF.has(one.tag));
    if (nested.length === 0) return [];

    const around = surroundingsOf(element, resolve).all;
    return [...new Set(nested.map((one) => one.tag))].flatMap((one) => {
      const ways = nested.filter((way) => way.tag === one);
      const outer = around.find((at) => at.tag === one && ways.some((way) => mayMeet(way.when, at.when)));
      if (outer === undefined) return [];
      return [
        {
          tag: one,
          ...(givenBy === undefined ? {} : { givenBy }),
          ...(outer.by === undefined ? {} : { outerBy: outer.by }),
          ...positionOf(openingOf(element)),
        },
      ];
    });
  },
} as const satisfies ElementRule<InteractiveInsideInteractiveIssue>;
