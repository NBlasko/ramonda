import type { Block, BlockItem, ValuePart } from "./ast";
import { nameFor } from "./dollar";
import { AT_RULE_LINKS, KEYWORDS, MEDIA_FEATURES, PROPERTIES, SELECTORS, SPELLED } from "./keywords.generated";
import { remember } from "./remember";
import { wordSet } from "./wordSet";

/**
 * The canonical text of a block, which is the definition of its identity.
 *
 * Two blocks that normalise to the same string get the same class and therefore ONE rule, wherever
 * and by whomever they were written. That makes this the most dangerous function in the package, and
 * it is written around one asymmetry:
 *
 * - **a missed merge** costs one duplicate rule in a stylesheet — a few dozen bytes;
 * - **a wrong merge** changes a page nobody edited, in a way no test of either block alone can find.
 *
 * So it throws away only what provably cannot change meaning, and where there is any doubt it keeps
 * the difference. Number forms (`.5px` and `0.5px`), colour forms (`#FFF` and `#ffffff`) and keyword
 * case are all safe to fold in principle and are deliberately NOT folded: each needs a value parser
 * to do safely, and each buys a rule that was going to be duplicated anyway.
 *
 * It must also produce the same bytes in the server build and the client build, which is why it is
 * one exported function rather than a rule written down twice.
 */

/**
 * The delimiter around a hole's index in the canonical text.
 *
 * U+0000 has no meaning in CSS, and `readBlock` REFUSES a block that holds one — so a placeholder
 * made of it cannot be forged by the source it is protecting. The refusal is what guarantees that:
 * a block is read out of a TypeScript file and nothing preprocesses it as CSS, so without it a
 * block carrying two NULs would share an identity, and a class, with a block carrying a real hole.
 *
 * A placeholder is needed at all because the names are circular: the variable name is derived from
 * the class, the class from the hash, and the hash from this text. Something has to stand in for
 * the name while the name is being decided, and `substitute` puts the real one back afterwards.
 */
export const HOLE = "\u0000";

export function normalise(block: Block): string {
  return items(block.items);
}

function items(list: readonly BlockItem[]): string {
  let out = "";
  for (const item of list) {
    out +=
      item.kind === "declaration"
        ? `${propertyName(item.property)}:${value(item.value)};`
        : item.kind === "match"
          ? // The subject is a hole, so it is the placeholder; each arm is its key and its group.
            `match${HOLE}${item.hole}${HOLE}{${item.arms.map((arm) => `${JSON.stringify(arm.key)}=>(${items(arm.items)});`).join("")}}`
          : rule(item);
  }
  return out;
}

function rule(item: Extract<BlockItem, { kind: "rule" }>): string {
  return `${collapse(item.prelude)}{${items(item.items)}}`;
}

/**
 * `COLOR` and `color` are the same property; `--Accent` and `--accent` are two.
 *
 * Only A–Z is folded, so the result never depends on the machine's locale — `toLowerCase` maps `I`
 * differently under a Turkish locale, and a class name that differs by locale would break the one
 * thing the name has to do.
 *
 * **Exported because three keys must be the same string:** the key a block is looked up by, the key
 * the virtual file writes, and the key the merge composes on. A custom property keeps its case,
 * because CSS keeps it: without that, valid CSS would be reported as a property that does not
 * exist, a *did you mean* about the author's own capitals.
 */
export function propertyName(property: string): string {
  return property.startsWith("--") ? property : property.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * The value, with its holes standing in as placeholders.
 *
 * The parts are joined BEFORE the whitespace is collapsed, and that ordering is the whole
 * correctness of it: collapsing each part on its own would trim the space in `4px solid $(colour)`
 * off the end of the text part, and merge it with `4px solid{{colour}}` — two different values, one
 * class, and the second one broken.
 */
function value(parts: readonly ValuePart[]): string {
  let raw = "";
  for (const part of parts) {
    if (part.kind === "text") raw += part.text;
    // A variable is identity by its PATH. Resolving it first would be the same answer — one path is
    // one custom property — and would make this need the project's declarations, which it must not.
    else if (part.kind === "variable") raw += nameFor(part.path);
    /**
     * A match is its SUBJECT and its arms, written out so two blocks that choose the same way from
     * the same expression hash the same — and two that write the arms in a different order do not.
     *
     * The order is kept rather than sorted, because it is the order the arms are tried in and a
     * `_` written above a key answers for it. Two spellings that behave differently must not share
     * a class.
     */ else if (part.kind === "match") {
      raw += `${HOLE}${part.hole}${HOLE}?{`;
      for (const arm of part.arms) raw += `${arm.key}=>${value(arm.value)};`;
      raw += "}";
    } else if (part.kind === "choice") {
      // The same, for a choice: each condition and its value in order, then the last value.
      for (const branch of part.branches) raw += `${HOLE}${branch.hole}${HOLE}?${value(branch.value)}:`;
      raw += value(part.otherwise);
    } else raw += `${HOLE}${part.index}${HOLE}`;
  }
  return collapse(raw);
}

/**
 * Runs of whitespace to one space, and none at the ends — except inside a string, where every
 * character an author wrote is what they meant (`content: "a  b"`).
 *
 * Exported for the virtual file, which writes one declaration's value into a string literal and has
 * to fold it the same way — not re-implement it. It is deliberately not on the package's surface.
 */
export function collapse(text: string): string {
  let out = "";
  let pending = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];

    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f") {
      pending = true;
      continue;
    }

    if (pending) {
      // Never a leading space: a run before anything has been written is trimmed rather than kept.
      if (out.length > 0) out += " ";
      pending = false;
    }

    if (c === '"' || c === "'") {
      i = string(text, i, (chunk) => {
        out += chunk;
      });
      continue;
    }

    out += c;
  }

  // A run at the end is simply never flushed, which is the trim.
  return out;
}

/**
 * Copies one string literal out verbatim and returns the index of its closing quote.
 *
 * An unterminated string runs to the end of the text rather than throwing. This is a normaliser, not
 * a validator: the parser has already refused a block it could not read, and a second opinion here
 * would only be a second place for the two to disagree.
 */
function string(text: string, start: number, write: (chunk: string) => void): number {
  const quote = text[start];
  let i = start + 1;

  while (i < text.length) {
    const c = text[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === quote) break;
    i++;
  }

  const end = Math.min(i, text.length - 1);
  write(text.slice(start, end + 1));
  return end;
}

/**
 * ONE SPELLING for a condition, and one for a selector.
 *
 * ## The fault these exist for
 *
 * A declaration's `key` — what decides whether one declaration OVERRIDES another — is derived from
 * its own text. A base written `@media (min-width:40rem)` and a modifier written `@media
 * (min-width: 40rem)` are the same CSS and would be two keys, so the merge would keep BOTH classes
 * and which one won would be decided by whichever file the bundler transformed first.
 *
 * ## Why the source is canonicalised rather than the key
 *
 * CSS is case-insensitive about the words of the LANGUAGE — an at-rule's name, a media feature's
 * name, a pseudo-class's name — and case-sensitive about an author's own identifiers. Measured with
 * lightningcss: `:hover` and `:HOVER` are one rule, `.a` and `.A` are two. So a key cannot simply
 * be lower-cased; folding a class name would introduce exactly the collision this prevents.
 *
 * Making the SOURCE canonical moves the invariant from "the compiler normalises every spelling" to
 * "there is only one spelling", which is far cheaper to be right about and leaves an author's own
 * identifiers alone. The checker reports a text these would change and the formatter writes what
 * they return, so **the rule reports exactly what the canonicaliser can fix** — an error with no
 * fix is worse than a spelling, and one function asked two ways cannot drift from itself.
 *
 * ## What they deliberately leave alone
 *
 * `:nth-child(2n + 1)` and `@supports ((display: grid))` are each the same CSS as their tighter
 * spelling and each needs real parsing to rewrite: `:nth-child(2n of .a)` has whitespace that
 * matters, and telling a redundant paren from a grouping one is the `@supports` grammar. Left as
 * written, which costs a second class and reports nothing.
 */
export function canonicalSelector(selector: string): string {
  return overCode(selector, (code) => spacedCombinators(tightenedCounts(lowered(code))));
}

/**
 * `>`, `+` and `~` with one space either side — `& > span` — as Prettier's CSS formatter writes
 * them, so a file does not hold both `&>span` and `& > span`.
 *
 * Only at the top level: inside parentheses and brackets the same characters are not combinators —
 * `:nth-child(2n+1)`, `[class~="x"]`.
 */
function spacedCombinators(code: string): string {
  let out = "";
  let depth = 0;
  for (let at = 0; at < code.length; at++) {
    const ch = code[at];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    // A sign before a number is not a combinator — `+50%` is a keyframe selector.
    const number = /^(\d|\.\d)/.test(code.slice(at + 1, at + 3));
    if (depth === 0 && (ch === ">" || ch === "+" || ch === "~") && !number) {
      out = out.trimEnd();
      out += out === "" ? `${ch} ` : ` ${ch} `;
      while (code[at + 1] === " " || code[at + 1] === "\t") at++;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Applies `write` to the CODE of a prelude and leaves the author's own bytes alone.
 *
 * A string's contents and a comment's contents are the author's. Folded, `&[title="A:Hover"]` comes
 * back `&[title="A:hover"]`, and attribute matching is case-SENSITIVE — so the selector stops
 * matching what it matched, and `non-canonical-spelling` would refuse the correct spelling and name
 * the broken one as the fix.
 *
 * The comment case only reaches here through the FORMATTER: the parser collapses a comment to one
 * space before a rule ever sees a prelude, and the formatter hands over the line as written.
 *
 * An unterminated string or comment takes the rest of the prelude with it, which is what a parser
 * would do with it too.
 */
function overCode(prelude: string, write: (code: string) => string): string {
  let out = "";
  let from = 0;
  let index = 0;

  const flush = (to: number) => {
    if (to > from) out += write(prelude.slice(from, to));
  };

  while (index < prelude.length) {
    const code = prelude.charCodeAt(index);

    if (code === 34 || code === 39) {
      flush(index);
      const closed = endOfPreludeString(prelude, index);
      out += prelude.slice(index, closed + 1);
      index = closed + 1;
      from = index;
      continue;
    }
    if (code === 47 /* / */ && prelude.charCodeAt(index + 1) === 42 /* * */) {
      flush(index);
      const closed = prelude.indexOf("*/", index + 2);
      const end = closed === -1 ? prelude.length : closed + 2;
      out += prelude.slice(index, end);
      index = end;
      from = index;
      continue;
    }
    index++;
  }

  flush(prelude.length);
  return out;
}

/** Past the closing quote, or the last character when a prelude's string is never closed. */
function endOfPreludeString(prelude: string, start: number): number {
  const quote = prelude.charCodeAt(start);
  for (let index = start + 1; index < prelude.length; index++) {
    const code = prelude.charCodeAt(index);
    if (code === 92 /* backslash */) {
      index++;
      continue;
    }
    if (code === quote) return index;
  }
  return prelude.length - 1;
}

/**
 * `An+B` written the one way — `2n+1`, not `2n + 1`.
 *
 * A small closed syntax: an optional sign, an optional integer, an optional `n`, an optional sign
 * and an optional integer, or one of the keywords. So the spaces around the sign carry nothing and
 * come out, and `N` and `ODD` are the language's words and come down.
 *
 * **Everything from ` of ` onward is a SELECTOR and is left exactly as written.** Its whitespace is
 * a combinator and its capitals are the author's classes. That boundary is why this looked like it
 * needed a parser: the argument is two languages, and only the first one is closed.
 */
function tightenedCounts(selector: string): string {
  return selector.replace(A_COUNT, (whole, name: string, argument: string) => {
    const at = argument.search(/\sof\s/i);
    const counted = at === -1 ? argument : argument.slice(0, at);
    const rest = at === -1 ? "" : argument.slice(at);
    if (!AN_B.test(counted.trim())) return whole;
    return `:${name}(${counted
      .trim()
      .replace(/\s*([+-])\s*/g, "$1")
      .toLowerCase()}${rest})`;
  });
}

/** Every pseudo-class whose argument is an `An+B`. */
const A_COUNT = /:(nth-(?:last-)?(?:child|of-type|col))\(([^)]*)\)/gi;

/** `An+B` and the two keywords, which is the whole of what may be tightened. */
const AN_B = /^[+-]?(?:\d+)?[nN]?\s*(?:[+-]\s*\d+)?$|^(?:odd|even)$/i;

function lowered(selector: string): string {
  return selector.replace(A_PSEUDO, (whole, colons: string, name: string) => {
    const lowered = name.toLowerCase();
    // A name nobody generated is a browser's or a typo's, and neither is this function's to rewrite.
    if (!PSEUDO_CLASSES.has(`:${lowered}`) && !PSEUDO_ELEMENTS.has(`::${lowered}`)) return whole;
    // A pseudo-ELEMENT written with one colon is CSS's own legacy spelling for four of them.
    const written = colons === ":" && PSEUDO_ELEMENTS.has(`::${lowered}`) ? "::" : colons;
    return `${written}${lowered}`;
  });
}

/**
 * A rule's prelude, written the one way it may be written — a condition or a selector.
 *
 * One function, because `non-canonical-spelling` asks it to REPORT and `tooling.ts` asks it to
 * WRITE the answer; two copies of the pairing could drift into a rule naming a fix the formatter
 * declines to make.
 */
export function canonicalPrelude(written: string): string {
  return written.startsWith("@") ? canonicalCondition(written) : canonicalSelector(written);
}

/**
 * A declaration's VALUE, with a keyword written in the one case CSS reads it as.
 *
 * CSS keywords are case-insensitive: measured in Chromium over the generated table, of 314 pairs it
 * accepts it accepts **every one in both cases**, with no exceptions. `color: RED` is `color: red`.
 *
 * **What may not be folded, and each would be a corruption rather than a tidy-up:** a word inside
 * PARENTHESES, because `url(A.PNG)` is a filename and filenames are case-sensitive; a word inside a
 * STRING, because those bytes are the author's; a custom property's value, which is arbitrary; and a
 * property with no closed keyword row, because `animation-name: SlideIn` is a name the author
 * invented. So this folds a bare word at the top level of the value and nothing else.
 */
export const canonicalValue: (property: string, value: string) => string = remember(10_000, (property, value) =>
  foldKeywords(property, value, false),
);

/** A string, a `url()` with none, a hex colour, a number with nothing before its dot, or a comma's spaces — one at most, once collapsed. A string nobody closed ends with the text, or each quote reads it all again. */
const SPELLINGS =
  /"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|url\([^"'()]*\)|#[0-9a-f]+(?![\w-])|(?<![\w.-])([+-]?)\.(?=\d)| ?, ?/gi;

/**
 * A declaration in one spelling, to ask whether two SAY the same: `#FFF` is `#ffffff`, `.5` is `0.5`, and
 * `red,blue` is `red, blue`. Nothing is written from it — a class is named by {@link canonicalValue} — and
 * two it does not make equal may still be, which costs the author one report.
 */
export function sameSpelling(declaration: string): string {
  // A custom property's value is text until something reads it.
  if (declaration.startsWith("--")) return declaration;
  return declaration.replace(SPELLINGS, (found: string, sign: string | undefined) => {
    if (sign !== undefined) return `${sign}0.`;
    if (found[0] === "#") {
      const digits = found.slice(1).toLowerCase();
      return `#${digits.length < 5 ? digits.replace(/./g, "$&$&") : digits}`;
    }
    // A string with an escape or the other quote in it is left as it is.
    if (found[0] === "'") return /["\\]|^'$|[^']$/.test(found) ? found : `"${found.slice(1, -1)}"`;
    return found.trim().startsWith(",") ? "," : found;
  });
}

/**
 * What the FORMATTER writes: `canonicalValue`, except that a keyword the specification prints with
 * capitals stays as printed. The rules take that spelling, and a closed `values` list or a slot's
 * type may hold only it — lowered, `optimizeLegibility` under `values: ["optimizeLegibility"]` was
 * formatted into a fault (review round 4). The CLASS still comes from `canonicalValue`, one for both.
 */
export const writtenValue: (property: string, value: string) => string = remember(10_000, (property, value) =>
  foldKeywords(property, value, true),
);

/** The CSS-wide keywords, which every property takes and no `KEYWORDS` row lists. */
export const CSS_WIDE: ReadonlySet<string> = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);

const PRINTED = new Map<string, ReadonlyMap<string, string>>();

/** A property's spellings as the specification prints them, keyed by their lower case — see `SPELLED`. */
export function printedOf(property: string): ReadonlyMap<string, string> {
  let found = PRINTED.get(property);
  if (found === undefined) {
    found = new Map(
      (SPELLED[property] ?? "")
        .split(" ")
        .filter(Boolean)
        .map((one) => [one.toLowerCase(), one]),
    );
    PRINTED.set(property, found);
  }
  return found;
}

function foldKeywords(property: string, value: string, keepPrinted: boolean): string {
  if (property.startsWith("--")) return value;
  const accepted = KEYWORDS[propertyName(property)];
  if (accepted === undefined) return value;
  const keywords = wordSet(accepted);
  /** The property's printed spellings by their lower case: `optimizelegibility` -> `optimizeLegibility`. */
  const printed = keepPrinted ? printedOf(propertyName(property)) : undefined;
  // The CSS-wide keywords are every property's, and in no row: `position: Inherit` is reported, so it
  // is folded here too, or the fix the report names does nothing (review round 3).
  const known = (word: string) => keywords.has(word) || CSS_WIDE.has(word);

  let out = "";
  let depth = 0;
  let quote = "";
  let word = "";

  /** A run of identifier characters, folded only if the fold names a keyword this property has. */
  const flush = () => {
    const lowered = word.toLowerCase();
    // A third spelling goes to the printed one where there is one, so a closed list or a slot type
    // holding `optimizeLegibility` is what it lands on (review round 5); to lower case otherwise.
    // Only a THIRD spelling: lower case and the printed one are both taken, and left as written —
    // `currentcolor` became `currentColor`, a diff no rule asked for (review round 6).
    const taken = word === lowered || (printed !== undefined && printed.get(lowered) === word);
    const fold = depth === 0 && quote === "" && !taken && known(lowered);
    out += !fold ? word : (printed?.get(lowered) ?? lowered);
    word = "";
  };

  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (quote !== "") {
      // Inside a string, and nothing in one is this function's to rewrite.
      out += character;
      if (character === quote) quote = "";
      continue;
    }
    // A token path is a NAME, and its case is the config's: `$brand.White` must not become
    // `$brand.white`, a token that does not exist (review round 8).
    if (character === "$" && value[index + 1] !== "(") {
      flush();
      let stop = index + 1;
      while (stop < value.length && /[\w.$-]/.test(value[stop])) stop++;
      out += value.slice(index, stop);
      index = stop - 1;
      continue;
    }
    // A comment is the author's note, copied through whole like a string (review round 3).
    if (character === "/" && value[index + 1] === "*") {
      flush();
      const end = value.indexOf("*/", index + 2);
      const stop = end === -1 ? value.length : end + 2;
      out += value.slice(index, stop);
      index = stop - 1;
      continue;
    }
    // Digits too, as the rule's word scanner reads them: `Preserve-3D` is one word (review round 5).
    if (/[\w-]/.test(character)) {
      word += character;
      continue;
    }
    flush();
    if (character === '"' || character === "'") quote = character;
    // A brace is a HOLE, and what is inside one is JavaScript — `color: {RED}` names a binding, and
    // folding it would rewrite the author's own identifier into one that does not exist.
    else if (character === "(" || character === "{") depth++;
    else if (character === ")" || character === "}") depth = Math.max(0, depth - 1);
    out += character;
  }
  flush();
  return out;
}

/**
 * One declaration line, as the formatter writes it — `color: RED` becomes `color: red`.
 *
 * Here rather than in the formatter so that the rule reporting this and the formatter fixing it ask
 * one function. `tooling.ts` says why in its own words: a rule naming a fix the formatter declines to
 * make is an error with no fix, and a formatter rewriting what no rule asked for is a diff nobody
 * wanted.
 *
 * The colon is found outside parentheses and strings, because `background: url(a:b)` has one that is
 * not the separator.
 */
export function canonicalDeclaration(line: string): string {
  let depth = 0;
  let quote = "";
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (quote !== "") {
      if (character === quote) quote = "";
      continue;
    }
    // A comment's `:` is not the declaration's: `/* a: b */ display: Flex` (review round 4).
    if (character === "/" && line[index + 1] === "*") {
      const end = line.indexOf("*/", index + 2);
      if (end === -1) return line;
      index = end + 1;
      continue;
    }
    if (character === '"' || character === "'") quote = character;
    else if (character === "(" || character === "{") depth++;
    else if (character === ")" || character === "}") depth = Math.max(0, depth - 1);
    else if (character === ":" && depth === 0) {
      // What the formatter writes, so the spec's printed spellings stay — see `writtenValue`.
      const head = line.slice(0, index);
      const property = head.replace(/\/\*[\s\S]*?\*\//g, "").trim();
      const value = line.slice(index + 1);
      return `${head.trimEnd()}:${writtenValue(property, value)}`;
    }
  }
  return line;
}

export function canonicalCondition(condition: string): string {
  const written = unwrapped(condition);
  const space = written.indexOf(" ");
  const name = space === -1 ? written : written.slice(0, space);
  if (!AT_RULES.has(name.toLowerCase())) return written;

  const lowered = `@${name.slice(1).toLowerCase()}`;
  const rest = space === -1 ? "" : written.slice(space + 1);
  /**
   * A `@layer`'s name and a `@scope`'s selector are the AUTHOR'S, so only the at-rule's own name is
   * lowered for those. Everything else here takes a condition, whose feature names are the
   * language's.
   */
  if (!CONDITIONAL.has(lowered)) return rest === "" ? lowered : `${lowered} ${rest}`;

  /**
   * The at-rule's name is taken off ONCE and the rest is walked in code runs — not the whole
   * condition per run, which would have left a feature name after a string alone: the run
   * `) and (MIN-WIDTH:40rem)` does not begin with an at-rule.
   */
  return `${lowered} ${overCode(rest, canonicalFeatures)}`;
}

/**
 * One redundant pair of parens taken off a `@supports` condition, however many there are.
 *
 * Redundant means the whole condition is one balanced group, and its contents are one balanced group
 * again — `((display: grid))`. A paren that GROUPS is not that: in `((a) and (b))` the first group
 * closes before the end, so the outer pair is doing work and stays.
 *
 * That test is the whole reason this is possible without the `@supports` grammar. It answers the one
 * shape a person writes and says nothing about the rest.
 */
function unwrapped(condition: string): string {
  if (!condition.startsWith("@supports ")) return condition;

  let rest = condition.slice("@supports ".length).trim();
  while (isOneGroup(rest) && isOneGroup(rest.slice(1, -1).trim())) rest = rest.slice(1, -1).trim();
  return `@supports ${rest}`;
}

/** Whether the text is `(` … `)` with the opening paren's own match at the very end. */
function isOneGroup(text: string): boolean {
  if (!text.startsWith("(") || !text.endsWith(")")) return false;

  let depth = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    // A paren inside a string is text — `url("a)b")` would otherwise close the group early.
    if (code === 34 || code === 39) {
      index = endOfPreludeString(text, index);
      continue;
    }
    if (code === 40) depth++;
    else if (code === 41) {
      depth--;
      if (depth === 0) return index === text.length - 1;
    }
  }
  return false;
}

/**
 * A condition's feature names lowered and its colons spaced, and nothing else touched.
 *
 * One space after the colon, which is the convention a declaration already uses and the one the user
 * chose. The value after it is left exactly as written — it may be an author's own custom property,
 * and it is not this function's to fold.
 */
function canonicalFeatures(rest: string): string {
  const spaced = rest.replace(A_FEATURE, (whole, open: string, name: string, gap: string) => {
    const lowered = name.toLowerCase();
    /**
     * A name the language owns: a media feature, or — inside `@supports` — a property, because what
     * that at-rule holds between parens is a DECLARATION rather than a query.
     *
     * The colon is spaced only for a KNOWN name, and that is not caution for its own sake: a value
     * may hold a colon of its own, and `@supports (background: url(http://x))` spaced blindly comes
     * back as `url(http: //x)`.
     */
    if (!MEDIA_FEATURE_NAMES.has(lowered) && !PROPERTY_NAMES.has(lowered)) return whole;
    return `${open}${lowered}${gap === undefined ? "" : ": "}`;
  });

  /**
   * A media TYPE and the logical keywords, which are the language's words and carry no parens —
   * `@media PRINT`, `@media NOT print`, `@media screen AND (min-width: 40rem)`.
   */
  return spaced.replace(A_BARE_WORD, (whole, word: string) =>
    MEDIA_WORDS.has(word.toLowerCase()) ? word.toLowerCase() : whole,
  );
}

/** `:name` or `::name`, and nothing about what follows a `(` — that is the author's own text. */
const A_PSEUDO = /(::?)([a-zA-Z-]+)/g;

/**
 * A feature name after a `(`, with the colon and the whitespace after it when there is one.
 *
 * A range condition — `(width > 40rem)` — has no colon, and the group comes back empty so nothing is
 * inserted. A `(prefers-reduced-motion)` with no value is the same case.
 */
const A_FEATURE = /(\()([a-zA-Z-]+)(\s*:\s*)?/g;

/** The at-rules whose CONDITION is the language's own vocabulary, so its feature names are lowered. */
const CONDITIONAL = new Set(["@media", "@supports", "@container"]);

/** Every at-rule name CSS has, lowered — a name outside it is not this function's to rewrite. */
const AT_RULES = new Set(Object.keys(AT_RULE_LINKS).map((one) => one.toLowerCase()));

/** Every pseudo-class and pseudo-element, without the `()` a functional one is listed with. */
const PSEUDO_CLASSES = new Set(
  Object.keys(SELECTORS)
    .filter((one) => one.startsWith(":") && !one.startsWith("::"))
    .map((one) => one.replace(/\(\)$/, "")),
);
const PSEUDO_ELEMENTS = new Set(
  Object.keys(SELECTORS)
    .filter((one) => one.startsWith("::"))
    .map((one) => one.replace(/\(\)$/, "")),
);

/** Every media feature, so a name outside the list — a browser's, or a typo — is left as written. */
const MEDIA_FEATURE_NAMES = new Set(MEDIA_FEATURES.map((one) => one.toLowerCase()));

/** Every property, for `@supports`, whose parens hold a declaration rather than a query. */
const PROPERTY_NAMES = new Set(PROPERTIES.map((one) => one.toLowerCase()));

/**
 * The media types and the logical keywords — the words a condition holds OUTSIDE its parens.
 *
 * A closed list, and short: the four types anybody writes plus the deprecated ones CSS still parses,
 * and `and`, `or`, `not`, `only`. A word outside it is an author's own — a `@layer` name reaches here
 * through no path, but a `@container`'s name does, and that is theirs.
 */
const MEDIA_WORDS = new Set([
  "all",
  "print",
  "screen",
  "speech",
  "aural",
  "braille",
  "embossed",
  "handheld",
  "projection",
  "tty",
  "tv",
  "and",
  "or",
  "not",
  "only",
]);

/** A bare word, outside any parens — see `MEDIA_WORDS`. */
const A_BARE_WORD = /(?<![\w(-])([a-zA-Z-]+)(?![\w(-])/g;
