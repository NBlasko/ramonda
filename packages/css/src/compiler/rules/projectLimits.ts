/** Rules the project's own `properties` in `ramonda.css.ts` switch on: hardcoded values, units, words, shorthands. */

import { KEYWORDS, PRIMITIVE, SHORTHANDS, UNIT_TYPE } from "../keywords.generated";
import { type PropertyRules } from "../../config/config";
import { COLOUR_REFERENCES } from "../../config/colourReferences";
import { type Named, NARROW, hardcodedFor, ruleFor, tokensOnlyKinds } from "../../config/codegen";
import { propertyName } from "../normalise";
import { wordSet } from "../wordSet";
import { SHAPES } from "../shapes.generated";
import { holdsVar, misplacedWord } from "../split";
import { GLOBAL, namedColour, type Block, declarationsIn } from "./shared";
import { type Finding } from "./index";
import { KNOWN_UNITS, topLevelValues, unitsIn } from "./values";
import { A_DIMENSION, A_NUMBER } from "./namedSites";
import { textOnly } from "../ast";

/** Every bare word the `<color>` grammar reaches, minus the one that is not a colour anybody wrote. */
export const COLOUR_WORDS = new Set(
  (KEYWORDS.color ?? "").split(" ").filter((one) => one !== "" && !COLOUR_REFERENCES.includes(one)),
);

/**
 * Whether a bare word is a named colour, in any case: CSS keywords ignore it, so `Red` is `red`. The
 * build runs these rules and no TypeScript, and an exact comparison served `color: Red` (2026-12-21).
 */
const isColourWord = (text: string): boolean => COLOUR_WORDS.has(text.toLowerCase());

/**
 * The spelling the type takes, when `word` is a colour REFERENCE written another way — `Transparent`,
 * `CurrentColor` — and nothing otherwise.
 *
 * The type takes the references only as `COLOUR_REFERENCES` spells them and says "did you mean
 * `transparent`" to the rest. The rules are all the build has, so they say the same; before, a
 * shorthand took `TRANSPARENT` while a longhand refused `Transparent` (decided 2026-12-21).
 */
function referenceSpelledOtherwise(word: string): string | undefined {
  if (COLOUR_REFERENCES.includes(word)) return undefined;
  return COLOUR_REFERENCES.filter((one) => one.toLowerCase() === word.toLowerCase()).at(-1);
}

/**
 * What a colour reference in another spelling is told. Its first words are what the editor and the
 * command match a compiler's `TS2820` against — see `spellingSaid` in `rules/index.ts`.
 */
export const referenceMessage = (written: string, meant: string): string =>
  `\`${written}\` is written \`${meant}\` in this project. CSS reads either, but the check keeps one ` +
  `spelling of the colour references: \`${COLOUR_REFERENCES.join("`, `")}\`.`;

/** The functions that produce a colour — `rgb()`, `oklch()`, `color-mix()`. */
const COLOUR_CALL = /(?<![\w-])(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\s*\(/i;

/** A hex colour, in every length CSS allows. */
const HEX = /#[0-9a-fA-F]{3,8}(?![\w-])/;

/**
 * A colour written as a literal where the project said colours come from variables only.
 *
 * **This is the half a type cannot do.** Sixty-three properties accept a colour; forty say so in
 * their grammar and the generated types refuse a literal there outright. The other twenty-three are
 * composite — `border-left: 4px solid red`, `background`, `box-shadow` — and their value is
 * `string | number` because a union narrow enough to refuse `red` would refuse `4px solid red` as
 * well. So the rule reads those, and only those: one mechanism per property, never two for one.
 *
 * `currentcolor` is not a colour somebody hardcoded, it is a reference to the inherited one, and
 * `var()` is the escape CSS itself provides. Neither is reported.
 */
export function literalNotAllowed(
  block: Block,
  rules: PropertyRules | undefined,
  findings: Finding[],
  tokens: ReadonlyMap<string, Named> | undefined = undefined,
  isPackage = false,
): void {
  const kinds = tokensOnlyKinds(rules);
  if (kinds.length === 0) return;
  dimensionNotAllowed(block, rules, findings, tokens, isPackage);
  if (!kinds.includes("color")) return;

  for (const item of declarationsIn(block)) {
    const property = propertyName(item.property);
    if (!property.startsWith("--") && referenceSpelling(item, property, rules, findings)) continue;
    // A property whose grammar SAYS it takes a colour is the types' to refuse — see above.
    if (PRIMITIVE[property] === "color") continue;
    // One that does not accept a colour at all has nothing here to find.
    if (!wordSet(KEYWORDS[property] ?? "").has("rebeccapurple")) continue;
    /**
     * Exempted by its own name, which is the thing the top-level list could not express.
     *
     * Asked of the property rather than of the kind, because a composite property HAS no kind —
     * `border` is a width, a style and a colour at once, so `"<color>"` never reaches it and only
     * `border: { hardcoded: true }` can speak for it.
     */
    if ((rules?.[property as keyof PropertyRules] as { hardcoded?: boolean } | undefined)?.hardcoded === true) {
      continue;
    }

    for (const part of item.value) {
      if (part.kind !== "text" || part.at === undefined) continue;

      const found = HEX.exec(part.text) ?? COLOUR_CALL.exec(part.text) ?? namedColour(part.text);
      if (found === null) continue;

      findings.push({
        rule: "hardcoded-not-allowed",
        at: part.at + found.index,
        length: found[0].length,
        message:
          `\`${found[0].trim()}\` is a colour written out, and this project takes colours only from its ` +
          `${isPackage ? "app's" : "own"} tokens.${wayOut(found[0].trim(), "color", tokens, isPackage)} ` +
          `\`${JSON.stringify(property)}: { hardcoded: true }\` beside \`"<color>"\`.`,
      });
      break;
    }
  }
}

/** A value cut at its top-level commas, each piece with where it starts. */
function layersOf(text: string, start: number): { piece: string; at: number }[] {
  const layers: { piece: string; at: number }[] = [];
  let depth = 0;
  let from = 0;
  for (let index = 0; index <= text.length; index++) {
    const char = text[index];
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (index === text.length || (char === "," && depth === 0)) {
      layers.push({ piece: text.slice(from, index), at: start + from });
      from = index + 1;
    }
  }
  return layers;
}

/**
 * A colour reference in a spelling the type does not take, on any property that takes a colour —
 * see {@link referenceSpelledOtherwise}. Whether it reported, so the walk for a colour written out
 * does not speak about the same declaration too.
 */
function referenceSpelling(
  item: ReturnType<typeof declarationsIn>[number],
  property: string,
  rules: PropertyRules | undefined,
  findings: Finding[],
): boolean {
  if (PRIMITIVE[property] !== "color" && !wordSet(KEYWORDS[property] ?? "").has("rebeccapurple")) return false;
  // Exempted the way a colour written out is — by its own name, or for its kind (review round 1).
  if ((rules?.[property as keyof PropertyRules] as { hardcoded?: boolean } | undefined)?.hardcoded === true)
    return false;
  // A colour longhand by its kind too; a composite has no kind, so only its name can exempt it.
  if (PRIMITIVE[property] === "color" && hardcodedFor(rules, property, "color") !== false) return false;
  // A whole value, never a word inside one: `url(icons/Transparent.png)` names a file (review round 1).
  for (const value of topLevelValues(item.value)) {
    if (value.text === undefined || value.at === undefined) continue;
    // A value may hold layers — `0 0 2px Transparent, 0 0 1px red`, or `Transparent,0 0 1px red` with
    // no space — and the comma is no part of the word (review rounds 2 and 3).
    // At depth 0 only: a comma inside a call — `linear-gradient(to right,Transparent,red)` — is the
    // call's, and the words in it are the call's too (review round 4).
    for (const { piece, at } of layersOf(value.text, value.at)) {
      const meant = referenceSpelledOtherwise(piece);
      if (meant === undefined) continue;
      findings.push({
        rule: "hardcoded-not-allowed",
        at,
        length: piece.length,
        message: referenceMessage(piece, meant),
      });
      return true;
    }
  }
  return false;
}

/**
 * A dimension or a number written out where the project said that kind comes from its variables.
 *
 * **The half the BUILD sees.** Vite and esbuild run these rules over a block and never type-check
 * it, so a setting only the types enforce is one the dev server ignores — `padding-left: 8px`
 * refused by `ramonda-css check` and served by the dev server.
 *
 * It also answers the message. `Narrowed<never, Token<…>>` names neither the project nor the config
 * file; this names both, and `inOrder` drops the compiler's word where this one has spoken — the
 * same answer `unknown-token` got.
 *
 * ## What is deliberately NOT a literal
 *
 * A CALL is an escape hatch and is not read into: `calc($space.md * 2)` holds a `2` that is not a
 * hardcoded length, and nothing here can tell it from one that is. A bare `0` needs no unit in CSS
 * and is not a value anybody reached for instead of a token. `var()` is what CSS itself provides. A
 * HOLE evaluates at render and is nobody's to read. A keyword is not a dimension at all.
 */
function dimensionNotAllowed(
  block: Block,
  rules: PropertyRules | undefined,
  findings: Finding[],
  tokens: ReadonlyMap<string, Named> | undefined,
  isPackage: boolean,
): void {
  const kinds = tokensOnlyKinds(rules);

  for (const item of declarationsIn(block)) {
    const property = propertyName(item.property);

    /**
     * A CUSTOM PROPERTY has no kind, so only a value that can be nothing else is read.
     *
     * Otherwise `--own: red; color: var(--own)` walks around the whole setting in one line. But a
     * custom property holds anything: `--n: 3` is not a length and `--label: "red"` is text. So a
     * bare number is left alone and a quoted string never matches, because `topLevelValues` keeps
     * the quotes.
     *
     * Reported against EVERY forbidden kind at once, since nothing here says which was meant.
     */
    if (property.startsWith("--")) {
      for (const value of topLevelValues(item.value)) {
        const text = value.text;
        if (text === undefined || value.at === undefined) continue;

        const unit = A_DIMENSION.exec(text)?.[2]?.toLowerCase();
        const family = unit === undefined ? undefined : UNIT_TYPE[unit];
        const dimension = family !== undefined && kinds.includes(family) ? family : undefined;
        const colour =
          // Exact, not case-blind: a custom property holds anything, and `--area: Highlight` is a name (review round 2).
          kinds.includes("color") && (HEX.test(text) || COLOUR_CALL.test(text) || COLOUR_WORDS.has(text))
            ? "color"
            : undefined;
        const found = colour ?? dimension;
        if (found === undefined || Number(text) === 0) continue;

        findings.push({
          rule: "hardcoded-not-allowed",
          at: value.at,
          length: text.length,
          message:
            `\`${text}\` is ${NARROW[found]?.said ?? "a value"} written out, and this project takes ` +
            `them only from its ${isPackage ? "app's" : "own"} tokens.` +
            `\n\n        A custom property set here is still a value this project ships. ` +
            (isPackage
              ? 'List the app\'s token in `needs` —\n        kind("…", ["name"]) — and write `$group.name`.'
              : "Declare it in \n        `ramonda.css.ts` and write `$group.name`."),
        });
        break;
      }
      continue;
    }

    const primitive = PRIMITIVE[property];
    // No kind, no answer: nothing can say what a composite property's pieces should have been.
    // A colour inside one is the colour walk's, which reads the value rather than the type.
    if (primitive === undefined) continue;
    // Nothing on this property is held to tokens, whatever kind a value turns out to be.
    if (ruleFor(rules, property).hardcoded !== false && hardcodedFor(rules, property, "length") !== false) continue;

    for (const value of topLevelValues(item.value)) {
      const text = value.text;
      if (text === undefined || value.at === undefined) continue;

      /**
       * A colour LONGHAND is read here too: `literalNotAllowed` leaves a property whose grammar
       * says `<color>` to the types, which is true of the checker and false of the BUILD, which
       * runs no TypeScript. Forty properties, `color: red` the first of them.
       */
      const isColour = primitive === "color" && (HEX.test(text) || COLOUR_CALL.test(text) || isColourWord(text));
      if (!isColour && !A_DIMENSION.test(text) && !A_NUMBER.test(text)) continue;
      if (primitive === "color" && !isColour) continue;
      // A zero needs no unit in CSS and is not a value anybody wrote instead of reaching for one.
      if (Number(text) === 0) continue;

      // Asked of the VALUE's own kind: on `width`, `100%` and `12px` can have different answers.
      const unit = A_DIMENSION.exec(text)?.[2]?.toLowerCase();
      const kind = isColour ? "color" : ((unit === undefined ? undefined : UNIT_TYPE[unit]) ?? primitive);
      if (hardcodedFor(rules, property, kind) !== false) continue;

      findings.push({
        rule: "hardcoded-not-allowed",
        at: value.at,
        length: text.length,
        message:
          `\`${text}\` is ${NARROW[kind]?.said ?? NARROW[primitive]?.said ?? "a value"} written out, and this ` +
          `project takes them only from its ${isPackage ? "app's" : "own"} tokens.${wayOut(text, kind, tokens, isPackage)} ` +
          `\`${JSON.stringify(property)}: { hardcoded: true }\`.`,
      });
      break;
    }
  }
}

/**
 * What to write instead: the token that already holds this value, when one does.
 *
 * Asked for by the user, for a config strict enough to keep an assistant on the scale: "declare it
 * and write `$group.name`" sends the reader into the config to find what was there all along. A
 * token of the same kind whose value is this one — or either half of its `light-dark()` pair, the
 * value a reader sees in one scheme — is named, and every one of them when several are.
 */
function wayOut(
  text: string,
  kind: string,
  tokens: ReadonlyMap<string, Named> | undefined,
  isPackage: boolean,
): string {
  const holders = holdersOf(text, kind, tokens);
  /**
   * The token on the FIRST line, once. The second trial read only that line — the one a terminal and
   * a test runner show beside the place — and had to open `ramonda.css.ts` to find `$size.line`, which
   * the message named three lines down; review then found it named twice. The rest is the other way.
   */
  if (holders.length > 0)
    return ` \`ramonda.css.ts\` holds it as ${holders.join(" or ")} — write that.\n\n        Or set`;
  // A package declares no values: it names the app's token it reads — asked of the config, as the
  // other messages do, so `needs: {}` with nothing listed yet is a package too (review round 4).
  if (isPackage)
    return '\n\n        List the app\'s token in `needs` — kind("…", ["name"]) — and write `$group.name`, or set';
  return "\n\n        Declare it in `ramonda.css.ts` and write `$group.name`, or set";
}

function holdersOf(text: string, kind: string, tokens: ReadonlyMap<string, Named> | undefined): string[] {
  const wanted = text.toLowerCase();
  return [...(tokens?.values() ?? [])]
    .filter((one) => one.kind === kind || (kind === "percentage" && one.kind === "length-percentage"))
    .filter(
      (one) => one.value !== undefined && halvesOf(String(one.value)).some((half) => half.toLowerCase() === wanted),
    )
    .map((one) => `\`$${one.path}\``);
}

/** A value, or the two halves of a `light-dark( … )` pair — each one a value a reader may see. */
function halvesOf(value: string): string[] {
  const pair = /^\s*light-dark\(([^,()]*),([^,()]*)\)\s*$/i.exec(value);
  return pair === null ? [value.trim()] : [pair[1].trim(), pair[2].trim()];
}

/**
 * The three settings the TYPES enforce — units, values, shorthand — enforced for the BUILD too.
 *
 * Vite and esbuild run these rules over a block and never type-check it, so a setting that only
 * reaches the types is a setting the dev server ignores: `padding-left: 2rem` under
 * `properties["*"].units` would be refused by the checker and served by the build.
 *
 * `inOrder` drops the compiler's word on a line one of these reports, so an author still meets one
 * report rather than two — the same arrangement `hardcoded-not-allowed` has.
 */
export function unitNotAllowedPerProperty(block: Block, rules: PropertyRules | undefined, findings: Finding[]): void {
  if (rules === undefined) return;

  for (const item of declarationsIn(block)) {
    const property = propertyName(item.property);
    const allowed = ruleFor(rules, property).units;
    if (allowed === undefined) continue;

    const permitted = new Set(allowed.map((one) => one.toLowerCase()));
    for (const part of item.value) {
      if (part.kind !== "text" || part.at === undefined) continue;
      for (const found of unitsIn(part.text, part.at)) {
        const unit = found.unit.toLowerCase();
        // A unit CSS does not have is `unknown-unit`'s, which names it — two rules on one fault
        // reads as two faults. And a family this property said nothing about is not constrained.
        if (!KNOWN_UNITS.has(unit) || permitted.has(unit)) continue;
        if (![...permitted].some((one) => UNIT_TYPE[one] === UNIT_TYPE[unit])) continue;

        // Said once. The project-wide sweep runs first and may already have named this exact unit
        // at this exact position — see the note beside the call.
        if (findings.some((one) => one.rule === "unit-not-allowed" && one.at === found.at)) continue;

        findings.push({
          rule: "unit-not-allowed",
          at: found.at,
          length: found.length,
          message:
            `\`${found.unit}\` is a unit \`${property}\` does not take in this project. ` +
            `\`ramonda.css.ts\` allows ${[...permitted].sort().join(", ")}.`,
        });
      }
    }
  }
}

/**
 * A word one longhand of a shorthand has no place for, which makes the WHOLE declaration invalid.
 *
 * CSS drops a whole declaration when any part of it is invalid. `place-items: start space-between`
 * sets nothing in any browser — `justify-items` has no `space-between` — so the line the author
 * wrote does nothing, and nothing says so. Measured in Chromium, Firefox and WebKit.
 *
 * This is the reading half of a question the SPLITTER already asks: `misplacedWord` refuses the
 * value there and names it here, so the two cannot drift apart. The words each longhand takes are
 * measured into `shapes.generated.ts` beside the family's shape.
 *
 * It says nothing about a value it cannot READ. A hole is not the text the author wrote — the
 * reason written above `non-canonical-spelling` — and what a `var()` holds is unknown until the
 * browser reads it, which is the same reason the splitter refuses to split one.
 *
 * `!important` is taken off first. It is part of the value's text here, and a rule that read it as
 * a word would report `important` as a value `place-items` has no place for.
 */
export function wordOutOfItsLonghand(block: Block, findings: Finding[]): void {
  for (const item of declarationsIn(block)) {
    const shape = SHAPES[propertyName(item.property)];
    if (shape === undefined) continue;

    const [part] = item.value;
    if (item.value.length !== 1 || part === undefined || part.kind !== "text" || part.at === undefined) continue;
    if (holdsVar(part.text)) continue;

    const bare = part.text.replace(/!\s*important\s*$/i, "");
    const misplaced = misplacedWord(shape, bare.trim());
    if (misplaced === undefined) continue;

    // Where the WORD is, not where the value starts: the reader is looking for the one token.
    const offset = bare.indexOf(misplaced.word);
    const at = part.at + (offset < 0 ? 0 : offset);
    /**
     * Said once. `unknown-value` asks whether the PROPERTY takes the word at all and gets there
     * first for most of them — `place-items: start space-between` is not a `place-items` value
     * either way, and two reports on one character is one too many. What is left for this rule is
     * the word the property DOES take and the longhand it lands on does not: measured over every
     * family in the table, five values, and `place-items: left anchor-center` is one — ignored by
     * all three engines and named by nothing else.
     */
    if (findings.some((one) => one.at === at)) continue;
    findings.push({
      rule: "word-out-of-its-longhand",
      at,
      length: misplaced.word.length,
      message:
        `\`${misplaced.longhand}\` has no \`${misplaced.word}\`, and that is the part of the value ` +
        `reaching it. A browser drops the whole declaration, so this line sets nothing — set each ` +
        `longhand on its own.`,
    });
  }
}

/**
 * A value outside the closed list a project gave this property — `z-index: 5` under `[0, 1, 10]`.
 *
 * `var()` and the CSS-wide keywords go in, because neither is a value somebody chose: one is the
 * escape CSS itself provides and the others mean *inherit this* rather than *be this*. A value
 * carrying a HOLE is left alone, for the reason written above `non-canonical-spelling`: what the
 * hole evaluates to is not the text the author wrote.
 */
export function valueNotAllowed(block: Block, rules: PropertyRules | undefined, findings: Finding[]): void {
  if (rules === undefined) return;

  for (const item of declarationsIn(block)) {
    const property = propertyName(item.property);
    const values = ruleFor(rules, property).values;
    const written = textOnly(item.value)?.trim();
    if (values === undefined || written === undefined) continue;
    if (written === "" || GLOBAL.has(written.toLowerCase()) || written.startsWith("var(")) continue;
    /**
     * A QUOTED value is `string-not-allowed`'s.
     *
     * The fault is the quoting, not the number: `z-index: "1"` reported here too would say *takes
     * only 0, 1, 10 … and this is `"1"`* — naming a value that IS in the list, beside the rule that
     * names the real fault.
     *
     * The string spellings in the TYPE are a different thing and are not a widening of what the
     * project permitted: a block is CSS, so `z-index: 1` reaches the type as `"1"`. Both spellings
     * mean one declaration, and a hole may hand over either.
     */
    if (written.startsWith('"') || written.startsWith("'")) continue;
    // Both spellings, because a block is CSS: `z-index: 5` arrives as the string `"5"`.
    if (values.some((one) => String(one) === written)) continue;

    findings.push({
      rule: "value-not-allowed",
      at: item.valueAt ?? item.at ?? 0,
      length: written.length,
      message:
        `\`${property}\` takes only ${values.map((one) => String(one)).join(", ")} in this project, ` +
        `and this is \`${written}\`.\n\n        Add it to \`values\` in \`ramonda.css.ts\`, or use ` +
        `one of those.`,
    });
  }
}

export function shorthandNotAllowed(block: Block, rules: PropertyRules | undefined, findings: Finding[]): void {
  if (rules === undefined) return;

  for (const item of declarationsIn(block)) {
    const property = propertyName(item.property);
    if (ruleFor(rules, property).shorthand !== false || SHORTHANDS[property] === undefined) continue;

    /**
     * A few of the longhands and the count, rather than all of them or an arbitrary four.
     *
     * `SHORTHANDS` holds every longhand a shorthand sets, TRANSITIVELY and sorted — `margin` has
     * ten, and the first four alphabetically are the logical ones rather than the four sides
     * somebody is looking for. Naming three and the number is honest about both: what to write,
     * and that there is more to choose from.
     */
    const all = SHORTHANDS[property];
    const shown = all.slice(0, 3).join(", ");
    const rest = all.length > 3 ? ` and ${all.length - 3} more` : "";

    findings.push({
      rule: "shorthand-not-allowed",
      at: item.at ?? 0,
      length: item.property.length,
      message:
        `\`${property}\` is a shorthand this project does not use.\n\n        Write a longhand ` +
        `instead — ${shown}${rest} — or name it in \`properties\` with \`shorthand: true\`.`,
    });
  }
}
