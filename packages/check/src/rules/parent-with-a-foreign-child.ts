import ts from "typescript";
import { positionOf } from "../syntax";
import { openingOf, tagOf } from "./element";
import { type Around, givenHere, mayStandIn, placesOfChildren } from "./markup";
import type { ElementContext, ElementRule, Resolver } from "./rule";

/**
 * A container whose children have to be one particular tag, holding something else.
 *
 * `<ul><div>…</div></ul>`, `<select><span>…</span></select>`, `<table><div>…</div></table>`. This
 * is the MIRROR of `tag-needs-its-parent`, which asks whether a child is in the right parent; this
 * asks whether a parent is holding the right children. Neither answers the other: a `<div>` is
 * legal almost everywhere, so nothing about it is wrong until you see where it sits.
 *
 * ## What breaks, and it is not only the parser
 *
 * A list is not styling — it is a COUNT. Assistive technology announces "list, 5 items" and offers
 * a way to step through them, and it computes that count from the `<li>` children. A stray element
 * in between breaks the run: some readers announce the wrong number, some end the list early and
 * start a second one, and the reader is told there are three items where there are seven. That is
 * worse than no list at all, because it is confidently wrong.
 *
 * The parser makes it worse again for `<table>` and `<select>`, which have strict content models:
 * a foreign child is MOVED out of the element, so the tree the browser builds is not the tree in the
 * source. Hydration then reports it as `RMD007`, a server/client mismatch, and sends the reader
 * looking for a clock or a random number that is not there — the same trap `tag-needs-its-parent`
 * documents from the other side.
 *
 * ## The wrapper is what makes this common
 *
 * Nobody writes `<ul><div/></ul>` on purpose. They write `<ul>{rows.map(…)}</ul>` and later wrap a
 * row in a `<div>` for layout, or add a `<Tooltip>` around one, and the list quietly stops being a
 * list. Nothing on screen changes, because the CSS was on the row all along.
 *
 * ## What it will not claim
 *
 * **Anything it cannot see.** An expression may render exactly the right tag —
 * `{rows.map(row => <li …/>)}` is how every real list is built — and so may a component it cannot follow.
 * Only a tag written OUT, or one a component surely gives, is reported.
 *
 * **A tag that is allowed to be there beside the main one.** A `<table>` takes `<caption>` and
 * `<colgroup>`; a `<select>` takes `<optgroup>`; a `<dl>` takes both `<dt>` and `<dd>`. Those are in
 * the table below rather than assumed away.
 *
 * **`<template>` and a script**, which are allowed anywhere and are not rendered content.
 *
 * ## Text counts, and whitespace does not
 *
 * `<ul>Items:<li>one</li></ul>` is the same fault with no tag in it — the content model of these
 * containers takes ELEMENTS, and words written straight inside are as foreign as a `<div>`. In a
 * `<table>` the parser moves them out exactly as it moves a foreign element, so the tree the
 * browser builds is not the tree in the source.
 *
 * The whitespace between children is not that. Every one of these containers is written across
 * several lines, so the newline and the indentation are JSX text nodes on every well-formed list in
 * existence — reading those as content would report every correct list this rule was written to
 * protect. Only text with something in it once trimmed is a child.
 */
export interface ParentWithAForeignChildIssue {
  /** The container. */
  parent: string;
  /** The component that puts the container there, when it is not written here. */
  parentBy?: string;
  /** The child that does not belong in it. */
  child: string;
  /** The component that gives the child, when it is not written here. */
  givenBy?: string;
  /** What the container does take, for the sentence the report needs. */
  takes: string;
  file: string;
  line: number;
  column: number;
}

/**
 * Containers whose children are fixed by the content model, and what each one takes.
 *
 * Read from the HTML specification's content models, and deliberately only the containers whose
 * rule is short enough to write down exactly. `<figure>`, `<details>` and `<fieldset>` take flow
 * content beside their one special child and are not here — there is nothing foreign to find.
 */
const TAKES_ONLY: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["ul", new Set(["li", "script", "template"])],
  ["ol", new Set(["li", "script", "template"])],
  ["menu", new Set(["li", "script", "template"])],
  ["dl", new Set(["dt", "dd", "div", "script", "template"])],
  ["select", new Set(["option", "optgroup", "hr", "script", "template"])],
  ["optgroup", new Set(["option", "script", "template"])],
  ["datalist", new Set(["option", "script", "template"])],
  ["table", new Set(["caption", "colgroup", "thead", "tbody", "tfoot", "tr", "script", "template"])],
  ["thead", new Set(["tr", "script", "template"])],
  ["tbody", new Set(["tr", "script", "template"])],
  ["tfoot", new Set(["tr", "script", "template"])],
  ["tr", new Set(["td", "th", "script", "template"])],
  ["picture", new Set(["source", "img", "script", "template"])],
]);

/** What the container takes, said the way a reader would say it. */
function takesWhat(parent: string): string {
  const allowed = [...(TAKES_ONLY.get(parent) ?? [])].filter((tag) => tag !== "script" && tag !== "template");
  if (allowed.length === 1) return `<${allowed[0]}>`;
  const last = allowed.at(-1);
  return `${allowed
    .slice(0, -1)
    .map((tag) => `<${tag}>`)
    .join(", ")} and <${last}>`;
}

export const parentWithAForeignChild = {
  id: "parent-with-a-foreign-child",

  report: {
    severity: "error",
    reportedWhen: "a container whose children are fixed by the content model holds a tag that is not one of them",
    alsoReportedAs: "RMD028",
    heading: (found) => `${found.length} container(s) holding a tag that does not belong in them:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    ${issue.child === "text" ? "text written straight" : `<${issue.child}>`}` +
        `${issue.givenBy ? `, which <${issue.givenBy}> gives,` : ""} inside <${issue.parent}>` +
        `${issue.parentBy ? ` of <${issue.parentBy}>` : ""}, which takes ${issue.takes}.`,
    ],
    advice:
      'A list is not styling, it is a COUNT. Assistive technology announces "list, 5 items" and\n' +
      "offers a way to step through them, and it works that count out from the `<li>` children. A\n" +
      "stray element in between breaks the run — some readers announce the wrong number, some end\n" +
      "the list early and start a second one — and a reader told there are three items where there\n" +
      "are seven is worse off than one told nothing.\n\n" +
      "`<table>` and `<select>` are stricter again: the parser MOVES a foreign child out of the\n" +
      "element, so the tree the browser builds is not the tree in the source. Hydration then reports\n" +
      "that as `RMD007`, a server/client mismatch, and sends you looking for a clock or a random\n" +
      "number that is not there.\n\n" +
      "Put the wrapper INSIDE the item rather than around it:\n\n" +
      "```tsx\n" +
      "<li>\n" +
      '  <div className="row">…</div>\n' +
      "</li>\n" +
      "```\n\n" +
      "Nobody writes this on purpose. It arrives when a row gets wrapped for layout, or a tooltip is\n" +
      "put around one, and nothing on screen changes — the CSS was on the row all along.\n\n",
  },

  /** What is written between the tags replaces the children a spread carries. */
  evenWhenSpreading: true,

  read(element, { tag, children, resolve }: ElementContext) {
    const opening = openingOf(element);
    // What a component puts straight around its children is the container of what is written there. One that puts
    // nothing around them is not one, and they are read with the container it stands in.
    const places = tag === undefined ? placesOfChildren(opening, resolve) : [{ tags: [tag], when: [] }];
    const parentBy = tag === undefined ? { parentBy: opening.tagName.getText() } : {};
    /** Its children may stand in several places, and one that is wrong in two of them is one mistake. */
    const found = new Map<ts.Node, ParentWithAForeignChildIssue>();
    for (const { tags, when } of places) {
      const parent = tags.at(-1);
      const allowed = parent === undefined ? undefined : TAKES_ONLY.get(parent);
      if (parent === undefined || allowed === undefined) continue;
      judge(children, allowed, { when, passed: [] }, resolve, (child, at, givenBy) => {
        if (found.has(at)) return;
        const given = givenBy === undefined ? {} : { givenBy };
        found.set(at, { parent, ...parentBy, child, ...given, takes: takesWhat(parent), ...positionOf(at) });
      });
    }
    return [...found.values()];
  },
} as const satisfies ElementRule<ParentWithAForeignChildIssue>;

/** Hands `report` each child that may not stand in a container that takes only these. */
function judge(
  all: readonly ts.JsxChild[],
  allowed: ReadonlySet<string>,
  around: Pick<Around, "when" | "passed">,
  resolve: Resolver,
  report: (child: string, at: ts.Node, givenBy?: string) => void,
): void {
  for (const child of all) {
    // Words written straight inside. The indentation between elements is a text node too, on
    // every well-formed list there is, so only what survives a trim is content.
    if (ts.isJsxText(child)) {
      if (child.text.trim().length > 0) report("text", child);
      continue;
    }

    // An expression may give exactly the right tag, and `{rows.map(…)}` is how every real list is built.
    if (!ts.isJsxElement(child) && !ts.isJsxSelfClosingElement(child)) continue;
    const written = tagOf(child);
    if (written !== undefined) {
      if (!allowed.has(written)) report(written, openingOf(child));
      continue;
    }

    const inner = openingOf(child);
    for (const one of givenHere(inner, resolve)) {
      const isWrong = !one.inside && !allowed.has(one.tag) && mayStandIn(one.when, around);
      if (isWrong) report(one.tag, inner, inner.tagName.getText());
    }
    if (!ts.isJsxElement(child)) continue;
    const bare = placesOfChildren(inner, resolve).find((one) => one.tags.length === 0 && mayStandIn(one.when, around));
    if (bare === undefined) continue;
    judge(child.children, allowed, { ...around, passed: [...around.passed, ...bare.when] }, resolve, report);
  }
}
