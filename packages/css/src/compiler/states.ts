/**
 * Two rules under two SELECTORS: whether one element can be under both, and which the sheet lets win.
 *
 * Its own module because two rules ask it — inside a block, and across a spread — and one answer
 * written twice is how they would come to disagree.
 */
import { conflict, exclusive, layerPathFor, withParent } from "./flatten";
import { type Weight, armsOf } from "./specificity";

/** The pseudo-classes no element is in at once. */
const EXCLUDE: readonly (readonly [string, string])[] = [
  [":enabled", ":disabled"],
  [":valid", ":invalid"],
  [":in-range", ":out-of-range"],
  [":required", ":optional"],
  [":read-only", ":read-write"],
  [":link", ":visited"],
];

/** Walks a selector at its top level: outside brackets, arguments and quotes. */
function topLevel(selector: string, each: (char: string, index: number) => void): void {
  let depth = 0;
  let quote = "";
  for (let index = 0; index < selector.length; index++) {
    const char = selector[index];
    if (char === "\\") index++;
    else if (quote !== "") {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") {
      if (depth++ === 0) each(char, index);
    } else if (char === ")" || char === "]") depth--;
    else if (depth === 0) each(char, index);
  }
}

/** The last compound of a selector — the element it styles. */
export function subjectOf(selector: string): string {
  let last = 0;
  topLevel(selector, (char, index) => {
    if (/[\s>+~]/.test(char)) last = index + 1;
  });
  return selector.slice(last).trim();
}

/** A compound as its simple selectors: `b.on:hover` is `b`, `.on`, `:hover`. */
function simplesOf(compound: string): string[] {
  const cuts = [0];
  topLevel(compound, (char, index) => {
    if (index > 0 && /[.#:[&]/.test(char) && !(char === ":" && compound[index - 1] === ":")) cuts.push(index);
  });
  return cuts.map((from, at) => compound.slice(from, cuts[at + 1])).filter((one) => one !== "");
}

/** `[data-size="s"]` as its name and value, when it asks for one value exactly. */
function exactValue(simple: string): readonly [string, string] | undefined {
  const equals = simple.indexOf("=");
  if (!simple.startsWith("[") || equals === -1 || /[~|^$*]/.test(simple[equals - 1])) return undefined;
  return [
    simple.slice(1, equals).trim(),
    simple
      .slice(equals + 1, -1)
      .trim()
      .replace(/["']/g, ""),
  ];
}

function excludes(one: string, other: string): boolean {
  if (one === `:not(${other})` || other === `:not(${one})`) return true;
  if (EXCLUDE.some(([a, b]) => (one === a && other === b) || (one === b && other === a))) return true;
  const a = exactValue(one);
  const b = exactValue(other);
  return a !== undefined && b !== undefined && a[0] === b[0] && a[1] !== b[1];
}

/**
 * Whether two selectors can hold on ONE element at once, as far as they say.
 *
 * About the element itself, yes unless they name states that exclude each other. About another
 * element, only when both name it the same way: `& .title` and `& .body` are two elements to
 * everybody who writes them, and a report about them would be a report about correct CSS.
 */
function mayMeet(one: string, other: string): boolean {
  const a = simplesOf(subjectOf(one));
  const b = simplesOf(subjectOf(other));
  const own = a.includes("&");
  if (own !== b.includes("&")) return false;
  const pseudoElement = (simples: readonly string[]) => simples.filter((each) => each.startsWith("::")).join("");
  if (pseudoElement(a) !== pseudoElement(b)) return false;
  if (!own) {
    const named = (simples: readonly string[]) =>
      simples
        .filter((each) => !/^[:[]/.test(each))
        .sort()
        .join("");
    if (named(a) !== named(b)) return false;
  }
  return !a.some((each) => b.some((against) => excludes(each, against)));
}

const sameWeight = (a: Weight, b: Weight): boolean => a.ids === b.ids && a.classes === b.classes && a.types === b.types;

/** What a declaration under a selector has to say to be compared with another. */
export interface UnderSelector {
  readonly property: string;
  readonly selector: string;
  readonly conditions: readonly string[];
  readonly important?: boolean;
  readonly from?: string;
}

/** Where a declaration stands inside its weight: its condition first, then its breadth. */
function placeWithin(one: UnderSelector): string {
  const path = layerPathFor({ property: one.property, conditions: one.conditions, from: one.from });
  const step = "avpu".indexOf(path[path.length - 1]);
  return `${path[0] === "c" ? path.slice(1, -1).join("") : "d0d0d0d0d0"}${step}`;
}

/**
 * Whether `later` was written to win over `earlier` and the sheet will not let it, the two standing
 * under DIFFERENT selectors of one weight.
 *
 * CSS gives that pair to the one written later. The sheet has one layer for the weight, and inside it
 * the condition and the breadth decide. Of different weights the layer settles it as CSS does, and at
 * the same place inside the weight the file's own order stands.
 */
export function losesUnderAState(earlier: UnderSelector, later: UnderSelector): boolean {
  if (earlier.selector === "" || later.selector === "" || earlier.selector === later.selector) return false;
  if ((earlier.important === true) !== (later.important === true)) return false;
  // By the names the author wrote: a piece of `transition` and a whole `-webkit-transition` meet there.
  if (!conflict(earlier.from ?? earlier.property, later.from ?? later.property)) return false;
  if (exclusive(earlier.conditions, later.conditions)) return false;
  if (placeWithin(later) >= placeWithin(earlier)) return false;

  const a = armsOf(withParent(earlier.selector, "&"));
  const b = armsOf(withParent(later.selector, "&"));
  return a.some((one) =>
    b.some(
      (other) =>
        one.weight.classes + one.weight.types > 0 &&
        sameWeight(one.weight, other.weight) &&
        mayMeet(one.text, other.text),
    ),
  );
}

/** Why it will not win, and what to do — one sentence each. */
export function losesBecause(earlier: UnderSelector, later: UnderSelector): string {
  const wider = earlier.conditions.join(" ") !== later.conditions.join(" ");
  return (
    "the two selectors weigh the same, and the stylesheet then puts " +
    (wider
      ? "the stronger condition last. Put both under one condition, or write it above."
      : "a longhand after a shorthand. Write it above, or set the longhands you mean.")
  );
}
