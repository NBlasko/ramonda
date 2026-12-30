/**
 * Two rules under two SELECTORS: whether one element can be under both, and which the sheet lets win.
 *
 * Its own module because two rules ask it — inside a block, and across a spread — and one answer
 * written twice is how they would come to disagree.
 */
import { neverTogether } from "../runtime/conditions";
import { type BlockItem } from "./ast";
import { collapse, sameSpelling } from "./normalise";
import { remember } from "./remember";
import { MAY_CLEAR, SHORTHANDS } from "./keywords.generated";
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
  // The attribute that takes a control out of the state. A `fieldset` does too, so `:disabled` says nothing of it.
  [":enabled", "[disabled]"],
  [":read-write", "[readonly]"],
  [":valid", ":invalid"],
  [":in-range", ":out-of-range"],
  [":required", ":optional"],
  [":read-only", ":read-write"],
  [":link", ":visited"],
  [":dir(ltr)", ":dir(rtl)"],
  [":user-valid", ":user-invalid"],
  [":playing", ":paused"],
  [":current", ":past"],
  [":current", ":future"],
  [":past", ":future"],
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

/** A compound as its simple selectors: `b.on:hover` is `b`, `.on`, `:hover`. Each spelt one way — see {@link plain}. */
const simplesOf = remember(5_000, (compound): readonly string[] => {
  const cuts = [0];
  topLevel(compound, (char, index) => {
    if (index > 0 && /[.#:[&]/.test(char) && !(char === ":" && compound[index - 1] === ":")) cuts.push(index);
  });
  return cuts
    .map((from, at) => compound.slice(from, cuts[at + 1]))
    .filter((one) => one !== "")
    .map(plain);
});

/** One spelling of a simple selector: `:HOVER` is `:hover`, and `:has(>img)` is `:has(> img)`. An attribute stays, `viewBox` being one in SVG. */
function plain(simple: string): string {
  if (!simple.startsWith(":")) return simple;
  const opens = simple.indexOf("(");
  if (opens === -1) return simple.toLowerCase();
  const name = simple.slice(0, opens).toLowerCase();
  if (!simple.endsWith(")") || !/^:(?:has|is|where|not)$/.test(name)) return name + simple.slice(opens);
  return `${name}(${armsOf(simple.slice(opens + 1, -1))
    .map(({ text }) =>
      compoundsOf(text)
        .map((one) => (one.reached.trim() === "" ? one.reached : ` ${one.reached} `) + simplesOf(one.text).join(""))
        .join("")
        .trim(),
    )
    .join(", ")})`;
}

/** An attribute selector: its name, how it compares, the value, and whether it takes one in any case. */
interface AttributeTest {
  readonly name: string;
  readonly how: string;
  readonly value: string;
  readonly any: boolean;
}

function attributeOf(simple: string): AttributeTest | undefined {
  const found = /^\[\s*([^\s~|^$*=\]]+)\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*([is])?\s*\]$/i.exec(
    simple,
  );
  if (found === null) return undefined;
  return {
    name: found[1].toLowerCase(),
    how: found[2],
    value: found[3] ?? found[4] ?? found[5],
    any: found[6]?.toLowerCase() === "i",
  };
}

/** Whether a whole value is one that a test accepts: `/a` by `^="/"`. An empty part is in nothing, as in CSS. */
function accepts(how: string, part: string, whole: string): boolean {
  if (how === "=") return whole === part;
  if (how === "|=") return whole === part || whole.startsWith(`${part}-`);
  if (part === "") return false;
  if (how === "^=") return whole.startsWith(part);
  if (how === "$=") return whole.endsWith(part);
  return how === "~=" ? whole.split(/\s+/).includes(part) : whole.includes(part);
}

/**
 * Whether no value of one attribute satisfies both: two different values, `^="http"` and `^="/"`, two
 * languages, or a value and a part it does not have. In any case: an `i` flag, and HTML for some
 * attributes, match a value however it is capitalised.
 */
function valuesApart(one: string, other: string): boolean {
  const lower = (simple: string) => {
    const read = attributeOf(simple);
    return read && { ...read, value: read.value.toLowerCase() };
  };
  const a = lower(one);
  const b = lower(other);
  if (a === undefined || b === undefined || a.name !== b.name) return false;
  if (a.how === "=") return !accepts(b.how, b.value, a.value);
  if (b.how === "=") return !accepts(a.how, a.value, b.value);
  if ([a, b].some(({ how, value }) => value === "" && how !== "|=")) return true;
  if (a.how === "$=" && b.how === "$=") return !a.value.endsWith(b.value) && !b.value.endsWith(a.value);
  const start = (how: string) => how === "^=" || how === "|=";
  if (!start(a.how) || !start(b.how)) return false;
  // Each is a beginning, and `|=` ends its own with a `-` where the value goes on.
  return !accepts(b.how, b.value, a.value) && !accepts(a.how, a.value, b.value) && !dashed(a, b) && !dashed(b, a);
}

/** Whether `|="en"` accepts a value that begins as the other asks: `^="en-g"`, and `^="en-"`. */
function dashed(one: { how: string; value: string }, other: { how: string; value: string }): boolean {
  return one.how === "|=" && other.how === "^=" && `${one.value}-`.startsWith(other.value);
}

/**
 * Whether denying `denied` denies `simple` too, everything the second accepts being accepted by the first:
 * the same text, the attribute at all, `^="http"` for `^="https"`, every third child for the sixth.
 */
function deniesAlso(denied: string, simple: string): boolean {
  if (denied === simple) return true;
  const attribute = /^\[\s*([^\s~|^$*=\]]+)/.exec(simple)?.[1].toLowerCase();
  if (attribute !== undefined && denied.replace(/\s/g, "").toLowerCase() === `[${attribute}]`) return true;
  if (hasWithin(simple, denied)) return true;
  if (countWithin(simple, denied)) return true;
  const [language, of] = [languageOf(simple), languageOf(denied)];
  if (language !== undefined && of !== undefined) return `${language}-`.startsWith(`${of}-`);
  const a = attributeOf(denied);
  const b = attributeOf(simple);
  if (a === undefined || b === undefined || a.name !== b.name || (b.any && !a.any)) return false;
  const [wide, narrow] = a.any ? [a.value.toLowerCase(), b.value.toLowerCase()] : [a.value, b.value];
  if (b.how === "=") return accepts(a.how, wide, narrow);
  if (a.how === b.how && wide === narrow) return true;
  if (wide === "") return false;
  // A value that begins, ends or goes on as asked has all of that part in it.
  if (a.how === "*=") return narrow.includes(wide);
  if (a.how === "^=") return (b.how === "^=" || b.how === "|=") && narrow.startsWith(wide);
  return a.how === "$=" && b.how === "$=" && narrow.endsWith(wide);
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

/** Two counts of one kind, asked child by child until both have repeated: nothing new comes after. */
function counting(one: string, other: string, ask: (one: boolean, other: boolean) => boolean): boolean {
  const a = placeOf(one);
  const b = placeOf(other);
  if (a === undefined || b === undefined || a[0] !== b[0]) return false;
  // Both repeat after one shared step, so what has not met by then never does.
  const until = Math.abs(a[2]) + Math.abs(b[2]) + Math.abs((a[1] || 1) * (b[1] || 1));
  if (until > FURTHEST) return false;
  const counts = ([, step, offset]: readonly [string, number, number], child: number) =>
    step === 0 ? child === offset : (child - offset) % step === 0 && (child - offset) / step >= 0;
  for (let child = 1; child <= until; child++) if (!ask(counts(a, child), counts(b, child))) return false;
  return true;
}

/** Whether no child is counted by both, as `odd` and `even` never are, nor `:first-child` and `n+2`. */
const countApart = (one: string, other: string): boolean => counting(one, other, (a, b) => !(a && b));

/** Whether every child the first counts is counted by the second: `:first-child` is one of `-n+3`. */
const countWithin = (one: string, other: string): boolean => counting(one, other, (a, b) => !a || b);

/** The language of a `:lang()` that names one. */
const languageOf = (simple: string): string | undefined =>
  /^:lang\(\s*["']?([a-z-]+)["']?\s*\)$/i.exec(simple)?.[1].toLowerCase();

/** `:lang(en)` and `:lang(fr)`; `en` and `en-GB` are one language, and a list or a `*` says nothing. */
function languagesApart(one: string, other: string): boolean {
  const a = languageOf(one);
  const b = languageOf(other);
  return a !== undefined && b !== undefined && !`${a}-`.startsWith(`${b}-`) && !`${b}-`.startsWith(`${a}-`);
}

/** `:empty` and a `:has()` about something inside: one with a child is not empty. `:has(+ b)` looks beside it. */
function emptyApart(one: string, other: string): boolean {
  if (one !== ":empty" || !other.startsWith(":has(")) return false;
  return armsOf(other.slice(5, -1)).every(({ text }) => !/^[+~]/.test(text.trim()));
}

/** Whether whatever has the first has the second: `:has(> img)` is a `:has(img)`, and so is `:has(img, b)` denied. */
function hasWithin(one: string, other: string): boolean {
  if (!one.startsWith(":has(") || !other.startsWith(":has(")) return false;
  const wide = armsOf(other.slice(5, -1)).map(({ text }) => text);
  return armsOf(one.slice(5, -1)).every(({ text }) =>
    wide.some(
      (each) => text === each || text === `> ${each}` || (each.startsWith("~ ") && text === `+ ${each.slice(2)}`),
    ),
  );
}

/** Whether a simple selector is an element's name. */
function isName(simple: string): boolean {
  return /^[a-z]/i.test(simple);
}

function excludes(one: string, other: string): boolean {
  if (countApart(one, other) || languagesApart(one, other)) return true;
  if (emptyApart(one, other) || emptyApart(other, one)) return true;
  // One element has one name.
  if (isName(one) && isName(other)) return one.toLowerCase() !== other.toLowerCase();
  // `[disabled=""]` is a `[disabled]`.
  const is = (said: string, each: string) => said === each || (each.startsWith("[") && deniesAlso(each, said));
  if (EXCLUDE.some(([a, b]) => (one === a && is(other, b)) || (other === a && is(one, b)))) return true;
  return valuesApart(one, other);
}

/** An arm of several elements, `.dark *`, kept as one thing an element is or is not. Never written out. */
const AS_ONE = ":within(";

/**
 * The argument of `:is(…)`, `:where(…)` or `:not(…)`, one entry per arm: its simple
 * selectors, or the whole arm as one of them when it names several elements — see {@link AS_ONE}.
 */
function armsWithin(simple: string, name: string): (readonly string[])[] | undefined {
  if (!simple.startsWith(`${name}(`)) return undefined;
  return armsOf(simple.slice(name.length + 1, -1)).map(({ text }) => {
    const compounds = compoundsOf(text);
    return compounds.length === 1 ? simplesOf(compounds[0].text) : [`${AS_ONE}${collapse(text)})`];
  });
}

const eitherOf = (simple: string) => armsWithin(simple, ":is") ?? armsWithin(simple, ":where");

/** Everything a `:not()` denies, each as the simple selectors it takes: `:not(:is(a, b))` is `:not(a, b)`. */
function deniedBy(arms: readonly (readonly string[])[]): (readonly string[])[] {
  return arms.flatMap((arm) => {
    if (arm.length === 0) return [];
    const inner = arm.length === 1 ? eitherOf(arm[0]) : undefined;
    return inner === undefined ? [arm] : deniedBy(inner);
  });
}

/** The most ways to match that are read out of a compound's lists; past it nothing is claimed. */
const WAYS = 64;

/**
 * A compound as every way to match it: `:is(h1, .on):hover` is `h1:hover` or `.on:hover`. Too many ways are left as they were written.
 */
function waysOf(simples: readonly string[]): (readonly string[])[] {
  let ways: string[][] = [[]];
  for (const one of simples) {
    const arms = eitherOf(one)?.flatMap(waysOf) ?? [[one]];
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
  ":required": ["[required]"],
  ":placeholder-shown": ["[placeholder]"],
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
      // What is denied is there once the last of its simple selectors is: `:not(:hover:focus)` and both.
      denied.some((each) => each.every((part) => all.some((other) => deniesAlso(part, other)))) ||
      all.slice(index + 1).some((other) => excludes(one, other)),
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

/**
 * The compounds of a selector as steps, a pseudo-element being a step of its own: `&:hover::before` is
 * `&:hover` and then `::before`, so a state before it is the element's and one after it is its own.
 */
function stepsOf(selector: string): Step[] {
  return compoundsOf(selector).flatMap(({ text, reached }) => {
    const out: { simples: string[]; reached: string }[] = [{ simples: [], reached }];
    for (const one of simplesOf(text)) {
      if (PSEUDO_ELEMENT.test(one)) out.push({ simples: [], reached: "" });
      out[out.length - 1].simples.push(one);
    }
    // `& ::marker` is a marker of something INSIDE: the step to it is there though nothing names it.
    return out.filter((step) => step.simples.length > 0 || step.reached !== "");
  });
}

interface Path {
  readonly above: readonly Step[];
  readonly from: readonly Step[];
}

/** A selector as the steps above the block's own element, and those from it to the subject. */
function pathOf(selector: string): Path | undefined {
  const all = stepsOf(selector);
  const own = all.findIndex(({ simples }) => isOwn(simples));
  return own === -1 ? undefined : { above: all.slice(0, own), from: all.slice(own) };
}

/** Steps written back as a selector. */
function written(steps: readonly Step[]): string {
  return steps
    .map(({ simples, reached }, index) => {
      const between = index === 0 || reached === "" ? "" : reached === " " ? " " : ` ${reached} `;
      return between + simples.join("");
    })
    .join("");
}

/** The way to reach an element reached both ways: a child is a descendant too, and the next one a later one. */
function stricter(one: string, other: string): string | undefined {
  if (one === other) return one;
  const both = [one, other];
  if (both.includes(">") && both.includes(" ")) return ">";
  return both.includes("+") && both.includes("~") ? "+" : undefined;
}

/** Whether what is reached one way is reached the other way too: every child is a descendant. */
const reaches = (one: string, other: string): boolean => stricter(one, other) === one;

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
  if (a === undefined || b === undefined || !sameSteps(standingIn(a), standingIn(b), true)) return false;
  return a.above.length === 0 || b.above.length === 0 || sameSteps(a.above, b.above, false);
}

/**
 * The steps from the block's own element, which also says what it stands in: `.dark &` is a `.dark *`, so
 * `&:not(.dark *)` is never that one. A step reached by a `+` or a `~` further down holds nothing.
 */
function standingIn({ above, from }: Path): readonly Step[] {
  const said: string[] = [];
  for (let index = above.length - 1; index >= 0; index--) {
    const reached = index === above.length - 1 ? from[0].reached : above[index + 1].reached;
    if (reached !== " " && reached !== ">") break;
    for (const each of [...above[index].simples, above[index].simples.join(""), written(above.slice(index))]) {
      said.push(`${each} *`, `${each} &`);
      if (index === above.length - 1 && reached === ">") said.push(`${each} > *`, `${each} > &`);
    }
  }
  if (said.length === 0) return from;
  const own = { ...from[0], simples: [...from[0].simples, ...new Set(said.map((each) => `${AS_ONE}${each})`))] };
  return [own, ...from.slice(1)];
}

/** Every longhand a property sets, by its standard form: the tables list no prefixed name. */
export function setsOf(written: string): readonly string[] {
  const property = standardFormOf(written) ?? written;
  return [property, ...(SHORTHANDS[property] ?? [])];
}

/** The logical longhands that may be a physical one: `padding-top` is one of the four logical sides. */
function logicalOf(physical: string): readonly string[] {
  let found = LOGICAL.get(physical);
  if (found === undefined) {
    found = Object.keys(MAY_CLEAR).filter(
      (name) => !name.startsWith("-") && SHORTHANDS[name] === undefined && MAY_CLEAR[name].includes(physical),
    );
    LOGICAL.set(physical, found);
  }
  return found;
}

const LOGICAL = new Map<string, readonly string[]>();

/**
 * Whether everything two properties both set is set, by `isSet` of one longhand. A logical side is one of
 * the physical ones, which one being the writing mode's to say, so it is set where they all are: the four
 * sides are a whole `padding`. And the four logical ones are too. Nothing shared, as with a prefixed name on its own, is no.
 */
function allShared(one: string, other: string, isSet: (name: string) => boolean): boolean {
  const first = new Set(setsOf(one));
  const leaves = setsOf(other).filter((name) => first.has(name) && SHORTHANDS[name] === undefined);
  // `-webkit-border-before-color` is `border-block-start-color` by another name, and nobody writes it.
  const standard = leaves.filter((name) => !name.startsWith("-"));
  // A physical one and a logical one share no name: what the physical one sets answers for both.
  const sides = [...sidesOf(one, other), ...sidesOf(other, one)];
  const shared = standard.length > 0 ? standard : leaves.length > 0 ? leaves : sides;
  const byOthers = (name: string) => {
    const others = MAY_CLEAR[name] ?? logicalOf(name);
    return others.length > 0 && others.every(isSet);
  };
  return shared.length > 0 && shared.every((name) => isSet(name) || byOthers(name));
}

/** The longhands of a physical property that a logical one may set: `border-top-color`, of `border-block`. */
function sidesOf(physical: string, logical: string): string[] {
  const may = MAY_CLEAR[standardFormOf(logical) ?? logical];
  return may === undefined
    ? []
    : setsOf(physical).filter((each) => SHORTHANDS[each] === undefined && may.includes(each));
}

/** Whether two properties set anything in common, as `border-color` and `border-top` do. */
export function overlap(one: string, other: string): boolean {
  if (conflict(one, other)) return true;
  if (one.startsWith("--") || other.startsWith("--")) return false;
  const sets = new Set(setsOf(one));
  if (setsOf(other).some((each) => sets.has(each))) return true;
  // `border-block` is the top and the bottom in one writing mode, and `border-top` is one of the two.
  return sidesOf(one, other).length > 0 || sidesOf(other, one).length > 0;
}

/** Whether a declaration reaches the sheet as a shorthand, in the layer they all share. */
export function isWhole(one: UnderSelector): boolean {
  return SHORTHANDS[one.property] !== undefined && layerPathFor(one).at(-1) === "v";
}

/** Whether two declarations stand in one place: one selector, one set of conditions, one importance. */
export function inOnePlace(one: UnderSelector, other: UnderSelector): boolean {
  return (
    one.selector === other.selector &&
    (one.important === true) === (other.important === true) &&
    one.conditions.join("|") === other.conditions.join("|")
  );
}

/**
 * Every two WHOLE shorthands in one place that leave the answer to the order the build met them in:
 * `border: var(--x)` then `border-top: var(--y)`, or `border-color: var(--x)` then `border-top: var(--y)`.
 *
 * Asked of what is STANDING, since a wider one written after clears what is before it. A prefixed name
 * and its standard one are ordered by the sheet. And where every longhand the two share is set again
 * below, that longhand is in a stronger layer and answers for them.
 */
export function* wholeClashes<T extends Written>(standing: readonly T[], branches: Branches): Generator<[T, T]> {
  const wholes = [...standing.entries()].filter(([, one]) => isWhole(one));
  for (const [at, [index, later]] of wholes.entries()) {
    for (const [, earlier] of wholes.slice(0, at)) {
      if (earlier.property === later.property || !inOnePlace(earlier, later)) continue;
      if (covers(later.property, earlier.property) || !overlap(earlier.property, later.property)) continue;
      if (
        (standardFormOf(earlier.property) ?? earlier.property) === (standardFormOf(later.property) ?? later.property)
      ) {
        continue;
      }
      if (branches.apart(earlier.at, later.at) || clearedBeside(earlier, later, standing, branches)) continue;
      const below = standing.filter(
        (one, at) =>
          (at > index && inOnePlace(one, later)) ||
          // An important one decides from anywhere, over two that are not.
          (one.important === true && later.important !== true && inOnePlace({ ...one, important: false }, later)),
      );
      const isSet = (name: string) =>
        answered(
          below.filter((one) => one.property === name),
          later,
          branches,
        );
      if (allShared(earlier.property, later.property, isSet)) continue;
      yield [earlier, later];
    }
  }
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
    ? inOnePlace(below, earlier)
      ? placeInOne(below) >= placeInOne(earlier)
      : placeWithin(below) >= placeWithin(earlier)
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

/**
 * One word per declaration and rival PLACE: `padding` and `padding-left` in one state need one change. Two
 * that set nothing in common are two faults, and so are two in two branches or under two conditions, or an
 * ignore on the first would hide the second.
 */
export class Told {
  private readonly under = new Map<string, string[]>();
  constructor(private readonly branches: Branches) {}
  private readonly list = (earlier: Written, later: Written) =>
    [earlier.at, innermost(this.branches, later.at), ...later.conditions, later.selector].join("|");

  has(earlier: Written, later: Written): boolean {
    const names = this.under.get(this.list(earlier, later));
    return names !== undefined && names.some((one) => overlap(one, later.from ?? later.property));
  }

  add(earlier: Written, later: Written): void {
    const names = this.under.get(this.list(earlier, later)) ?? [];
    this.under.set(this.list(earlier, later), [...names, later.from ?? later.property]);
  }
}

/** Whether two declarations set the same property to the same value, so either may win. */
export function saysTheSame(one: Written, other: Written): boolean {
  if ((one.holes?.length ?? 0) > 0 || (other.holes?.length ?? 0) > 0) return false;
  if (one.canonical === undefined || other.canonical === undefined) return false;
  const name = ({ property }: UnderSelector) => standardFormOf(property) ?? property;
  // `$(on) ? red : blue` in both is one value whichever it is, though `red` is not `blue`. As ONE property:
  // `flex: 2` says a `flex-shrink` of 1, and not of 2.
  const by = (each: Written) => standardFormOf(each.from ?? each.property) ?? each.from ?? each.property;
  if (one.chooses !== undefined && one.chooses === other.chooses && by(one) === by(other))
    return name(one) === name(other);
  // `-webkit-user-select: none` and `user-select: none` are one value too.
  const said = (each: Written) => `${name(each)}${(each.canonical ?? "").slice(each.property.length)}`;
  return one.canonical === other.canonical || sameSpelling(said(one)) === sameSpelling(said(other));
}

/**
 * Where a declaration stands inside its weight: its condition and its breadth, which are its LAYER. A string
 * that sorts as the layers do. Two in one layer are a tie: another file that has the first one alone puts
 * it after the second.
 */
export function placeWithin(one: UnderSelector): string {
  const path = layerPathFor({ property: one.property, conditions: one.conditions, from: one.from });
  const step = "avpu".indexOf(path[path.length - 1]);
  const digits = path[0] === "c" ? path.slice(1, -1).join("") : "d0d0d0d0d0";
  return `${digits}${step}`;
}

/**
 * The same for two in ONE place, where the sheet's own sorting inside the layer counts as well: the prefixed
 * name before its standard one, and a logical side before a physical one — see `sheetRank`.
 */
export function placeInOne(one: UnderSelector): string {
  return `${placeWithin(one)}${String(sheetRank({ property: one.property })).padStart(4, "0")}`;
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
  if (!couldFight(earlier, later) || placeWithin(later) > placeWithin(earlier)) return false;
  return meetingArms(earlier, later).length > 0;
}

const heavier = (a: Weight, b: Weight): boolean =>
  a.classes === b.classes ? a.types > b.types : a.classes > b.classes;

/**
 * Whether a change the message would tell loses nothing: `moved`, written under `selector` instead, wins
 * over more than it did. Anything that wins over it in CSS today, can meet the new selector and is no
 * heavier than it would be turned round without a word.
 */
function losesNothing<T extends Written>(
  moved: T,
  selector: string,
  all: readonly T[],
  branches: Branches,
  leave: (one: T) => boolean,
): boolean {
  const property = moved.from ?? moved.property;
  const [to] = armsOf(withParent(selector, "&"));
  const now = armsOf(withParent(moved.selector, "&"));
  const at = all.indexOf(moved);
  return !all.some((one, index) => {
    if (one.at === moved.at || leave(one) || branches.apart(one.at, moved.at)) return false;
    if ((one.important === true) !== (moved.important === true) || !overlap(property, one.property)) return false;
    if (neverTogether(one.conditions, moved.conditions)) return false;
    return armsOf(withParent(one.selector, "&")).some(({ text, weight }) => {
      const winsToday = now.some(
        (each) => heavier(weight, each.weight) || (index > at && sameWeight(weight, each.weight)),
      );
      return winsToday && !heavier(weight, to.weight) && mayMeet(text, to.text);
    });
  });
}

/** Everything two declarations have to be to fight, but for what their selectors say. */
function couldFight(earlier: UnderSelector, later: UnderSelector): boolean {
  if (earlier.selector === "" || later.selector === "" || earlier.selector === later.selector) return false;
  if ((earlier.important === true) !== (later.important === true)) return false;
  if (!overlap(earlier.property, later.property) || saysTheSame(earlier, later)) return false;
  return !neverTogether(earlier.conditions, later.conditions);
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
  const settling = all.filter(
    (one) =>
      (one.important === true || later.important !== true) &&
      one.conditions.every((each) => earlier.conditions.includes(each) || later.conditions.includes(each)),
  );
  // One rule for both, or several that set everything the two disagree about: four sides are a `padding`.
  const settles = (answers: readonly T[], by: T) => {
    // Of two prefixed names only another prefixed one decides: a browser may read no other.
    const setting = isPrefixed(earlier) && isPrefixed(later) ? answers.filter(isPrefixed) : answers;
    const isSet = (name: string) =>
      answered(
        setting.filter(
          (one) => setNames(one).has(name) || (setting !== answers && setsOf(one.property).includes(name)),
        ),
        by,
        branches,
      );
    // Everything the two share, or all that ONE of them sets: what they fight over is part of either.
    return (
      [earlier.property, later.property].some((name) => isSet(name) || allShared(name, name, isSet)) ||
      allShared(earlier.property, later.property, isSet)
    );
  };
  const pairs = meetingArms(earlier, later);
  // Each two arms by themselves, and each way to match them: `&:hover:focus` and `&.on:focus` may be two
  // rules, or one in each branch. A rule that is there whenever ONE of the two is, is there whenever both are.
  return (
    pairs.length > 0 &&
    pairs.every(([a, b]) => {
      const both = together(a, b);
      if (both === undefined) return false;
      const [{ weight: least }] = armsOf(a);
      return waysOfPath(both).every((way) => {
        const answers = settling.filter((one) =>
          armsOf(withParent(one.selector, "&")).some(
            // Heavier than the two, or it settles nothing: `&:hover` says all that two `&:hover` say.
            // Or it is the only important one, which wins whatever it weighs.
            ({ text, weight }) =>
              (heavier(weight, least) || (one.important === true && later.important !== true)) && holdsIn(text, way),
          ),
        );
        return settles(answers, later) || settles(answers, earlier);
      });
    })
  );
}

/** Every way to match a path, its lists opened, but for those no element can be in. */
function waysOfPath({ above, from }: Path): Path[] {
  const open = (steps: readonly Step[]): Step[][] =>
    steps.reduce<Step[][]>(
      (all, { simples, reached }) => {
        const ways = waysOf(simples).filter((way) => !impossible(way));
        return all.length * ways.length > WAYS
          ? all.map((way) => [...way, { simples, reached }])
          : all.flatMap((way) => ways.map((one) => [...way, { simples: one, reached }]));
      },
      [[]],
    );
  return open(above).flatMap((one) => open(from).map((other) => ({ above: one, from: other })));
}

/** Whether a selector holds wherever a path does: it asks for nothing the path does not say, or imply. */
function holdsIn(selector: string, path: Path): boolean {
  const asked = pathOf(selector);
  if (asked === undefined) return false;
  const within = (steps: readonly Step[], said: readonly Step[], first: boolean) =>
    steps.length === said.length &&
    steps.every(({ simples, reached }, index) => {
      // Asked for a descendant, a child will do.
      if ((index > 0 || !first) && stricter(reached, said[index].reached) !== said[index].reached) return false;
      const all = withImplied(said[index].simples);
      return waysOf(simples).some((way) => way.every((one) => all.some((said) => deniesAlso(one, said))));
    });
  // `.dark > &` asks more than `.dark &`, so how the element is reached counts where something above is named.
  if (asked.above.length === 0) return within(asked.from, path.from, true);
  return within(asked.from, path.from, false) && within(asked.above, path.above, true);
}

/** Two selectors as one that says both, or nothing where they are not about one element the same way. */
function together(one: string, other: string): Path | undefined {
  const a = pathOf(one);
  const b = pathOf(other);
  if (a === undefined || b === undefined || a.from.length !== b.from.length) return undefined;
  // Only one of them may name what stands above it: `.dark &` and `&:hover` are `.dark &:hover`.
  if (a.above.length > 0 && b.above.length > 0 && a.above.length !== b.above.length) return undefined;
  const union = (x: readonly Step[], y: readonly Step[]) =>
    x.map(({ simples, reached }, index) => ({
      reached,
      simples: [...simples, ...y[index].simples.filter((each) => !simples.includes(each))],
    }));
  const above = a.above.length === 0 ? b.above : b.above.length === 0 ? a.above : union(a.above, b.above);
  // How the element is reached from what stands above it, by the one that names something there, or by both.
  const [x, y] = [a.from[0].reached, b.from[0].reached];
  const reached = a.above.length === 0 ? y : b.above.length === 0 ? x : stricter(x, y);
  if (reached === undefined) return undefined;
  const from = union(a.from, b.from).map((step, index) => (index === 0 ? { ...step, reached } : step));
  return { above, from };
}

/** `:not(:focus)` for `:focus`, and `:disabled` for what already is `:not(:disabled)`. */
function denying(simples: readonly string[]): string {
  const [inner, ...others] = simples.length === 1 ? (armsWithin(simples[0], ":not") ?? []) : [];
  const text = inner?.join("") ?? "";
  if (text !== "" && others.length === 0 && !text.includes(AS_ONE)) return text;
  // What is not outside the theme is in it.
  if (inner?.length === 1 && others.length === 0 && text.startsWith(AS_ONE))
    return `:is(${text.slice(AS_ONE.length, -1)})`;
  return `:not(${simples.join("")})`;
}

/** Whether a selector is one the sheet has a layer for, with every name where CSS reads one: first. */
function canBeWritten(steps: readonly Step[]): boolean {
  if (steps.some(({ simples }) => simples.slice(1).some((one) => one === "&" || (isName(one) && simples[0] !== "&")))) {
    return false;
  }
  if (steps.some(({ simples }) => simples.filter(isName).length > (simples[0] === "&" ? 0 : 1))) return false;
  const [{ weight }] = armsOf(withParent(written(steps), "&"));
  return weight.classes <= HEAVIEST_CLASSES && weight.types <= HEAVIEST_TYPES;
}

/** The first selector without the moments any of the others is there: `&:hover:not(:focus):not(:active)`. */
function without(selector: string, others: readonly string[]): string | undefined {
  const path = pathOf(selector);
  if (path === undefined || armsOf(selector).length !== 1) return undefined;
  // Each one denied weighs something, so past what the sheet has a layer for there is nothing to write.
  if (others.length > HEAVIEST_CLASSES + HEAVIEST_TYPES) return undefined;
  const steps = [...path.above, ...path.from].map(({ simples, reached }) => ({ reached, simples: [...simples] }));
  for (const other of others) {
    const against = pathOf(other);
    if (against === undefined || armsOf(other).length !== 1 || against.from.length !== path.from.length)
      return undefined;
    // What only the other one names above the element cannot be denied from here.
    if (against.above.length > 0 && against.above.length !== path.above.length) return undefined;
    const offset = path.above.length - against.above.length;
    const theirs = [...against.above, ...against.from];
    // `.dark > &:active` is not there under every `.dark &:active`, so denying that one denies too much.
    if (theirs.some(({ reached }, index) => index > 0 && !reaches(steps[index + offset].reached, reached)))
      return undefined;
    const more = theirs.map(({ simples }, index) =>
      simples.filter((one) => !steps[index + offset].simples.includes(one)),
    );
    const at = more.findIndex((one) => one.length > 0);
    if (at === -1 || more.some((one, index) => index !== at && one.length > 0)) return undefined;
    // A card in a card: `.card:not(:focus) &` asks for SOME card without it, and the other may have it.
    if (steps.slice(at + offset + 1).some(({ reached }) => reached === " " || reached === "~")) return undefined;
    // One engine's own name: the others drop the whole rule that has it, and with it the first state.
    if (more[at].some((one) => /(?<!:):-[a-z]/i.test(one))) return undefined;
    const denied = denying(more[at]);
    if (!steps[at + offset].simples.includes(denied)) steps[at + offset].simples.push(denied);
  }
  // `:focus-visible` is a `:focus`: denying what the first state implies leaves a rule that never applies.
  if (steps.some(({ simples }) => waysOf(simples).every(impossible))) return undefined;
  const text = written(steps);
  return canBeWritten(steps) && others.every((other) => !mayMeet(text, other)) ? text : undefined;
}

/** Where a rule for both goes, when the second one is not always there: at the top it would say more. */
function beside(later: Written, branches: Branches): string {
  const places = [
    ...(innermost(branches, later.at) === "" ? [] : ["in the same branch"]),
    ...(later.conditions.length === 0
      ? []
      : [`under the same ${later.conditions.map((one) => `\`${one}\``).join(" and ")}`]),
  ];
  return places.length === 0 ? "" : `${places.join(" and ")}, `;
}

/**
 * Why it will not win, and what to do — one sentence each.
 *
 * `:not()` on the first is right only where the second always sets as much: under no condition or branch
 * of its own, and as wide a property. It makes the first one heavier, so it denies EVERY later state the
 * first one fights, those that win today by a stronger condition too: with `:focus` alone denied, `&:hover:not(:focus)` would win over a later `&:active`
 * and nothing would be reported. Everywhere else what is missing is the rule for both. Either is told
 * only where it {@link losesNothing}.
 */
export function losesBecause<T extends Written>(
  earlier: T,
  later: T,
  all: readonly T[],
  branches: Branches,
  own: boolean,
): string {
  const why =
    placeWithin(later) === placeWithin(earlier)
      ? "may not: the two selectors weigh the same, so another block can decide which one wins."
      : `will not: the two selectors weigh the same, and the stylesheet then puts ${puts(earlier, later)}.`;

  const first = earlier.from ?? earlier.property;
  const second = later.from ?? later.property;
  const shared = sharedArms(earlier.selector, later.selector);
  if (shared !== undefined) return `${why} ${shared}`;
  const generic = `${why} Use \`:not()\` so that only one of the two holds.`;
  // A spelling of a long list is nothing to write, and costs every arm of one against every arm of the other.
  if (manyWays(earlier.selector) || manyWays(later.selector)) return generic;
  const rivals = all
    .slice(all.indexOf(earlier) + 1)
    .filter((one) => couldFight(earlier, one) && !branches.apart(earlier.at, one.at))
    .filter((one) => meetingArms(earlier, one).length > 0);
  const always = (one: T) =>
    (first === (one.from ?? one.property) || covers(one.from ?? one.property, first)) &&
    one.conditions.every((each) => earlier.conditions.includes(each)) &&
    branches.around(earlier.at).includes(innermost(branches, one.at));
  const alone =
    own && rivals.every((one) => always(one) && !manyWays(one.selector))
      ? without(earlier.selector, [...new Set(rivals.map((one) => one.selector))])
      : undefined;
  if (alone !== undefined && losesNothing(earlier, alone, all, branches, () => false))
    return `${why} Set the first \`${first}\` under \`${alone}\` instead.`;

  const one = armsOf(earlier.selector).length === 1 && armsOf(later.selector).length === 1;
  const both = one ? together(earlier.selector, later.selector) : undefined;
  const steps = both === undefined ? [] : [...both.above, ...both.from];
  if (steps.length > 0 && canBeWritten(steps)) {
    const selector = written(steps);
    // `.dark > &` says all that `.dark &` does, and is no rule for both: it is the second one again.
    const weighs = (text: string) => armsOf(withParent(text, "&"))[0].weight;
    const settles = heavier(weighs(selector), weighs(later.selector));
    if (settles && losesNothing(later, selector, all, branches, (one) => one.at === earlier.at)) {
      return `${why} Set \`${second}\` under \`${selector}\` too, ${beside(later, branches)}for when both hold.`;
    }
  }
  return generic;
}

/** Whether a selector matches in more ways than a message can spell out. */
function manyWays(selector: string): boolean {
  const path = pathOf(selector);
  return path !== undefined && [...path.above, ...path.from].some(({ simples }) => waysOf(simples).length > 8);
}

/**
 * What to do where the two name the SAME thing, one of them in a list: `&:hover, &:focus` and then `&:focus`.
 * No `:not()` parts a selector from itself. As a rule of its own, the merge has the later one replace it.
 */
function sharedArms(earlier: string, later: string): string | undefined {
  const [a, b] = [armsOf(earlier), armsOf(later)].map((arms) => arms.map((one) => one.text));
  const shared = a.filter((one) => b.includes(one));
  if (shared.length === 0) return undefined;
  const quoted = (all: readonly string[]) => all.map((one) => `\`${one}\``).join(" and ");
  const lists = [a.length > 1 ? earlier : [], b.length > 1 ? later : []].flat();
  const own = shared.length === 1 ? "a rule of its own" : "rules of their own";
  return `Write ${quoted(shared)} as ${own}, out of ${quoted(lists)}.`;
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
export type Written = UnderSelector & {
  readonly at?: number;
  /** Which answer it is, or a piece of, where the value chooses: four sides of one `4px` are one answer. */
  readonly answer?: number;
  /** What that answer is one of, as the author wrote it. */
  readonly chooses?: string;
};

/** `-webkit-user-select`, and not a custom property. */
const isPrefixed = ({ property }: UnderSelector): boolean => /^-[a-z]/i.test(property);

/** Every name a declaration sets: its own, the shorthand it is a piece of, and what those cover. */
const setNames = ({ property, from = property }: UnderSelector): ReadonlySet<string> => namesSetBy(property, from);

const namesSetBy = remember(
  2_000,
  (property, from): ReadonlySet<string> =>
    new Set([property, from, ...(SHORTHANDS[property] ?? []), ...(SHORTHANDS[from] ?? [])]),
);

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
    const sets = new Map<string, Set<number | undefined>>();
    const stays = together.filter((one) => {
      const place = `${one.important === true}|${one.selector}|${one.conditions.join("|")}|`;
      // A split says the shorthand it was too: `border: 1px solid red` clears a whole `border` before it.
      for (const name of setNames(one)) {
        const said = sets.get(place + name);
        if (said === undefined) sets.set(place + name, new Set([one.answer]));
        else said.add(one.answer);
      }
      const gone = (name: string) => around.some((each) => cleared.has(`${each}|${place}${name}`));
      return !gone(one.property) && !(covers("all", one.property) && gone("all"));
    });
    out.push(...stays.reverse());
    for (const [name, said] of sets) if (said.size >= branches.answers(at)) cleared.add(`${branch}|${name}`);
  }
  return out.reverse();
}

/** Whether these are there on every element that has `later`: in a branch around it, or in every arm of a choice. */
function answered<T extends Written>(answers: readonly T[], later: T, branches: Branches): boolean {
  const around = branches.around(later.at);
  const seen = new Set<string>();
  /** Notes an answer in a branch. When every arm of its choice has one, so does what the choice is in. */
  const answersAll = (branch: string): boolean => {
    if (around.includes(branch)) return true;
    seen.add(branch);
    const [, outer, choice] = /^(.*;|)(\d+),\d+;$/.exec(branch) ?? [];
    const arms = choice === undefined ? undefined : branches.arms(Number(choice));
    if (arms === undefined) return false;
    for (let arm = 1; arm <= arms; arm++) if (!seen.has(`${outer}${choice},${arm};`)) return false;
    return answersAll(outer);
  };
  const given = new Map<number | undefined, Set<number | undefined>>();
  for (const one of answers) {
    const said = given.get(one.at) ?? new Set();
    given.set(one.at, said.add(one.answer));
    if (said.size >= branches.answers(one.at) && answersAll(innermost(branches, one.at))) return true;
  }
  return false;
}

/**
 * Whether the merge takes `earlier` away wherever `later` is: `when $(off) { &:hover { … } &:focus { … } }`
 * under a `&:hover` clears that one in the branch the focus is in, though it stands outside it.
 */
export function clearedBeside<T extends Written>(earlier: T, later: T, all: readonly T[], branches: Branches): boolean {
  const clearing = all
    .slice(all.indexOf(earlier) + 1)
    .filter((one) => one.at !== earlier.at && inOnePlace(one, earlier))
    .filter(
      (one) => setNames(one).has(earlier.property) || (one.property === "all" && covers("all", earlier.property)),
    );
  return answered(clearing, later, branches);
}

/** Whether what `later` loses to `earlier` is set again below, on every element that has `later`. */
export function answeredBelow<T extends Written>(
  earlier: T,
  later: T,
  below: readonly T[],
  branches: Branches,
): boolean {
  return answered(
    below.filter((one) => setAgain(earlier, later, one)),
    later,
    branches,
  );
}
