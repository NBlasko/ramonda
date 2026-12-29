/**
 * Two rules under two SELECTORS: whether one element can be under both, and which the sheet lets win.
 *
 * Its own module because two rules ask it — inside a block, and across a spread — and one answer
 * written twice is how they would come to disagree.
 */
import { neverTogether } from "../runtime/conditions";
import { type BlockItem } from "./ast";
import { SHORTHANDS } from "./keywords.generated";
import { branchOf } from "./read";
import {
  HEAVIEST_CLASSES,
  HEAVIEST_TYPES,
  conflict,
  covers,
  layerPathFor,
  sheetRank,
  standardFormOf,
  withParent,
} from "./flatten";
import { type Weight, armsOf } from "./specificity";

/** The pseudo-classes no element is in at once. */
const EXCLUDE: readonly (readonly [string, string])[] = [
  [":enabled", ":disabled"],
  [":valid", ":invalid"],
  [":in-range", ":out-of-range"],
  [":required", ":optional"],
  [":read-only", ":read-write"],
  [":link", ":visited"],
  [":dir(ltr)", ":dir(rtl)"],
  [":user-valid", ":user-invalid"],
  [":playing", ":paused"],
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

/** `[data-size="s"]` as its name, its value, and whether it asks for one in any case — when it asks for one exactly. */
function exactValue(simple: string): readonly [string, string, boolean] | undefined {
  const found = /^\[\s*([^\s~|^$*=\]]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*([is])?\s*\]$/i.exec(simple);
  if (found === null) return undefined;
  return [found[1], found[2] ?? found[3] ?? found[4], found[5]?.toLowerCase() === "i"];
}

/** Whether denying `denied` denies `simple` too: the same text, the attribute at all, or its value in other quotes. */
function deniesAlso(denied: string, simple: string): boolean {
  if (denied === simple) return true;
  const attribute = /^\[\s*([^\s~|^$*=\]]+)/.exec(simple)?.[1];
  if (attribute !== undefined && denied === `[${attribute}]`) return true;
  const a = exactValue(denied);
  const b = exactValue(simple);
  if (a === undefined || b === undefined || a[0] !== b[0]) return false;
  return a[2] ? a[1].toLowerCase() === b[1].toLowerCase() : a[1] === b[1] && !b[2];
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

/** `:lang(en)` and `:lang(fr)`; `en` and `en-GB` are one language, and a list or a `*` says nothing. */
function languagesApart(one: string, other: string): boolean {
  const of = (simple: string) => /^:lang\(\s*["']?([a-z-]+)["']?\s*\)$/i.exec(simple)?.[1].toLowerCase();
  const a = of(one);
  const b = of(other);
  return a !== undefined && b !== undefined && !`${a}-`.startsWith(`${b}-`) && !`${b}-`.startsWith(`${a}-`);
}

/** Whether a simple selector is an element's name. */
function isName(simple: string): boolean {
  return /^[a-z]/i.test(simple);
}

function excludes(one: string, other: string): boolean {
  if (countApart(one, other) || languagesApart(one, other)) return true;
  // One element has one name.
  if (isName(one) && isName(other)) return one.toLowerCase() !== other.toLowerCase();
  if (EXCLUDE.some(([a, b]) => (one === a && other === b) || (one === b && other === a))) return true;
  const a = exactValue(one);
  const b = exactValue(other);
  // In any case: an `i` flag, and HTML for some attributes, match a value however it is capitalised.
  return a !== undefined && b !== undefined && a[0] === b[0] && a[1].toLowerCase() !== b[1].toLowerCase();
}

/** The argument of `:is(…)`, `:where(…)` or `:not(…)`, one entry per arm: its simple selectors, if it is one compound. */
function armsWithin(simple: string, name: string): (readonly string[] | undefined)[] | undefined {
  if (!simple.startsWith(`${name}(`)) return undefined;
  return armsOf(simple.slice(name.length + 1, -1)).map(({ text }) => {
    const compounds = compoundsOf(text);
    return compounds.length === 1 ? simplesOf(compounds[0].text) : undefined;
  });
}

const eitherOf = (simple: string) => armsWithin(simple, ":is") ?? armsWithin(simple, ":where");

/** Every simple selector a `:not()` denies on its own, `:not(:is(a, b))` read as `:not(a, b)`. */
function deniedBy(arms: readonly (readonly string[] | undefined)[]): string[] {
  return arms.flatMap((arm) => {
    if (arm === undefined || arm.length !== 1) return [];
    const inner = eitherOf(arm[0]);
    return inner === undefined ? [...arm] : deniedBy(inner);
  });
}

/** The most ways to match that are read out of a compound's lists; past it nothing is claimed. */
const WAYS = 64;

/**
 * A compound as every way to match it: `:is(h1, .on):hover` is `h1:hover` or `.on:hover`. An arm of
 * several elements says nothing here, and too many ways are left as they were written.
 */
function waysOf(simples: readonly string[]): (readonly string[])[] {
  let ways: string[][] = [[]];
  for (const one of simples) {
    const arms = eitherOf(one)?.flatMap((arm) => (arm === undefined ? [[]] : waysOf(arm))) ?? [[one]];
    if (ways.length * arms.length > WAYS) return [simples];
    ways = ways.flatMap((way) => arms.map((arm) => [...way, ...arm]));
  }
  return ways;
}

/** What being in one state says about being in another: the first child is the first of its type too. */
const IMPLIES: Readonly<Record<string, readonly string[]>> = {
  ":first-child": [":first-of-type"],
  ":last-child": [":last-of-type"],
  ":only-child": [":first-child", ":last-child", ":only-of-type"],
  ":only-of-type": [":first-of-type", ":last-of-type"],
  ":link": [":any-link"],
  ":visited": [":any-link"],
  ":focus-visible": [":focus"],
  ":focus": [":focus-within"],
  ":user-valid": [":valid"],
  ":user-invalid": [":invalid"],
};

/** Everything a compound says, with what that implies. */
function withImplied(simples: readonly string[]): readonly string[] {
  const all = new Set(simples);
  for (const one of all) for (const implied of IMPLIES[one] ?? []) all.add(implied);
  return [...all];
}

/** Whether no element can match all of these at once. */
function impossible(simples: readonly string[]): boolean {
  const all = withImplied(simples);
  const denied = all.flatMap((one) => deniedBy(armsWithin(one, ":not") ?? []));
  return all.some(
    (one, index) =>
      denied.some((each) => deniesAlso(each, one)) || all.slice(index + 1).some((other) => excludes(one, other)),
  );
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

interface Step {
  readonly simples: readonly string[];
  readonly reached: string;
}

/** A selector as the steps above the block's own element, and those from it to the subject. */
function pathOf(selector: string): { readonly above: readonly Step[]; readonly from: readonly Step[] } | undefined {
  const all = compoundsOf(selector).map(({ text, reached }) => ({ simples: simplesOf(text), reached }));
  const own = all.findIndex(({ simples }) => isOwn(simples));
  return own === -1 ? undefined : { above: all.slice(0, own), from: all.slice(own) };
}

/** Whether two rows of steps name the same elements, and in states that can hold together. */
function sameSteps(a: readonly Step[], b: readonly Step[], own: boolean): boolean {
  if (a.length !== b.length) return false;
  return a.every(({ simples, reached }, index) => {
    const against = b[index];
    const isElement = own && index === 0;
    // The block's own element is one whatever is said of it. Any other is the one its names say.
    const named = (all: readonly string[]) =>
      all
        .filter((each) => PSEUDO_ELEMENT.test(each) || (!isElement && !each.startsWith(":")))
        .sort()
        .join("");
    if (index > 0 && reached !== against.reached) return false;
    return waysOf(simples).some((one) =>
      waysOf(against.simples).some((other) => named(one) === named(other) && !impossible([...one, ...other])),
    );
  });
}

/**
 * Whether two selectors can hold on ONE element at once, as far as they say.
 *
 * They have to name it the same way: the same steps from the block's own element, and at each step the
 * same names, classes and attributes. Only STATES may differ, and then not two that exclude each other.
 * `& .header .title` and `& .footer .title` may be one element and hardly ever are, so nothing is said
 * about them: a report would refuse correct CSS, and silence is what the file's order already gives.
 * So for what stands above: `[data-theme="dark"] &` and `[data-theme="light"] &` are two pages.
 */
function mayMeet(one: string, other: string): boolean {
  const a = pathOf(one);
  const b = pathOf(other);
  if (a === undefined || b === undefined || !sameSteps(a.from, b.from, true)) return false;
  return a.above.length === 0 || b.above.length === 0 || sameSteps(a.above, b.above, false);
}

/** Every longhand a property sets, by its standard form: the tables list no prefixed name. */
export function setsOf(written: string): readonly string[] {
  const property = standardFormOf(written) ?? written;
  return [property, ...(SHORTHANDS[property] ?? [])];
}

/** Whether two properties set anything in common, as `border-color` and `border-top` do. */
export function overlap(one: string, other: string): boolean {
  if (conflict(one, other)) return true;
  if (one.startsWith("--") || other.startsWith("--")) return false;
  const sets = new Set(setsOf(one));
  return setsOf(other).some((each) => sets.has(each));
}

/**
 * Whether two WHOLE shorthands in one place leave the answer to the order the build met them in:
 * `border: var(--x)` then `border-top: var(--y)`, or `border-color: var(--x)` then `border-top: var(--y)`.
 * A wider one written after clears the one before it, and nothing is left to ask.
 */
export function wholesClash(earlier: string, later: string): boolean {
  return earlier !== later && !covers(later, earlier) && overlap(earlier, later);
}

/** What is said of such a pair, in a block and across a spread. */
export function wholesClashBecause(earlier: string, later: string): string {
  return (
    `\`${later}\` comes after \`${earlier}\`, and both reach the stylesheet whole, so no order keeps ` +
    `\`${later}\` winning on every page. Set its longhands instead.`
  );
}

/**
 * Whether what `later` loses to `earlier` is set again below it, by one that is there whenever both are
 * and does not lose: `&:focus { padding: 9px; padding-left: 9px; }` after a hover's `padding-left`, or
 * `&:focus { color: blue; @media print { color: cyan; } }` after a hover's color under `print`.
 */
function setAgain(earlier: UnderSelector, later: UnderSelector, below: UnderSelector): boolean {
  if (below.selector !== later.selector || (below.important === true) !== (later.important === true)) return false;
  if (!below.conditions.every((one) => later.conditions.includes(one) || earlier.conditions.includes(one)))
    return false;
  const sets = (other: UnderSelector) => below.property === other.property || covers(below.property, other.property);
  if (!sets(earlier) && !sets(later)) return false;
  return below.selector === earlier.selector
    ? placeWithin(below) >= placeWithin(earlier)
    : !losesUnderAState(earlier, below);
}

const sameWeight = (a: Weight, b: Weight): boolean => a.ids === b.ids && a.classes === b.classes && a.types === b.types;

/** What a declaration under a selector has to say to be compared with another. */
export interface UnderSelector {
  readonly property: string;
  readonly selector: string;
  readonly conditions: readonly string[];
  readonly important?: boolean;
  readonly from?: string;
  /** The declaration as the sheet has it, when it is known: two that say the same never disagree. */
  readonly canonical?: string;
  readonly holes?: readonly unknown[];
}

/** Whether two declarations set the same property to the same value, so either may win. */
function saysTheSame(one: UnderSelector, other: UnderSelector): boolean {
  if ((one.holes?.length ?? 0) > 0 || (other.holes?.length ?? 0) > 0) return false;
  return one.canonical !== undefined && one.canonical === other.canonical;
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
 * Whether `later` was written to win over `earlier` and the sheet does not say so, the two standing
 * under DIFFERENT selectors of one weight.
 *
 * CSS gives that pair to the one written later. The sheet has one layer for the weight, and inside it
 * the condition and the breadth decide. Where those are the same too, the rules stand in the order the
 * build met them — and it may have met the later one first, in another block: measured, a `:focus` rule
 * another block had used already stood above this block's `:hover` one, and `:hover` won.
 *
 * Of different weights the layer settles it as CSS does.
 */
export function losesUnderAState(earlier: UnderSelector, later: UnderSelector): boolean {
  if (earlier.selector === "" || later.selector === "" || earlier.selector === later.selector) return false;
  if ((earlier.important === true) !== (later.important === true)) return false;
  if (!overlap(earlier.property, later.property) || saysTheSame(earlier, later)) return false;
  if (neverTogether(earlier.conditions, later.conditions)) return false;
  if (placeWithin(later) > placeWithin(earlier)) return false;
  return meetingArms(earlier, later).length > 0;
}

/** The arms of two selectors that weigh the same and can hold on one element. */
function meetingArms(earlier: UnderSelector, later: UnderSelector): (readonly [string, string])[] {
  const a = armsOf(withParent(earlier.selector, "&"));
  const b = armsOf(withParent(later.selector, "&"));
  return a.flatMap((one) =>
    b
      .filter(
        (other) =>
          one.weight.classes + one.weight.types > 0 &&
          sameWeight(one.weight, other.weight) &&
          mayMeet(one.text, other.text),
      )
      .map((other) => [one.text, other.text] as const),
  );
}

/**
 * Whether a third rule says what holds when both do: `&:hover:focus { … }` beside `&:hover` and `&:focus`.
 * It weighs more than either, so it wins wherever it is written.
 */
export function settledTogether<T extends Written>(
  earlier: T,
  later: T,
  all: readonly T[],
  branches: Branches,
): boolean {
  const around = branches.around(later.at);
  const wanted = meetingArms(earlier, later);
  return all.some((one) => {
    if (one.selector === earlier.selector || one.selector === later.selector) return false;
    if ((one.important === true) !== (later.important === true)) return false;
    if (![earlier, later].some((of) => one.property === of.property || covers(one.property, of.property))) return false;
    if (!one.conditions.every((each) => earlier.conditions.includes(each) || later.conditions.includes(each))) {
      return false;
    }
    if (!around.includes(innermost(branches, one.at))) return false;
    const arms = armsOf(withParent(one.selector, "&"));
    return wanted.every(([a, b]) => arms.some(({ text }) => saysBoth(text, a, b)));
  });
}

/** The compounds of a selector, each as its simple selectors. */
const stepsOf = (selector: string) =>
  compoundsOf(selector).map(({ text, reached }) => ({ simples: simplesOf(text), reached }));

/** Whether a selector says, step by step, everything two others say and nothing more. */
function saysBoth(selector: string, one: string, other: string): boolean {
  const [all, a, b] = [selector, one, other].map(stepsOf);
  if (all.length !== a.length || a.length !== b.length) return false;
  return all.every(({ simples, reached }, index) => {
    if (reached !== a[index].reached || reached !== b[index].reached) return false;
    const said = new Set([...a[index].simples, ...b[index].simples]);
    return said.size === new Set(simples).size && simples.every((each) => said.has(each));
  });
}

/** `:not(:focus)` for `:focus`, and `:disabled` for what already is `:not(:disabled)`. */
function denying(simples: readonly string[]): string {
  const [inner, ...others] = simples.length === 1 ? (armsWithin(simples[0], ":not") ?? []) : [];
  if (inner !== undefined && others.length === 0) return inner.join("");
  return `:not(${simples.join("")})`;
}

/** What to write so that two selectors are never both there, or so that their meeting has a rule. */
interface Spelling {
  /** The first one without the moments the second is there: `&:hover:not(:focus)`. */
  readonly without?: string;
  /** Both at once: `&:hover:focus`. */
  readonly together?: string;
}

function spellingFor(earlier: UnderSelector, later: UnderSelector): Spelling {
  if (armsOf(earlier.selector).length !== 1 || armsOf(later.selector).length !== 1) return {};
  const a = stepsOf(earlier.selector);
  const b = stepsOf(later.selector);
  if (a.length !== b.length) return {};
  const more = b.map(({ simples }, index) => simples.filter((one) => !a[index].simples.includes(one)));
  const at = more.findIndex((one) => one.length > 0);
  if (at === -1 || more.some((one, index) => index !== at && one.length > 0)) return {};

  const written = (added: string) =>
    a
      .map(({ simples, reached }, index) => {
        const ends = simples.findIndex((one) => PSEUDO_ELEMENT.test(one));
        const cut = ends === -1 ? simples.length : ends;
        const text =
          index === at ? [...simples.slice(0, cut), added, ...simples.slice(cut)].join("") : simples.join("");
        return index === 0 ? text : `${reached === " " ? " " : ` ${reached} `}${text}`;
      })
      .join("");
  const fits = (selector: string) => {
    const [{ weight }] = armsOf(withParent(selector, "&"));
    return weight.classes <= HEAVIEST_CLASSES && weight.types <= HEAVIEST_TYPES;
  };
  // A name cannot be written after a state, and a second name on one element is not one either.
  const names = more[at].some(isName);
  const without = names ? undefined : written(denying(more[at]));
  const together = names ? undefined : written(more[at].join(""));
  return {
    without: without !== undefined && fits(without) && !mayMeet(without, later.selector) ? without : undefined,
    together: together !== undefined && fits(together) ? together : undefined,
  };
}

/**
 * Why it will not win, and what to do — one sentence each.
 *
 * `:not()` on the first is right only where the second always sets as much: under no condition or branch
 * of its own, and as wide a property. Everywhere else what is missing is the rule for both.
 */
export function losesBecause(earlier: Written, later: Written, branches: Branches, own: boolean): string {
  const why =
    placeWithin(later) === placeWithin(earlier)
      ? "may not: the two selectors weigh the same, so another block can decide which one wins."
      : `will not: the two selectors weigh the same, and the stylesheet then puts ${puts(earlier, later)}.`;

  const [first, second] = [earlier.from ?? earlier.property, later.from ?? later.property];
  const always =
    own &&
    (first === second || covers(second, first)) &&
    later.conditions.every((one) => earlier.conditions.includes(one)) &&
    branches.around(earlier.at).includes(innermost(branches, later.at));
  const { without, together } = spellingFor(earlier, later);
  if (always && without !== undefined) return `${why} Set the first \`${first}\` under \`${without}\` instead.`;
  if (together !== undefined) return `${why} Set \`${second}\` under \`${together}\` too, for when both hold.`;
  return `${why} Use \`:not()\` so that only one of the two holds.`;
}

/** What the stylesheet puts after what. */
function puts(earlier: UnderSelector, later: UnderSelector): string {
  if (earlier.conditions.join(" ") !== later.conditions.join(" ")) return "the stronger condition last";
  if (standardFormOf(later.property) !== undefined) return "a vendor prefix before the standard property";
  return "a wider property before a narrower one";
}

/** What the stylesheet puts after what, and what to do about it where both stand in one place. */
export function sheetPuts(earlier: UnderSelector, later: UnderSelector): string {
  const what = puts(earlier, later);
  if (earlier.conditions.join(" ") !== later.conditions.join(" ")) {
    return `${what}. Put both under one condition, or write it above.`;
  }
  if (standardFormOf(later.property) !== undefined) return `${what}. Write it above.`;
  return `${what}. Write it above, or set the longhands you mean.`;
}

/** The branches a block's declarations are in, asked by where each is written. */
export interface Branches {
  /** Whether only one of the two is ever taken: arms of one `match`, or of one `when … else …`. */
  readonly apart: (one: number | undefined, other: number | undefined) => boolean;
  /** How many answers its value chooses between: `$(t) ? 4px : 8px` is two, and one of them is there. */
  readonly answers: (at: number | undefined) => number;
  /** Every branch it is in, outermost first, beginning with `""` — the block, which is always there. */
  readonly around: (at: number | undefined) => readonly string[];
  /** How many arms a choice has when one of them is always taken, and nothing for a `when` with no `else`. */
  readonly arms: (choice: number) => number | undefined;
}

/**
 * Reads the branches off the block as WRITTEN, since the rules see a `match` as groups. No element
 * carries two arms of one choice, so neither overrides the other.
 */
export function branchesIn(items: readonly BlockItem[]): Branches {
  const taken = new Map<number, ReadonlyMap<number, number>>();
  const answers = new Map<number, number>();
  const arms = new Map<number, number>();
  let choices = 0;
  const read = (inside: readonly BlockItem[], under: ReadonlyMap<number, number>): void => {
    let choice = 0;
    let arm = 0;
    for (const item of inside) {
      if (item.kind === "declaration") {
        if (item.at === undefined) continue;
        if (under.size > 0) taken.set(item.at, under);
        for (const part of item.value) {
          if (part.kind === "match") answers.set(item.at, part.arms.length);
          if (part.kind === "choice") answers.set(item.at, part.branches.length + 1);
        }
      } else if (item.kind === "match") {
        const id = ++choices;
        arms.set(id, item.arms.length);
        item.arms.forEach((one, index) => read(one.items, new Map(under).set(id, index + 1)));
      } else {
        const branch = branchOf(item.prelude);
        if (branch === undefined) read(item.items, under);
        else {
          if (branch.kind === "when") {
            choice = ++choices;
            arm = 0;
          }
          read(item.items, new Map(under).set(choice, ++arm));
          if (branch.kind === "else") arms.set(choice, arm);
        }
      }
    }
  };
  read(items, new Map());

  return branchesOf(
    taken,
    (at) => answers.get(at) ?? 1,
    (choice) => arms.get(choice),
  );
}

/** {@link Branches} from what each declaration is under: the choices around it, outermost first, and its arm of each. */
export function branchesOf(
  taken: ReadonlyMap<number, ReadonlyMap<number, number>>,
  answers: (at: number) => number,
  arms: Branches["arms"],
): Branches {
  const apart: Branches["apart"] = (one, other) => {
    const a = one === undefined ? undefined : taken.get(one);
    const b = other === undefined ? undefined : taken.get(other);
    if (a === undefined || b === undefined) return false;
    for (const [choice, arm] of a) if (b.has(choice) && b.get(choice) !== arm) return true;
    return false;
  };
  const around: Branches["around"] = (at) => {
    const out = [""];
    for (const [choice, arm] of (at === undefined ? undefined : taken.get(at)) ?? []) {
      out.push(`${out[out.length - 1]}${choice},${arm};`);
    }
    return out;
  };
  return { apart, around, arms, answers: (at) => (at === undefined ? 1 : answers(at)) };
}

/** The branch a declaration is written in. */
function innermost(branches: Branches, at: number | undefined): string {
  const around = branches.around(at);
  return around[around.length - 1];
}

/** A declaration with where it is written, which every piece of a split and every answer shares. */
export type Written = UnderSelector & { readonly at?: number };

/** A declaration with what else is written at the same place — the pieces, and the answers. */
function byPlace<T extends Written>(all: readonly T[]): T[][] {
  const out: T[][] = [];
  for (const one of all) {
    const last = out[out.length - 1];
    if (last !== undefined && one.at !== undefined && last[0].at === one.at) last.push(one);
    else out.push([one]);
  }
  return out;
}

/**
 * What the merge leaves of a block: a declaration cleared by a later one in the same place never
 * reaches the element, so it overrides nothing and nothing has to override it. One in a branch clears
 * only what is in that branch too, since it may not be there — and one that chooses between answers
 * clears what every answer sets.
 *
 * Read from the end, each looked up under its own name and its shorthands', so a long block costs
 * what its length costs.
 */
export function standing<T extends Written>(all: readonly T[], branches: Branches): T[] {
  const cleared = new Set<string>();
  const out: T[] = [];
  for (const together of byPlace(all).reverse()) {
    const { at } = together[0];
    const branch = innermost(branches, at);
    const around = branches.around(at);
    const sets = new Map<string, number>();
    const stays = together.filter((one) => {
      const place = `${one.important === true}|${one.selector}|${one.conditions.join("|")}|`;
      for (const name of [one.property, ...(SHORTHANDS[one.property] ?? [])]) {
        sets.set(place + name, (sets.get(place + name) ?? 0) + 1);
      }
      const gone = (name: string) => around.some((each) => cleared.has(`${each}|${place}${name}`));
      return !gone(one.property) && !(covers("all", one.property) && gone("all"));
    });
    out.push(...stays.reverse());
    for (const [name, times] of sets) if (times >= branches.answers(at)) cleared.add(`${branch}|${name}`);
  }
  return out.reverse();
}

/** Whether what `later` loses to `earlier` is set again below, on every element that has `later`. */
export function answeredBelow<T extends Written>(
  earlier: T,
  later: T,
  below: readonly T[],
  branches: Branches,
): boolean {
  const around = branches.around(later.at);
  const answered = new Set<string>();
  /** Notes an answer in a branch. When every arm of its choice has one, so does what the choice is in. */
  const answersAll = (branch: string): boolean => {
    if (around.includes(branch)) return true;
    answered.add(branch);
    const [, outer, choice] = /^(.*;|)(\d+),\d+;$/.exec(branch) ?? [];
    const arms = choice === undefined ? undefined : branches.arms(Number(choice));
    if (arms === undefined) return false;
    for (let arm = 1; arm <= arms; arm++) if (!answered.has(`${outer}${choice},${arm};`)) return false;
    return answersAll(outer);
  };
  const times = new Map<number | undefined, number>();
  for (const one of below) {
    if (!setAgain(earlier, later, one)) continue;
    const now = (times.get(one.at) ?? 0) + 1;
    if (now >= branches.answers(one.at) && answersAll(innermost(branches, one.at))) return true;
    times.set(one.at, now);
  }
  return false;
}
