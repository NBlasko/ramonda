/**
 * Two rules under two SELECTORS: whether one element can be under both, and which the sheet lets win.
 *
 * Its own module because two rules ask it — inside a block, and across a spread — and one answer
 * written twice is how they would come to disagree.
 */
import { neverTogether } from "../runtime/conditions";
import { conflict, covers, layerPathFor, sheetRank, standardFormOf, withParent } from "./flatten";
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

/** One element a selector names, and how it is reached from the one before: a space, `>`, `+` or `~`. */
interface Compound {
  readonly text: string;
  readonly reached: string;
}

function compoundsOf(selector: string): Compound[] {
  const out: Compound[] = [];
  let from = 0;
  let reached = "";
  const upTo = (to: number) => {
    const text = selector.slice(from, to).trim();
    if (text === "") return;
    out.push({ text, reached });
    reached = " ";
  };
  topLevel(selector, (char, index) => {
    if (!/[\s>+~]/.test(char)) return;
    upTo(index);
    from = index + 1;
    if (!/\s/.test(char)) reached = char;
  });
  upTo(selector.length);
  return out;
}

/** The last compound of a selector — the element it styles. */
export function subjectOf(selector: string): string {
  return compoundsOf(selector).pop()?.text ?? "";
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

/** Whether `one` is a `:not()` that names `other`, alone or in a list — or the attribute `other` asks a value of. */
function denies(one: string, other: string): boolean {
  if (!one.startsWith(":not(")) return false;
  const attribute = /^\[\s*([^\s~|^$*=\]]+)/.exec(other)?.[1];
  return armsOf(one.slice(5, -1)).some(({ text }) => text === other || text === `[${attribute}]`);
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

/** The furthest child two counts are compared up to; past it nothing is claimed. */
const FURTHEST = 10_000;

/** Whether no child is counted by both, as `odd` and `even` never are, nor `:first-child` and `n+2`. */
function countApart(one: string, other: string): boolean {
  const a = placeOf(one);
  const b = placeOf(other);
  if (a === undefined || b === undefined || a[0] !== b[0]) return false;
  // Both repeat after one shared step, so what has not met by then never does.
  const until = Math.abs(a[2]) + Math.abs(b[2]) + Math.abs((a[1] || 1) * (b[1] || 1));
  if (until > FURTHEST) return false;
  const counts = ([, step, offset]: readonly [string, number, number], child: number) =>
    step === 0 ? child === offset : (child - offset) % step === 0 && (child - offset) / step >= 0;
  for (let child = 1; child <= until; child++) if (counts(a, child) && counts(b, child)) return false;
  return true;
}

function excludes(one: string, other: string): boolean {
  if (denies(one, other) || denies(other, one) || countApart(one, other)) return true;
  if (EXCLUDE.some(([a, b]) => (one === a && other === b) || (one === b && other === a))) return true;
  const a = exactValue(one);
  const b = exactValue(other);
  return a !== undefined && b !== undefined && a[0] === b[0] && a[1] !== b[1];
}

/** The four pseudo-elements CSS still reads with one colon, and every one with two. */
const PSEUDO_ELEMENT = /^(?:::|:(?:before|after|first-line|first-letter)$)/i;

/** Whether a selector styles a pseudo-element rather than an element. */
export function onAPseudoElement(selector: string): boolean {
  return simplesOf(subjectOf(selector)).some((one) => PSEUDO_ELEMENT.test(one));
}

/** Whether a compound is the block's own element: `&:hover`, or `:is(&:hover, &.on)` around a nested rule. */
function isOwn(simples: readonly string[]): boolean {
  return simples.some(
    (one) =>
      one === "&" ||
      (one.startsWith(":is(") && armsOf(one.slice(4, -1)).every(({ text }) => isOwn(simplesOf(subjectOf(text))))),
  );
}

/** A selector from the block's own element on: its simple selectors, and those of each step to the subject. */
function pathFromOwn(selector: string): { readonly simples: readonly string[]; readonly reached: string }[] {
  const all = compoundsOf(selector).map(({ text, reached }) => ({ simples: simplesOf(text), reached }));
  const own = all.findIndex(({ simples }) => isOwn(simples));
  return own === -1 ? [] : all.slice(own);
}

/**
 * Whether two selectors can hold on ONE element at once, as far as they say.
 *
 * They have to name it the same way: the same steps from the block's own element, and at each step the
 * same names, classes and attributes. Only STATES may differ, and then not two that exclude each other.
 * `& .header .title` and `& .footer .title` may be one element and hardly ever are, so nothing is said
 * about them: a report would refuse correct CSS, and silence is what the file's order already gives.
 */
function mayMeet(one: string, other: string): boolean {
  const a = pathFromOwn(one);
  const b = pathFromOwn(other);
  if (a.length === 0 || a.length !== b.length) return false;
  return a.every(({ simples, reached }, step) => {
    const against = b[step];
    const named = (all: readonly string[]) =>
      all
        .filter((each) => PSEUDO_ELEMENT.test(each) || (step > 0 && !each.startsWith(":")))
        .sort()
        .join("");
    if (step > 0 && reached !== against.reached) return false;
    if (named(simples) !== named(against.simples)) return false;
    return !simples.some((each) => against.simples.some((every) => excludes(each, every)));
  });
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

/**
 * Where a declaration stands inside its weight: its condition, its breadth, and then what the sheet
 * sorts by inside one layer — see `sheetRank`. A string that sorts as the sheet does.
 */
export function placeWithin(one: UnderSelector): string {
  const path = layerPathFor({ property: one.property, conditions: one.conditions, from: one.from });
  const step = "avpu".indexOf(path[path.length - 1]);
  const digits = path[0] === "c" ? path.slice(1, -1).join("") : "d0d0d0d0d0";
  return `${digits}${step}${String(sheetRank({ property: one.property })).padStart(4, "0")}`;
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
  return `the two selectors weigh the same, and the stylesheet then puts ${sheetPuts(earlier, later)}`;
}

/** What the stylesheet puts after what, and what to do about it. */
export function sheetPuts(earlier: UnderSelector, later: UnderSelector): string {
  if (earlier.conditions.join(" ") !== later.conditions.join(" ")) {
    return "the stronger condition last. Put both under one condition, or write it above.";
  }
  if (standardFormOf(later.property) !== undefined) {
    return "a vendor prefix before the standard property. Write it above.";
  }
  return "a wider property before a narrower one. Write it above, or set the longhands you mean.";
}
