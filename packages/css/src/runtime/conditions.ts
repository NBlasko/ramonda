/**
 * How strongly a rule's conditions override — one number, and the sheet's major order.
 *
 * **Its own module because the RUNTIME needs it too, and the runtime must not reach into the
 * compiler.** `flatten.ts` carries the whole shorthand table; importing it from `merge.ts` would put
 * that table on every page. And a second copy of this here would be the fault this repository keeps
 * finding: one rule, two answers, drifting apart the first time one of them is corrected.
 *
 * The compiler asks with a declaration's conditions. `compose` asks with the context half of a map
 * key, which is the same text run together — every function below matches over the joined string, so
 * both callers get the same answer without the key having to be parsed back into parts.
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

/**
 * Every width a condition states, as a `min` or a `max`, in both spellings CSS has for one.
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
 * `>` and `>=` land on the same width. They differ by the smallest length a browser can tell apart,
 * and the slot is a sort order rather than a measurement — two breakpoints that close a pixel apart
 * tie, which is honest, and the colon form already ties with itself the same way.
 */
function* widthsStated(condition: string): Generator<{ which: "min" | "max"; pixels: number }> {
  // The colon form, which may name the feature `min-width` or `max-width`.
  for (const [, which, text] of condition.matchAll(/\((min|max)-width\s*:([^)]*)\)/gi)) {
    const pixels = pixelsOf(text);
    if (pixels !== undefined) yield { which: which.toLowerCase() as "min" | "max", pixels };
  }

  // The range form. Only a group that holds a comparison, so an ordinary condition is skipped.
  // The text before the FIRST comparison holds none, so the two halves cannot both take a `<`; and the
  // spaces around each part are trimmed rather than matched, which was quadratic in a run of them.
  for (const [, inside] of condition.matchAll(/\(([^()<>]*[<>][^()]*)\)/g)) {
    const parts = inside.split(/(<=|>=|<|>)/).map((one) => one.trim());
    const at = parts.findIndex((one) => one.trim().toLowerCase() === "width");
    // `height`, `aspect-ratio`, `resolution` — a comparison, and not one about width.
    if (at === -1) continue;

    for (const [value, operator, side] of [
      [parts[at - 2], parts[at - 1], "before"],
      [parts[at + 2], parts[at + 1], "after"],
    ] as const) {
      if (value === undefined || operator === undefined) continue;
      const pixels = pixelsOf(value);
      if (pixels === undefined) continue;
      // `40rem <= width` bounds width from BELOW; `width <= 40rem` bounds it from above.
      const lower = side === "before" ? operator.startsWith("<") : operator.startsWith(">");
      yield { which: lower ? "min" : "max", pixels };
    }
  }
}

/**
 * The widest `min-width` and the narrowest `max-width` across every condition around a rule — the
 * most restrictive of each, since a rule under two conditions applies only where both hold.
 *
 * A width in a unit this cannot resolve is simply not one of them, which leaves the rule with the
 * modes: no number, nothing to compare.
 */
function widthsIn(conditions: readonly string[]): { min?: number; max?: number } {
  let min: number | undefined;
  let max: number | undefined;

  for (const condition of conditions) {
    for (const { which, pixels } of widthsStated(condition)) {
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
 * | `10008` | a condition with no width this table knows |
 *
 * **`min-width` after `max-width`** when both match, which is the order the frameworks settled on.
 * A rule with BOTH is placed by its `min-width`: a band is narrower than the open range it starts
 * from, and no single number orders two bands that overlap only partly.
 *
 * The order of the modes around the breakpoints is {@link MODES}. A width in a unit this cannot
 * resolve — `50ch`, a `calc()` — and a condition the table does not know both land in the last
 * slot, where they tie with each other. Two of THOSE against each other is what is still open; see
 * *Still open* in `DESIGN.md`.
 */
/**
 * Whether two sets of conditions can BOTH hold for one element.
 *
 * Asked where two rules tie in the bands below: a tie is settled by the sheet's position, which is
 * the order the build happened to meet them, and that is what the bands exist to stop. Where only
 * one of the two can ever apply the tie has never mattered and must stay silent — a colour scheme,
 * an orientation and a medium are most of what anybody writes.
 *
 * Exclusive means the same media FEATURE stated with different values (`prefers-color-scheme: dark`
 * against `light`), or two different media TYPES (`print` against `screen`). Everything else may
 * hold at once, `@supports` above all: it asks what the browser CAN do, not what is true now, so
 * two of them are almost always both true.
 *
 * Conservative on purpose. Saying two conditions exclude each other when they do not would leave a
 * page whose appearance depends on which file the build read first — the fault this answers.
 */
export function exclusive(
  a: readonly string[],
  b: readonly string[],
  /** The only features whose two values are taken to exclude each other. All of them, when left out. */
  among?: RegExp,
): boolean {
  const one = a.join(" ");
  const other = b.join(" ");
  // `@supports` asks about capability, so two of them hold together however they are written.
  if (/@supports\b/.test(one) || /@supports\b/.test(other)) return false;

  const typeOf = (text: string) => /@media[^(]*\b(print|screen|speech|all)\b/.exec(text)?.[1];
  const first = typeOf(one);
  const second = typeOf(other);
  if (first !== undefined && second !== undefined && first !== second) return true;

  const featuresOf = (text: string) =>
    new Map(
      // The value is trimmed below, not by spaces in the pattern: two runs of `\s` around `[^)]+` share
      // every space, and a pair that never closed was quadratic in them.
      [...text.matchAll(/\(\s*([a-z-]+)\s*:([^)]+)\)/gi)].map(([, name, value]) => [
        name.toLowerCase(),
        name.startsWith("--") ? value.trim() : value.trim().toLowerCase(),
      ]),
    );
  // CSS reads a keyword in any case, and the value of a custom property as it is written.
  const mine = featuresOf(one);
  const theirs = featuresOf(other);
  for (const [name, value] of mine) {
    const against = theirs.get(name);
    if (against !== undefined && against !== value && among?.test(name) !== false) return true;
  }
  return false;
}

/**
 * Whether two sets of conditions can never hold together, asked where a wrong *yes* hides a fault.
 *
 * {@link exclusive} calls `min-width: 40rem` and `min-width: 20rem` exclusive, being one feature with
 * two values, and a wide screen is under both. So only a feature with {@link ONE_VALUE} is asked
 * that question, and a {@link MEASURED} one is answered by its number: a `min-` above the other's `max-`.
 *
 * Like is compared with like: the viewport with the viewport, a container with the one of its name.
 * A condition with a comma, an `or` or a `not` holds in more places than its text names, and says
 * nothing here, but for a `not` beside the very thing it denies — see {@link denies}.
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
      (query[index] === "," || /^\bor\b/i.test(query.slice(Math.max(index - 1, 0), index + 3).trim()))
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

interface Bound {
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
function boundsStated(condition: string): Bound[] {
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
  /^(?:prefers-[a-z-]+|orientation|hover|pointer|forced-colors|inverted-colors|display-mode|scripting|update|scan|grid|overflow-block|overflow-inline|--.*)$/;

/** What a container has to be able to answer to be the one a query finds. */
const ASKED = /\b(?:width|height|inline-size|block-size|aspect-ratio|orientation|style|scroll-state)\b/gi;

/**
 * Conditions by what they ask about: `media`, or a container, its name and the features asked of it. A
 * query finds the nearest container that can answer ALL of it, so one about the width and one about the
 * width and the height may be about two boxes.
 */
function bySubject(conditions: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const condition of conditions) {
    const found = /^@(media|container)\b([^(]*)/i.exec(condition);
    if (found === null || /,|\b(?:or|not|all)\b/i.test(condition)) continue;
    const media = found[1].toLowerCase() === "media";
    const subject = media ? "media" : `container ${found[2].trim()} ${featuresAsked(condition)}`;
    const list = out.get(subject);
    if (list === undefined) out.set(subject, [condition]);
    else list.push(condition);
  }
  return out;
}

function featuresAsked(condition: string): string {
  return [...new Set(condition.toLowerCase().match(ASKED))].sort().join(" ");
}

export function widthSlot(conditions: readonly string[] | undefined): number {
  if (conditions === undefined || conditions.length === 0) return 0;

  const { min, max } = widthsIn(conditions);
  // Whole, since the digits are layer names and a point is none: `767.98px` once lost its rule.
  const clamp = (value: number) => Math.round(Math.min(Math.max(value, 0), WIDEST));
  if (min !== undefined) return WIDEST_MIN + clamp(min);
  if (max !== undefined) return NARROWEST_MAX + WIDEST - clamp(max);

  const text = conditions.join(" ");
  // The strongest match wins, so `@supports … and (forced-colors)` is placed by the stronger half.
  for (let index = OVERRIDING_MODES.length - 1; index >= 0; index--) {
    if (OVERRIDING_MODES[index].test(text)) return AFTER_WIDTHS + index;
  }
  for (let index = MODES.length - 1; index >= 0; index--) {
    if (MODES[index].test(text)) return index + 1;
  }
  return AFTER_WIDTHS + OVERRIDING_MODES.length;
}
