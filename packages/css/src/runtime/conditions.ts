/**
 * How strongly a rule's conditions override — one number, and the sheet's major order.
 *
 * **Its own module because the RUNTIME needs it too, and the runtime must not reach into the
 * compiler.** `flatten.ts` carries the whole shorthand table; importing it from `merge.ts` would put
 * that table on every page. And a second copy of this here would be the fault this repository keeps
 * finding: one rule, two answers, drifting apart the first time one of them is corrected.
 *
 * The compiler asks with a declaration's conditions. `compose` asks with the context half of a map
 * key, which is the same conditions joined by `|`, and takes them apart first: a size is read from
 * `@media` and `@container` only, so each has to be seen with its own name.
 */
/**
 * A length in a media query, in px — `rem` and `em` at the root's 16px, and nothing else.
 *
 * **Case-insensitive**, because a CSS unit is a keyword: `40REM` is `40rem`, and a browser reads
 * them as one breakpoint. Read as no width, `40REM` lands in the unknown band at the END of the
 * order — measured in Chromium against plain CSS, `@media (min-width: 40REM)` in one file then beat
 * `@media (min-width: 80rem)` in another at a 1600px viewport, in both file orders.
 */
function pixelsOf(text: string): number | undefined {
  const found = /^\s*(-?(?:\d*\.)?\d+)(px|rem|em)\s*$/i.exec(text);
  if (found === null) return undefined;
  const value = Number(found[1]);
  return found[2].toLowerCase() === "px" ? value : value * 16;
}

/** The two measures a breakpoint may be about. */
type Axis = "width" | "height";

/** A container's `inline-size` is its width and `block-size` its height, in the writing mode of most pages. */
const AXIS_OF: Readonly<Record<string, Axis | undefined>> = {
  width: "width",
  "inline-size": "width",
  height: "height",
  "block-size": "height",
};

/**
 * Every width or height a condition states, as a `min` or a `max`, in both spellings CSS has for one.
 *
 * **The range syntax too**, and it is the spelling MDN now recommends: `(width >= 40rem)` rather
 * than `(min-width: 40rem)`. Read as no width, every range breakpoint lands in the unknown band
 * together, where they TIE — and a tie is decided by the sheet's position, which is exactly what
 * the layers exist to stop. Measured: `(width >= 40rem)` against `(width >= 80rem)` in two files
 * came out right when the narrow file loaded first and WRONG when the wide one did.
 *
 * The feature name may sit on either side of the comparison, or between two of them, and which side
 * it is on flips the meaning: `(40rem <= width)` is a MIN, `(width <= 40rem)` is a max. Written as
 * one walk over the parts rather than a regex per shape, because the two-sided form is the same
 * question asked twice.
 *
 * `>` and `>=` land on the same number. They differ by the smallest length a browser can tell apart,
 * and the slot is a sort order rather than a measurement — two breakpoints that close a pixel apart
 * tie, which is honest, and the colon form already ties with itself the same way.
 */
function* sizesStated(condition: string): Generator<{ axis: Axis; which: "min" | "max"; pixels: number }> {
  // `@supports (min-inline-size: 1rem)` asks about a property.
  if (/^@supports\b/i.test(condition)) return;
  // The colon form, which may name the feature `min-width` or `max-width`. Its value stops at an opening
  // bracket too, or `(max-width:` over and over is read to the end from each: quadratic, and no number.
  for (const [, which, name, text] of condition.matchAll(
    /\((min|max)-(width|height|inline-size|block-size)\s*:([^()]*)\)/gi,
  )) {
    const axis = AXIS_OF[name.toLowerCase()];
    const pixels = pixelsOf(text);
    if (axis !== undefined && pixels !== undefined) yield { axis, which: which.toLowerCase() as "min" | "max", pixels };
  }

  // The range form. Only a group that holds a comparison, so an ordinary condition is skipped.
  // The text before the FIRST comparison holds none, so the two halves cannot both take a `<`; and the
  // spaces around each part are trimmed rather than matched, which was quadratic in a run of them.
  for (const [, inside] of condition.matchAll(/\(([^()<>]*[<>][^()]*)\)/g)) {
    const parts = inside.split(/(<=|>=|<|>)/).map((one) => one.trim());
    const at = parts.findIndex((one) => Object.hasOwn(AXIS_OF, one.toLowerCase()));
    // `aspect-ratio`, `resolution` — a comparison, and not one about a size.
    if (at === -1) continue;
    const axis = AXIS_OF[parts[at].toLowerCase()] as Axis;

    for (const [value, operator, side] of [
      [parts[at - 2], parts[at - 1], "before"],
      [parts[at + 2], parts[at + 1], "after"],
    ] as const) {
      if (value === undefined || operator === undefined) continue;
      const pixels = pixelsOf(value);
      if (pixels === undefined) continue;
      // `40rem <= width` bounds width from BELOW; `width <= 40rem` bounds it from above.
      const lower = side === "before" ? operator.startsWith("<") : operator.startsWith(">");
      yield { axis, which: lower ? "min" : "max", pixels };
    }
  }
}

/**
 * The largest `min-` and the smallest `max-` of one axis across every condition around a rule — the
 * most restrictive of each, since a rule under two conditions applies only where both hold.
 *
 * A size in a unit this cannot resolve is simply not one of them, which leaves the rule with the
 * modes: no number, nothing to compare.
 */
function boundsIn(conditions: readonly string[], axis: Axis): { min?: number; max?: number } {
  let min: number | undefined;
  let max: number | undefined;

  for (const condition of conditions) {
    for (const { axis: of, which, pixels } of sizesStated(condition)) {
      if (of !== axis) continue;
      if (which === "min") min = min === undefined ? pixels : Math.max(min, pixels);
      else max = max === undefined ? pixels : Math.min(max, pixels);
    }
  }
  return { min, max };
}

/** The widest breakpoint that gets its own slot; beyond it, values are clamped and tie. */
const WIDEST = 4999;

/**
 * The conditions that carry no width, in the order they OVERRIDE one another.
 *
 * This is Tailwind's own variant order, read out of its `corePlugins.js` rather than invented here
 * — a decision a great many projects have already lived with. Later wins: reduced motion is the
 * weakest, then the colour scheme, then the medium, then the breakpoints (which sit between these
 * two halves), then capability and device facts, and `forced-colors` last of all because it is the
 * user forcing the page's hand.
 *
 * **The breakpoints sit in the MIDDLE of this list, and that is a decision.** Every mode after
 * every breakpoint would make a dark-mode rule beat a wide-screen rule for the same property. The
 * reason to prefer this order is which mistake stays silent: theming lives in a BASE block and a
 * modifier adjusts at a breakpoint, so `...$(base); @media (min-width: …) { … }` is the shape
 * people write — and under the mode-wins order that shape loses, with nothing able to report it (a
 * spread's operand is a runtime value).
 */
const MODES: readonly RegExp[] = [
  /\(\s*prefers-reduced-motion/,
  /\(\s*prefers-color-scheme/,
  /@media[^(]*\b(?:print|screen)\b/,
];

/** And the ones that override a breakpoint, in the same order. */
const OVERRIDING_MODES: readonly RegExp[] = [
  /^@supports\b/,
  /\(\s*orientation\s*:/,
  /\(\s*prefers-contrast/,
  /\(\s*forced-colors/,
];

/** Where the first slot a `max-width` can take sits: after every mode weaker than a breakpoint. */
const NARROWEST_MAX = MODES.length + 1;
/** Where `min-width` starts, right after the `max-width` band. */
const WIDEST_MIN = NARROWEST_MAX + WIDEST + 1;
/** And where the modes that beat a breakpoint start. */
const AFTER_WIDTHS = WIDEST_MIN + WIDEST + 1;
/** A condition the table does not know. */
const UNKNOWN = AFTER_WIDTHS + OVERRIDING_MODES.length;
/** The heights come last of all, so that no other slot moved when they got theirs. */
const SHORTEST_MAX = UNKNOWN + 1;
const TALLEST_MIN = SHORTEST_MAX + WIDEST + 1;

/**
 * What is put in place of these is not known here, so two texts with one may be one value.
 *
 * One limit: two texts of one LENGTH, `4px` and `calc(4px)`, are taken as two values. They are one where
 * `@property` gives the name a type, and the pair is then not reported.
 */
const SUBSTITUTED = /(?:\b(?:var|env|attr|if|inherit)|(?<![\w-])--[\w-]+)\(/i;

/**
 * Every `(feature: value)` in a text, each value read to the bracket that closes it.
 *
 * Counted rather than matched: a pattern either stops at the first bracket inside a value, `calc((1 + 2)
 * * 3)`, or reads a text that only opens brackets to its end from each of them.
 */
function featuresOf(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const opening = /\(\s*([\w-]+)\s*:/g;
  for (let found = opening.exec(text); found !== null; found = opening.exec(text)) {
    const from = opening.lastIndex;
    let depth = 1;
    let quote = "";
    let index = from;
    for (; index < text.length && depth > 0; index++) {
      const one = text[index];
      if (one === "\\") index++;
      else if (quote !== "") quote = one === quote ? "" : quote;
      else if (one === '"' || one === "'") quote = one;
      else if (one === "(") depth++;
      else if (one === ")") depth--;
    }
    // Never closed, and so is whatever opens after it.
    if (depth > 0) break;
    const name = found[1];
    const value = text.slice(from, index - 1).trim();
    out.set(name.toLowerCase(), name.startsWith("--") ? value : value.toLowerCase());
    opening.lastIndex = index;
  }
  return out;
}

/**
 * Whether two sets of conditions state one of `among` with two values, or two media TYPES: `print`
 * against `screen`.
 *
 * Only what has one value at a time may be in `among`, or a wrong *yes* hides a page whose look depends
 * on which file the build read first. `@supports` asks what the browser CAN do, not what is true now,
 * so two of them are almost always both true.
 */
function exclusive(a: readonly string[], b: readonly string[], among: RegExp): boolean {
  const one = a.join(" ");
  const other = b.join(" ");
  // `@supports` asks about capability, so two of them hold together however they are written.
  if (/@supports\b/.test(one) || /@supports\b/.test(other)) return false;

  const typeOf = (text: string) => /@media[^(]*\b(print|screen|speech|all)\b/.exec(text)?.[1];
  const first = typeOf(one);
  const second = typeOf(other);
  if (first !== undefined && second !== undefined && first !== second) return true;

  // CSS reads a keyword in any case, and the value of a custom property as it is written.
  const mine = featuresOf(one);
  const theirs = featuresOf(other);
  for (const [name, value] of mine) {
    const against = theirs.get(name);
    if (against === undefined || against === value) continue;
    if (SUBSTITUTED.test(value) || SUBSTITUTED.test(against)) continue;
    if (among.test(name) || (OR_NONE.test(name) && (value === "none" || against === "none"))) return true;
  }
  return false;
}

/**
 * Whether two sets of conditions can never hold together, asked where a wrong *yes* hides a fault.
 *
 * `min-width: 40rem` and `min-width: 20rem` are one feature with two values, and a wide screen is under
 * both. So only a feature with {@link ONE_VALUE} is asked by its value, and a {@link MEASURED} one is
 * answered by its number: a `min-` above the other's `max-`.
 *
 * Like is compared with like: the viewport with the viewport, a container with the one of its name.
 * A query with a comma or an `or` holds in more places than its text names, and says nothing here. Of
 * parts joined by `and` the plain ones are asked, and a `not` counts only beside the very thing it
 * denies — see {@link denies}.
 */
export function neverTogether(a: readonly string[], b: readonly string[]): boolean {
  if (denies(a, b) || denies(b, a)) return true;
  const theirs = bySubject(b);
  for (const [subject, mine] of bySubject(a)) {
    const against = theirs.get(subject);
    if (against === undefined) continue;
    if (boundsApart([...mine, ...against])) return true;
    if (exclusive(mine, against, ONE_VALUE)) return true;
  }
  return false;
}

/** Whether a `not` of the first says that what the second asks for is not so: `not (hover: hover)`. */
function denies(a: readonly string[], b: readonly string[]): boolean {
  return a.some((one) => {
    // `not` takes the whole query, and a list or an `or` on either side says less than its parts.
    const found = /^(@media|@supports|@container(?: [\w-]+)?) not (.*)$/i.exec(one);
    if (found === null) return false;
    const [, rule, query] = found;
    // `not ((a) or (b))` is not `(a) or (b)`, whatever is in it.
    if (
      !/^@media/i.test(rule) &&
      b.some((other) => query === `(${other.slice(rule.length + 1)})` && other.startsWith(`${rule} `))
    )
      return true;
    if (isLoose(query)) return false;
    const box = /^@container/i.test(rule);
    const asked = new Set(
      b
        .filter((other) => other.startsWith(`${rule} `) && !isLoose(other))
        // Two queries about different features may find two boxes, as {@link bySubject} says.
        .filter((other) => !box || featuresAsked(other) === featuresAsked(one))
        .map((other) => other.slice(rule.length + 1))
        // `card (…)` is about the box of that name, and a query with no name about the nearest.
        .filter((other) => !box || !/^[\w-]+ /.test(other))
        // A query with a `not` of its own asks for none of its parts.
        .filter((other) => !/^not\b/i.test(other))
        .flatMap(partsOf),
    );
    return partsOf(query).every((part) => asked.has(part) || part === "all");
  });
}

/** Whether a condition may hold where one of its parts does not. What is in brackets is one part: `color-mix(a, b)`. */
function isLoose(query: string): boolean {
  let depth = 0;
  for (let index = 0; index < query.length; index++) {
    if (query[index] === "(") depth++;
    else if (query[index] === ")") depth--;
    else if (
      depth === 0 &&
      // A word of its own: a container may be called `editor`, or `this-or-that`.
      (query[index] === "," ||
        (/^or(?![\w-])/i.test(query.slice(index, index + 3)) && !/[\w-]/.test(query[index - 1] ?? "")))
    )
      return true;
  }
  return false;
}

/** `(a) and (b)` as its parts — a group is not opened, so one with an `and` in it is one part. */
function partsOf(written: string): string[] {
  // `only screen` is `screen`: the word hides a query from browsers that read none.
  const query = written.replace(/^only\s/i, "");
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let index = 0; index < query.length; index++) {
    if (query[index] === "(") depth++;
    else if (query[index] === ")") depth--;
    else if (depth === 0 && /^ and /i.test(query.slice(index, index + 5))) {
      out.push(query.slice(from, index));
      from = index + 5;
      index += 4;
    }
  }
  return [...out, query.slice(from)].map((one) => one.trim());
}

/** The features measured by a number, each with one value at a time: a `min-` of one above its `max-` never holds. */
const MEASURED =
  /^(?:(?:device-)?(?:width|height|aspect-ratio)|inline-size|block-size|resolution|color|color-index|monochrome)$/;

export interface Bound {
  readonly feature: string;
  readonly low: boolean;
  readonly value: number;
  readonly unit: string;
  readonly open: boolean;
}

/** `40rem`, `2dppx`, `3` or `16 / 9` as a number and its unit; a `calc()` is none. */
function measured(text: string): { value: number; unit: string } | undefined {
  const [top, bottom, ...more] = text.split("/").map((one) => one.trim().toLowerCase());
  const found = /^([+-]?(?:\d*\.)?\d+)([a-z]*)$/.exec(top);
  if (found === null || more.length > 0) return undefined;
  if (bottom === undefined) return { value: Number(found[1]), unit: found[2] === "x" ? "dppx" : found[2] };
  return /^(?:\d*\.)?\d+$/.test(bottom) && found[2] === ""
    ? { value: Number(found[1]) / Number(bottom), unit: "" }
    : undefined;
}

/** Every bound a condition states, in both spellings: `(min-height: 40rem)` and `(20rem <= height < 40rem)`. */
export function boundsStated(condition: string): Bound[] {
  const out: Bound[] = [];
  const add = (feature: string, text: string, low: boolean, open: boolean) => {
    const read = MEASURED.test(feature) ? measured(text) : undefined;
    if (read !== undefined) out.push({ feature, low, open, ...read });
  };
  for (const [, inside] of condition.matchAll(/\(([^()]*)\)/g)) {
    const colon = inside.indexOf(":");
    if (colon !== -1) {
      const name = inside.slice(0, colon).trim().toLowerCase();
      const feature = name.replace(/^(?:min|max)-/, "");
      if (!name.startsWith("max-")) add(feature, inside.slice(colon + 1), true, false);
      if (!name.startsWith("min-")) add(feature, inside.slice(colon + 1), false, false);
      continue;
    }
    const parts = inside.split(/(<=|>=|<|>|=)/).map((one) => one.trim());
    const at = parts.findIndex((one) => MEASURED.test(one.toLowerCase()));
    if (at === -1) continue;
    const feature = parts[at].toLowerCase();
    // `20rem <= height` bounds it from below, and `height <= 20rem` from above.
    for (const [text, sign, below] of [
      [parts[at - 2], parts[at - 1], "<"],
      [parts[at + 2], parts[at + 1], ">"],
    ]) {
      if (text === undefined || sign === undefined) continue;
      const open = !sign.includes("=");
      if (sign === "=" || sign.startsWith(below)) add(feature, text, true, open);
      if (sign === "=" || !sign.startsWith(below)) add(feature, text, false, open);
    }
  }
  return out;
}

/**
 * Whether no value of one feature is inside every bound stated. `width >= 40rem` and `width < 40rem` share none.
 *
 * In one unit only: a `rem` is as wide as the reader's font says, so `641px` and `40rem` may meet.
 */
function boundsApart(conditions: readonly string[]): boolean {
  const bounds = conditions.flatMap(boundsStated);
  return bounds.some(
    (from) =>
      from.low &&
      bounds.some(
        (to) =>
          !to.low &&
          from.feature === to.feature &&
          from.unit === to.unit &&
          (from.value > to.value || (from.value === to.value && (from.open || to.open))),
      ),
  );
}

/**
 * The features that have ONE value at a time, so two values never match together — a list of what is
 * known rather than of what is not. A `min-` bound, `any-pointer`, `color-gamut` and a container's
 * `scrollable` all match several; a number is one length in many spellings, `640px` and `40rem`; and a
 * feature CSS adds tomorrow has to be read before it is trusted.
 */
const ONE_VALUE =
  /^(?:prefers-[a-z-]+|orientation|hover|any-hover|pointer|device-posture|forced-colors|inverted-colors|display-mode|scripting|update|scan|grid|overflow-block|overflow-inline|--.*)$/;

/** Features that may have several values at once, but for `none`, which says there is not one. */
const OR_NONE = /^(?:any-pointer|stuck|snapped|scrollable|scrolled)$/;

/** What a container has to be able to answer to be the one a query finds. */
const ASKED_SIZE = /\b(?:width|height|inline-size|block-size|aspect-ratio|orientation)\b/g;

/**
 * Conditions by what they ask about: `media`, or a container, its name and the features asked of it. A
 * query finds the nearest container that can answer ALL of it, so one about the width and one about the
 * width and the height may be about two boxes.
 */
function bySubject(conditions: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const written of conditions) {
    // `all and (…)` is every medium, so it says what `(…)` does.
    const condition = written.replace(/^@media (?:only )?all and /i, "@media ");
    const found = /^@(media|container)\b([^(]*)/i.exec(condition);
    if (found === null) continue;
    const query = condition.slice(found[1].length + 1).trim();
    // A `not` in front denies the whole of a media query, and a list or an `or` asks for less than its parts.
    if (/^not(?![\w-])/i.test(query) || /^@media (?:only )?all\b/i.test(condition) || isLoose(query)) continue;
    // A part that is a `not` or an `or` group says nothing here, and the ones beside it still hold.
    const plain = partsOf(query).filter((part) => !/,|(?<![\w-])(?:or|not)(?![\w-])/i.test(part));
    if (plain.length === 0) continue;
    const media = found[1].toLowerCase() === "media";
    const subject = media ? "media" : `container ${found[2].trim()} ${featuresAsked(condition)}`;
    const asked = `@${found[1]} ${plain.join(" and ")}`;
    const list = out.get(subject);
    if (list === undefined) out.set(subject, [asked]);
    else list.push(asked);
  }
  return out;
}

/**
 * What a query asks of a container. A shape takes both sizes to answer, so a box that answers
 * `orientation` answers `aspect-ratio` and a height too.
 *
 * Read past the container's name, and without what a style query says: `--width` is a name too.
 */
function featuresAsked(condition: string): string {
  const query = condition.toLowerCase();
  const sizes = new Set<string>(
    query
      .slice(query.indexOf("("))
      .replace(/--[^()]*/g, "")
      .match(ASKED_SIZE),
  );
  const asked = sizes.has("orientation") || sizes.has("aspect-ratio") ? ["size"] : [...sizes].sort();
  for (const kind of ["style", "scroll-state"]) if (query.includes(`${kind}(`)) asked.push(kind);
  return asked.join(" ");
}

/**
 * How strongly a rule's conditions override, as a number that sorts — the sheet's major order.
 *
 * **A narrower rule has to be emitted later.** `padding` under `@media (min-width: 40rem)` and
 * again under `@media (min-width: 64rem)` are both conditional and neither is a shorthand, so
 * without a width they rank the same, and the sheet falls back to the order the file happened to
 * write them in — which another file re-emitting one of the two then reverses. Measured in
 * Chromium: 280 of 750 load orders wrong.
 *
 * A breakpoint is a NUMBER, so this is what every atomic CSS framework does: order by the query
 * rather than by where it was written. The bands, ascending:
 *
 * | slot | what is in it |
 * |---|---|
 * | `0` | not conditional at all, so it is first |
 * | `1 … 3` | `prefers-reduced-motion`, then `prefers-color-scheme`, then the medium |
 * | `4 … 5003` | `max-width`, the narrowest last — which is desktop-first |
 * | `5004 … 10003` | `min-width`, the widest last — which is mobile-first |
 * | `10004 … 10007` | `@supports`, `orientation`, `prefers-contrast`, `forced-colors` |
 * | `10008` | a condition this table does not know |
 * | `10009 … 15008` | `max-height`, the shortest last |
 * | `15009 … 20008` | `min-height`, the tallest last |
 *
 * **`min-width` after `max-width`** when both match, which is the order the frameworks settled on.
 * A rule with BOTH is placed by its `min-width`: a band is narrower than the open range it starts
 * from, and no single number orders two bands that overlap only partly. One with a width and a height
 * is placed by the width, and a mode with either of them by the size.
 *
 * The order of the modes around the breakpoints is {@link MODES}. A width in a unit this cannot
 * resolve — `50ch`, a `calc()` — and a condition the table does not know land in one slot, where they
 * tie with each other. Two that tie and can both hold are refused, `override-out-of-order`.
 */
export function widthSlot(conditions: readonly string[] | undefined): number {
  if (conditions === undefined || conditions.length === 0) return 0;

  const width = boundsIn(conditions, "width");
  // Whole, since the digits are layer names and a point is none: `767.98px` once lost its rule.
  const clamp = (value: number) => Math.round(Math.min(Math.max(value, 0), WIDEST));
  if (width.min !== undefined) return WIDEST_MIN + clamp(width.min);
  if (width.max !== undefined) return NARROWEST_MAX + WIDEST - clamp(width.max);

  const height = boundsIn(conditions, "height");
  if (height.min !== undefined) return TALLEST_MIN + clamp(height.min);
  if (height.max !== undefined) return SHORTEST_MAX + WIDEST - clamp(height.max);

  const text = conditions.join(" ");
  // The strongest match wins, so `@supports … and (forced-colors)` is placed by the stronger half.
  for (let index = OVERRIDING_MODES.length - 1; index >= 0; index--) {
    if (OVERRIDING_MODES[index].test(text)) return AFTER_WIDTHS + index;
  }
  for (let index = MODES.length - 1; index >= 0; index--) {
    if (MODES[index].test(text)) return index + 1;
  }
  return UNKNOWN;
}
