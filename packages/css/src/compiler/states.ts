/**
 * Two rules under two SELECTORS: whether one element can be under both, and which the sheet lets win.
 *
 * Its own module because two rules ask it — inside a block, and across a spread — and one answer
 * written twice is how they would come to disagree.
 */
import { neverTogether } from "../runtime/conditions";
import { conflict, covers, layerPathFor, withParent } from "./flatten";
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

/** A selector as its compounds, one per element it names. */
function compoundsOf(selector: string): string[] {
  const out: string[] = [];
  let from = 0;
  const upTo = (to: number) => {
    const one = selector.slice(from, to).trim();
    if (one !== "") out.push(one);
  };
  topLevel(selector, (char, index) => {
    if (!/[\s>+~]/.test(char)) return;
    upTo(index);
    from = index + 1;
  });
  upTo(selector.length);
  return out;
}

/** The last compound of a selector — the element it styles. */
export function subjectOf(selector: string): string {
  return compoundsOf(selector).pop() ?? "";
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

/** Whether `one` is a `:not()` that names `other`, alone or in a list. */
function denies(one: string, other: string): boolean {
  return one.startsWith(":not(") && armsOf(one.slice(5, -1)).some(({ text }) => text === other);
}

/** `:nth-child(2n+1)` as the function, its step and its offset — `odd`, `even` and `:first-child` too. */
function placeOf(simple: string): readonly [string, number, number] | undefined {
  if (simple === ":first-child") return [":nth-child", 0, 1];
  if (simple === ":last-child") return [":nth-last-child", 0, 1];
  if (simple === ":first-of-type") return [":nth-of-type", 0, 1];
  if (simple === ":last-of-type") return [":nth-last-of-type", 0, 1];
  const found = /^(:nth-[a-z-]+)\(([^()]*)\)$/i.exec(simple);
  if (found === null) return undefined;
  const written = found[2].replace(/\s/g, "").toLowerCase();
  if (written === "odd") return [found[1], 2, 1];
  if (written === "even") return [found[1], 2, 0];
  const parts = /^(?:([+-]?\d*)n)?([+-]?\d+)?$/.exec(written);
  if (parts === null || written === "") return undefined;
  const step = parts[1] === undefined ? 0 : /\d/.test(parts[1]) ? Number(parts[1]) : Number(`${parts[1]}1`);
  return [found[1], step, Number(parts[2] ?? 0)];
}

/** Whether no child is counted by both, as `odd` and `even` never are. */
function countApart(one: string, other: string): boolean {
  const a = placeOf(one);
  const b = placeOf(other);
  if (a === undefined || b === undefined || a[0] !== b[0]) return false;
  let step = Math.abs(a[1]);
  for (let rest = Math.abs(b[1]); rest !== 0; ) [step, rest] = [rest, step % rest];
  const between = a[2] - b[2];
  return step === 0 ? between !== 0 : between % step !== 0;
}

function excludes(one: string, other: string): boolean {
  if (denies(one, other) || denies(other, one) || countApart(one, other)) return true;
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
  // And the block's own element, wherever it stands: a child of `&:enabled` is not one of `&:disabled`.
  const states = (selector: string) =>
    compoundsOf(selector)
      .map(simplesOf)
      .find((all) => all.includes("&")) ?? [];
  const apart = (of: readonly string[], against: readonly string[]) =>
    of.some((each) => against.some((every) => excludes(each, every)));
  return !apart(a, b) && !apart(states(one), states(other));
}

/** Whether two declarations stand in one place, where the merge lets the later clear the earlier. */
function sameContext(one: UnderSelector, other: UnderSelector): boolean {
  return (
    one.selector === other.selector &&
    (one.important === true) === (other.important === true) &&
    one.conditions.join("|") === other.conditions.join("|")
  );
}

/** Whether `later` takes `earlier` off the element: the same thing set again, or a shorthand of it. */
export function clears(later: UnderSelector, earlier: UnderSelector): boolean {
  return (
    sameContext(earlier, later) && (earlier.property === later.property || covers(later.property, earlier.property))
  );
}

/**
 * Whether what `later` loses to `earlier` is set again below it, by one that does not lose:
 * `&:focus { padding: 9px; padding-left: 9px; }` after a hover's `padding-left`.
 */
export function setAgain(earlier: UnderSelector, later: UnderSelector, below: UnderSelector): boolean {
  return (
    sameContext(later, below) &&
    (below.property === earlier.property || covers(below.property, earlier.property)) &&
    !losesUnderAState(earlier, below)
  );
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
  if (neverTogether(earlier.conditions, later.conditions)) return false;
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
