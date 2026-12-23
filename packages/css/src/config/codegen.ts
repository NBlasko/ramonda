import { expressionFor, nameFor } from "../compiler/dollar";
import { ARITY, KEYWORDS, PRIMITIVE, SHORTHANDS } from "../compiler/keywords.generated";
import { ConfigError, type PropertyRules } from "./config";
import { SYNTAX, type Kind, type TokenDeclaration, isTokenDeclaration } from "./declared";
import { COLOUR_REFERENCES } from "./colourReferences";

/**
 * What a project's declared variables become: a stylesheet, and a module to write them with.
 *
 * ## Two outputs from one declaration, which is the point
 *
 * `DESIGN.md` settles that the config is the SOURCE and the CSS is output — a project does not write
 * `:root` at all. That is what makes the fallback one value used twice rather than a second copy of
 * a number kept in step by hand: the same declaration becomes the rule that sets the variable and
 * the fallback every use carries.
 *
 * - **The stylesheet** sets each variable and registers it with `@property`, so a wrong value that
 *   arrives at runtime — from a server, from somebody's own CSS — is refused by the browser. Types
 *   cannot reach that, and it is free here because the kind is already written.
 * - **The module** is `$`, the object a block and ordinary TypeScript both reach a variable through.
 *
 * ## What is NOT here
 *
 * Themes. A variable may be set by a media query, an ancestor, a tenant's values from a server, or
 * code this never sees, and modelling any of that was tried and dropped — the reasons are in
 * `DESIGN.md`. The names are readable precisely so overriding is ordinary CSS.
 */

/** One variable, once its path is known. */
export interface Named {
  /** The path it was declared at, `color.primary.main`, for a message that points at the config. */
  readonly path: string;
  /** The custom property, `--color-primary-main`. */
  readonly name: `--${string}`;
  readonly kind: Kind;
  /**
   * The initial — what `:root` sets and what `@property` registers. Absent on a package's NEED: the
   * app that uses the package sets it, and a package's codegen writes no stylesheet.
   */
  readonly value?: string | number;
  /** A package's need: the app sets it, and the package reads it and never sets it. */
  readonly needed?: true;
  /**
   * Every value it may take, or `"any"`, or nothing when it never changes.
   *
   * This is what the TYPE carries, and `value` is what the stylesheet carries. They are two fields
   * because of themes: a variable a theme moves between two colours has one initial and two
   * possible values, and a type claiming only the first is claiming something the browser will not
   * use.
   */
  readonly range?: readonly (string | number)[] | "any";
}

/** A group of declared variables, as the config holds them. */
export type Declarations = { readonly [name: string]: unknown };

/**
 * The groups at the top of `tokens`, each named the way a block reads it — `$color`.
 *
 * The `$` is part of the config key so that one spelling holds in all three places: the config, a
 * block's `$color.primary.main`, and the `$color` code imports. It is not part of the custom
 * property — `--color-primary-main` — the way CSS declares `--x` and reads it as `var(--x)`.
 */
export type Groups<Leaf extends TokenDeclaration = TokenDeclaration> = {
  readonly [group: `$${string}`]: TokenGroup<Leaf>;
};

/** An app's token: it has a value, and is never a need. */
export type AppToken = TokenDeclaration & { readonly needed?: never };

/** A package's need: a name and a kind, set by the app. See `kind` with a list. */
export type NeededToken = TokenDeclaration & { readonly needed: true };

/**
 * What a group's value must be: what `kind( … )` makes — a token, or a group of them.
 *
 * A plain object declares NOTHING: measured, `$color: { accent: "#10b981" }` loaded, wrote an empty
 * sheet, and the first `$color.accent` was told the project declares no tokens. The kind is what
 * makes a value a token, so without it there is no token to have.
 */
export type TokenGroup<Leaf extends TokenDeclaration = TokenDeclaration> =
  | Leaf
  | { readonly [name: string]: TokenGroup<Leaf> };

/**
 * A `ConfigError`, because the fault is in the author's `ramonda.css.ts` and not in this package.
 *
 * A raw `Error` reaches a person as a Node crash — a `file:///…/dist/chunk-….js` line, a caret and
 * a stack — around a sentence that was right. No assertion on exit status or wording can tell the
 * two apart: a crash exits 1 and prints its message too.
 */
function refuse(message: string, path?: string): never {
  throw new ConfigError(path === undefined ? message : `${path} ${message}`);
}

/**
 * Every declared variable, flattened, in the order the config declares them.
 *
 * **Declaration order rather than sorted**, because the stylesheet is something people read: a
 * palette written together stays together. Nothing depends on the order — these are distinct names
 * on one element, so no two of them can be in the cascade's way.
 */
export function namesIn(declarations: Declarations): readonly Named[] {
  const found: Named[] = [];

  const walk = (group: Declarations, trail: readonly string[]): void => {
    for (const [segment, one] of Object.entries(group)) {
      // A group's `$` is how it is spelled, not part of its path — see `Groups`.
      const here = [...trail, trail.length === 0 ? segment.replace(/^\$/, "") : segment];

      if (isTokenDeclaration(one)) {
        found.push({
          path: here.join("."),
          name: nameFor(here.join(".")),
          kind: one.kind,
          ...(one.value === undefined ? {} : { value: one.value }),
          ...("needed" in one && one.needed === true ? { needed: true as const } : {}),
          ...(one.range === undefined ? {} : { range: one.range }),
        });
        continue;
      }

      if (typeof one === "object" && one !== null) {
        walk(one as Declarations, here);
      }
    }
  };

  walk(declarations, []);
  return found;
}

/**
 * Two paths spelling one custom property, which the config cannot see happening.
 *
 * `{ "a-b": { c } }` and `{ a: { "b-c" } }` both reach `--a-b-c`, because the separator between
 * levels is a character a name may also hold. Left alone the second would overwrite the first in the
 * stylesheet, and `$` would offer two paths to one variable with nothing said anywhere.
 *
 * **Separate from {@link namesIn} on purpose.** The CHECKER asks that function what a project
 * declares, once per block, and a collision is not a per-block fault — it is one fault about the
 * config, and it belongs to whoever writes the files. So the walk answers and this decides.
 */
export function verifyNames(named: readonly Named[], path?: string): void {
  const claimed = new Map<string, string>();

  for (const one of named) {
    /**
     * A segment outside what a `$` path can reach — refused, because the stylesheet takes anything.
     *
     * Measured: a name of `b*c` became `--a-b*c: 8px;`, which is not a custom property name, and a
     * name with a quote the same. The module still parsed, so nothing anywhere said a word.
     *
     * The permitted set is not invented here. The editor's grammar matches a `$` path as
     * `(?:\.[A-Za-z0-9_-]*)+`, so a segment outside it is a token `$` can never reach.
     */
    /**
     * A GROUP is a TypeScript name as well as a CSS one — `$color` is what the module exports and
     * what a block writes — so it is an identifier: no `-`, and no digit first.
     */
    const group = one.path.split(".")[0];
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(group)) {
      refuse(
        `\`$${group}\` cannot name a group of tokens.\n\n        A group is written \`$${group}.…\` in a block and ` +
          `exported as \`$${group}\` for code,\n        so it is a letter or \`_\` and then letters, digits and \`_\`.`,
        path,
      );
    }

    for (const segment of one.path.split(".")) {
      if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
        refuse(
          `\`${segment}\` cannot be part of a token's name.\n\n` +
            `        A name holds letters, digits, \`-\` and \`_\` — that is what \`$group.\u2026\` can ` +
            `reach, and\n        what a custom property may be called. Declared at \`${one.path}\`.`,
          path,
        );
      }
    }

    /**
     * And a VALUE that would end the declaration or leave the rule.
     *
     * The stylesheet is `:root { --name: value; }` and these are its punctuation, so a value holding
     * one does not mean what it says:
     *
     *     `a;b`   ->  `--a-b: a;b;`   the `;` ends it, `b;` is left over as a broken declaration
     *     `a}b`   ->  `--a-b: a}b;`   the `}` CLOSES `:root`, and everything after escapes the rule
     *     a newline   ->  the value is cut in half
     *
     * The second is the one that decides: the rest of a project's variables land outside the rule
     * that was meant to carry them, and the page renders without any of them.
     */
    // A need has no value to check; its NAME still takes part in the collision check below.
    if (one.value !== undefined) {
      const value = String(one.value);
      const broken = /[;{}]/.exec(value) ?? /[\r\n]/.exec(value);
      if (broken !== null) {
        const said = broken[0] === "\n" || broken[0] === "\r" ? "a line break" : `\`${broken[0]}\``;
        refuse(
          `\`${one.path}\` has a value holding ${said}, which cannot go in a stylesheet.\n\n` +
            `        A token is written as \`--name: value;\` inside \`:root\`, so a \`;\`, a brace ` +
            `or a\n        line break ends the declaration or leaves the rule. The value was ` +
            `\`${value.replace(/[\r\n]/g, "\u23ce").slice(0, 40)}\`.`,
          path,
        );
      }
    }

    const already = claimed.get(one.name);
    if (already !== undefined) {
      refuse(
        `two tokens spell one custom property.\n\n` +
          `        \`${already}\` and \`${one.path}\` both become \`${one.name}\`.\n\n` +
          `        A level is joined to the next with a dash, and a name may hold one too, so\n` +
          `        two paths can meet. Rename either.`,
        path,
      );
    }
    claimed.set(one.name, one.path);
  }
}

/**
 * The `@property` rule for one variable, or nothing when registering would say nothing.
 *
 * **`inherits: true`, and that is not a preference.** An unregistered custom property inherits, so
 * a registration saying `false` would quietly change how every existing use behaves — a variable
 * set on `:root` would stop reaching the elements reading it. The registration exists to add a
 * guarantee, not to alter the cascade.
 *
 * **`any` is registered too.** `*` accepts every token sequence, so the rule refuses nothing — but
 * refusing is not the only thing a registration does: `initial-value` is what makes the name
 * resolve when NOTHING sets it. Measured, `syntax: "*"` with an initial value, never set, reads
 * that value; without one it reads `""`.
 *
 * ## What registering changes besides refusing, measured in Chrome
 *
 * A registered variable's COMPUTED value is normalised, where an unregistered one reads back
 * verbatim:
 *
 *     registered   `--x: #10b981`   reads  "rgb(16, 185, 129)"
 *     unregistered `--x: #10b981`   reads  "#10b981"
 *     registered   `--x: 2rem`      reads  "32px"
 *
 * That is usually what a reader wants — a resolved value rather than a token — but it means `read`
 * cannot promise to hand back the literal that was written, and a length comes back absolutised
 * against the element it was read on.
 *
 * And the refusal is real, including the case a type cannot express: `<integer>` given `1.5` falls
 * to its initial value, measured.
 */
function registration(one: Named): string {
  return (
    `@property ${one.name} {\n` +
    `  syntax: "${SYNTAX[one.kind]}";\n` +
    `  inherits: true;\n` +
    `  initial-value: ${lightHalf(String(one.value))};\n` +
    `}`
  );
}

/**
 * A value with every `light-dark(light, dark)` in it replaced by its light half — for the
 * registration's `initial-value`, and only there.
 *
 * Vite 8 minifies CSS with lightningcss, which lowers `light-dark()` into
 * `var(--lightningcss-light, …) var(--lightningcss-dark, …)` wherever it appears. An `initial-value`
 * holding a `var()` is not computationally independent, so the browser drops the whole `@property`
 * rule — measured: every such token unregistered on a Vite 8 build in Chromium, Firefox and WebKit,
 * and registered on the same project built with Vite 7. The light half is what all three engines
 * resolve the pair to as an initial value in both schemes, so nothing a reader sees changes; the
 * `:root` value keeps the pair, and that is what follows the scheme.
 *
 * Read by hand rather than with a pattern, because a pair can nest inside another call — or inside
 * its own light half — and the commas that matter are the ones at its own depth.
 */
function lightHalf(value: string): string {
  const at = value.toLowerCase().indexOf("light-dark(");
  if (at === -1) return value;
  const open = at + "light-dark(".length;
  let depth = 0;
  let comma = -1;
  for (let index = open; index < value.length; index++) {
    const char = value[index];
    if (char === "(") depth++;
    else if (char === ")") {
      if (depth === 0) {
        // Not a pair this can read — leave it as written rather than guess at it.
        if (comma === -1) return value;
        const light = value.slice(open, comma).trim();
        return lightHalf(value.slice(0, at) + light + value.slice(index + 1));
      }
      depth--;
    } else if (char === "," && depth === 0 && comma === -1) comma = index;
  }
  return value;
}

/**
 * What a variable may BE, as a type — its range when it declared one, its value when it did not.
 *
 * `"any"` becomes the kind's own value type, which is what "it changes and we do not pin it" means:
 * a tenant's colour from a server is a colour and nothing narrower can be said about it.
 */
function rangeOf(one: Named): string {
  /**
   * A bare declaration is MARKED, because it means the variable never changes.
   *
   * The range and the initial coincide here by design — a variable that named one value has a range
   * of one value — so the type was already right and `toStyle` already refused to set it. What it
   * said was `not assignable to type 'never'`, which a person who wrote `16px` meaning *the default*
   * cannot act on. The mark is what lets the refusal name the fix. See `Fixed` in `token.ts`.
   *
   * `range: ["16px"]` is NOT marked and must not be: a range that holds one value is a range, and
   * setting the variable to that value is a thing the project said it may do.
   */
  // A need is read and never set: fixed, as any value of its kind — the app decides which.
  if (one.needed === true) return `SetByTheApp<ValueByKind[${JSON.stringify(one.kind)}]>`;
  if (one.range === undefined) return `Fixed<${JSON.stringify(one.value)}>`;
  if (one.range === "any") return `ValueByKind[${JSON.stringify(one.kind)}]`;
  return one.range.map((each) => JSON.stringify(each)).join(" | ");
}

/**
 * What a hover on a variable says — the four things its type does not.
 *
 * The type is `Token<"color", Fixed<"#00b37e">>`, which names the kind and the start but not the
 * custom property the browser sees, and says "fixed" only to someone who knows what `Fixed` means.
 * The style panel shows `--color-accent-quiet`, and this is what connects it to
 * `$color.accent.quiet`.
 *
 * A value is the author's own text, so a `*\/` in it would end the comment and turn the rest of the
 * module into code; it is written so it cannot.
 */
function docFor(one: Named, indent: string): string {
  const quoted = (value: string | number) => `\`${String(value).replaceAll("*/", "*\\/")}\``;
  const may =
    one.needed === true
      ? "Read here, and never set: it is the app's."
      : one.range === undefined
        ? "Fixed: declared without a `range`, so nothing may set it."
        : one.range === "any"
          ? `May be any \`${one.kind}\`.`
          : `May be ${one.range.map(quoted).join(", ")}.`;
  return (
    `${indent}/**\n` +
    `${indent} * \`$${one.path}\` — a \`${one.kind}\`, written to CSS as \`var(${one.name})\`.\n` +
    `${indent} *\n` +
    `${indent} * ${one.value === undefined ? "Set by the app that uses this package, which declares it." : `Starts as ${quoted(one.value)}.`} ${may}\n` +
    `${indent} */`
  );
}

/** The TypeScript identifier-safe spelling of a path segment, for the emitted object. */
function key(segment: string): string {
  return JSON.stringify(segment);
}

/** The emitted module's shape, nested the way the config was written. */
function moduleTree(named: readonly Named[]): string {
  // No prototype, so a group or token called `constructor` or `valueOf` is a key like any other: `??=`
  // on an inherited one assigned nothing, and wrote the token onto `Object` itself (review round 2).
  const root: Record<string, unknown> = Object.create(null);
  /**
   * A token is told from a group by being one of these, never by holding a `name` key: a group may
   * hold a token CALLED `name` — `font.name` — and was written as a token, `var([object Object])`.
   */
  const tokens = new Set<unknown>(named);
  const isToken = (next: unknown): next is Named => tokens.has(next);

  for (const one of named) {
    const segments = one.path.split(".");
    let here = root;
    for (const segment of segments.slice(0, -1)) {
      here[segment] ??= Object.create(null);
      here = here[segment] as Record<string, unknown>;
    }
    here[segments[segments.length - 1]] = one;
  }

  const write = (node: Record<string, unknown>, indent: string): string => {
    const lines = Object.entries(node).map(([segment, next]) => {
      if (isToken(next)) {
        const one = next as Named;
        const token = `Token<${JSON.stringify(one.kind)}, ${rangeOf(one)}>`;
        return `${docFor(one, `${indent}  `)}\n${indent}  ${key(segment)}: ${JSON.stringify(`var(${one.name})`)} as ${token},`;
      }
      return `${indent}  ${key(segment)}: Object.freeze({\n${write(next as Record<string, unknown>, `${indent}  `)}\n${indent}  }),`;
    });
    return lines.join("\n");
  };

  /**
   * **Frozen at every level, and `as const` is not enough.**
   *
   * `as const` makes TypeScript refuse `$color.accent.main = "…"`, which catches every reasonable
   * way somebody could do it. A cast walks past that — and this repository's own rule is to prove it
   * statically AND stop it anyway, because a type is not a defence.
   *
   * Mutating `$` would be the worst kind of change: the value is written into the stylesheet at build
   * time, so assigning to it changes what one module reads and nothing else, and the page keeps the
   * old value. The way to change a variable is `toStyle`, where the new value is checked against the
   * kind and lands on an element.
   */
  /**
   * One EXPORT per group — `$color`, `$space` — so a variable is spelled the same in code as in a
   * block, `$color.primary.main`, and a file imports only the groups it reads.
   */
  return Object.entries(root)
    .map(([group, next]) => {
      const value = isToken(next)
        ? `${JSON.stringify(`var(${(next as Named).name})`)} as Token<${JSON.stringify((next as Named).kind)}, ${rangeOf(next as Named)}>`
        : `Object.freeze({\n${write(next as Record<string, unknown>, "")}\n})`;
      const doc = isToken(next)
        ? docFor(next as Named, "")
        : `/** The \`${group}\` tokens, as a block writes them: \`$${group}.…\`. */`;
      return `${doc}\nexport const $${group} = ${value};\n`;
    })
    .join("\n");
}

/** What one run of codegen produces. Empty strings when a project declares nothing. */
export interface Generated {
  /** `:root`, and one `@property` per variable that can be registered. */
  readonly css: string;
  /** The module — one export per group and the project's types — for its own compiler to read. */
  readonly module: string;
}

/**
 * A NAME for what one property accepts here, so a value made outside a block can be annotated.
 *
 * ```ts
 * const gap: Value<"padding-left"> = "8px";
 * <div css={@@( padding-left: {gap}; )}>…</div>
 * ```
 *
 * Ninety-six properties say what they take, so a value reaching one through a hole has to say what
 * it is — and assembling `CssDimension<CssLengthUnit | "%">` by hand to do it is both awkward and
 * wrong to ask, since the answer is already written down one place away.
 *
 * **It is emitted HERE rather than exported from the package, and that is the whole reason it
 * exists.** Today it points at the shipped type. When a project can narrow a property itself — an
 * arity, a unit list — that narrowing will be this module's own, and `Value<"padding-left">` will
 * mean the project's answer with no annotation anywhere needing to change. Writing
 * `CssProperties["padding-left"]` at each site would mean editing every one of them.
 */
/**
 * What each primitive becomes as a type here, and which declared-variable kinds its slot accepts.
 *
 * CSS says which primitive a property takes — that is `PRIMITIVE`, shipped. This is the other half,
 * and it lives with codegen because it is a decision of ours rather than a fact about CSS, and
 * because the config is what will narrow it further.
 *
 * **`integer` cannot refuse a fraction and is here anyway.** Measured, neither `number` nor
 * `` `${number}` `` refuses `1.5`; what it CAN do is accept a variable declared as an integer and
 * refuse one declared as a colour. The fraction stays the checker's sentence and the browser's
 * `@property` refuses it at run time.
 *
 * `length-percentage` accepts three kinds, because a length and a percentage are each one.
 */
export const NARROW: Readonly<
  Record<string, { readonly value: string; readonly kinds: readonly Kind[]; readonly said: string }>
> = {
  angle: { value: "CssDimension<CssAngleUnit>", kinds: ["angle"], said: "an angle" },
  color: { value: "CssColor", kinds: ["color"], said: "a colour" },
  integer: {
    value: "number | `${number}` | `${string}(${string})`",
    kinds: ["integer", "number"],
    said: "a whole number",
  },
  length: { value: "CssDimension<CssLengthUnit>", kinds: ["length"], said: "a length" },
  "length-percentage": {
    value: 'CssDimension<CssLengthUnit | "%">',
    kinds: ["length", "length-percentage", "percentage"],
    said: "a length or a percentage",
  },
  number: { value: "number | `${number}` | `${string}(${string})`", kinds: ["number", "integer"], said: "a number" },
  percentage: { value: 'CssDimension<"%">', kinds: ["percentage"], said: "a percentage" },
  resolution: { value: "CssDimension<CssResolutionUnit>", kinds: ["resolution"], said: "a resolution" },
  time: { value: "CssDimension<CssTimeUnit>", kinds: ["time"], said: "a time" },
};

/** The colour keywords, so a colour property does not list all 192 of them beside `CssColor`. */
const COLOURS = new Set((KEYWORDS.color ?? "").split(" ").filter(Boolean));

/**
 * The property map this project's blocks are checked against.
 *
 * **`Omit` rather than writing all 828 out, and that was measured both ways.** Written out costs +5
 * instantiations against +2,400 for `Omit` — but a doc comment does not survive being written out by
 * something that does not have it, and `Omit` PASSES THE DOCUMENTATION THROUGH for every property it
 * does not touch. Measured: through `Omit`, an untouched property keeps its hover text and an
 * overridden one loses it. So 732 keep theirs, the 96 narrowed here are given a sentence saying what
 * they now take, and the cost is paid once per program.
 */
/**
 * One property's rule with every key readable, which the config's own type deliberately is not.
 *
 * `PropertyRule<P>` hides `shorthand` on a longhand and `arity` where there is no count, so a
 * person writing a config cannot spell a key that means nothing. Reading them back is the other
 * direction: here every key may or may not be there, and this is what says so once rather than at
 * each access.
 */
interface AnyRule {
  readonly shorthand?: boolean;
  readonly arity?: number;
  readonly units?: readonly string[];
  readonly values?: readonly (string | number)[];
  readonly hardcoded?: boolean;
}

/**
 * Every kind a property's value can BE, for matching a `"<kind>"` selector.
 *
 * The same table the narrowing uses, so a selector reaches exactly the properties the types can
 * narrow. `"<length>"` therefore reaches `padding-left`, whose grammar is `<length-percentage>`: a
 * project saying *lengths* means lengths, and `NARROW` already writes down that a length-percentage
 * is one.
 */
export function kindsOf(property: string): readonly string[] {
  return NARROW[PRIMITIVE[property] ?? ""]?.kinds ?? [];
}

/**
 * What a project said about ONE property, with the three selectors merged in order.
 *
 *     "*"              every property
 *     "<length>"       every property whose value is that kind
 *     "padding-left"   that property
 *
 * **Each binds more tightly than the one before**, which is the shape CSS itself has and the reason
 * the selectors are spelled this way. Merged key by key rather than replaced, so a kind can say
 * `hardcoded` while the property beneath it says `values` and both apply — and so two shared
 * configs still combine, which is what design C was chosen for.
 *
 * A property matching SEVERAL kind selectors takes them in the order CSS's own names sort, which is
 * only reachable by naming two kinds one property has — `<length>` and `<length-percentage>` both
 * reach `padding-left`. Sorted rather than left to object order so the answer does not depend on
 * which line somebody typed first.
 */
export function ruleFor(rules: PropertyRules | undefined, property: string): AnyRule {
  if (rules === undefined) return {};

  const sweep = (rules["*"] ?? {}) as AnyRule;
  const byKind = kindsOf(property)
    .map((kind) => `<${kind}>`)
    .sort()
    .map((selector) => (rules[selector as keyof PropertyRules] ?? {}) as AnyRule);
  const own = (rules[property as keyof PropertyRules] ?? {}) as AnyRule;

  return Object.assign({}, sweep, ...byKind, own) as AnyRule;
}

/**
 * Whether a value of ONE kind may be written out on this property — `hardcoded` asked of the value,
 * not of the property.
 *
 * A property can take two kinds: `width` is a length or a percentage, and `"<percentage>": {
 * hardcoded: true }` sorted after `<length>` used to free the property whole, `12px` included —
 * measured on a scaffolded project. So a LENGTH is not asked of `<percentage>`. A percentage is still
 * asked of `<length>`, which reached it before this existed and which a project may be relying on,
 * and the narrower `<percentage>` binds after it. The sweep first and the property's own name last,
 * as in {@link ruleFor}.
 */
export function hardcodedFor(
  rules: PropertyRules | undefined,
  property: string,
  valueKind: string,
): boolean | undefined {
  return hardcodedDecision(rules, property, valueKind)?.value as boolean | undefined;
}

/**
 * {@link hardcodedFor}'s answer with the selector that gave it — what `explain` prints, so the rule,
 * the type and the explanation read one walk rather than three.
 */
function hardcodedDecision(rules: PropertyRules | undefined, property: string, valueKind: string): Setting | undefined {
  if (rules === undefined) return undefined;
  const asked = kindsOf(property).filter((kind) => !(valueKind === "length" && kind === "percentage"));
  let decided: Setting | undefined;
  for (const selector of ["*", ...[...asked].sort().map((kind) => `<${kind}>`), property]) {
    const said = (rules[selector as keyof PropertyRules] as AnyRule | undefined)?.hardcoded;
    if (said === undefined) continue;
    decided = {
      name: "hardcoded",
      value: said,
      from: selector,
      ...(decided === undefined ? {} : { overriding: decided.from }),
    };
  }
  return decided;
}

/** One setting that applies to a property, and the selector that decided it. */
export interface Setting {
  readonly name: string;
  readonly value: unknown;
  /** The selector it came from: `"*"`, a `"<kind>"`, or the property's own name. */
  readonly from: string;
  /** The selector it overrode, when a looser one had also said something. */
  readonly overriding?: string;
  /**
   * The kind of VALUE it is about, when the property takes two and the project answered them
   * differently — `hardcoded` on `width`, for a length and for a percentage. See {@link hardcodedFor}.
   */
  readonly of?: string;
}

export interface Explained {
  readonly property: string;
  /** Whether CSS has a property by this name at all. */
  readonly known: boolean;
  /** What its value IS, when CSS classifies it — what a `"<kind>"` selector matches on. */
  readonly kind: string | undefined;
  /** Every setting that applies, in the order the selectors bind. */
  readonly settings: readonly Setting[];
}

/**
 * What a project said about ONE property, with the selector that decided each setting.
 *
 * The config is keyed by three things and each binds more tightly than the one before, so knowing
 * what applies to `border-radius` means reading three entries and holding CSS's own classification
 * in your head. This is what `ramonda-css explain` prints instead.
 *
 * **It walks the same selectors as {@link ruleFor}, in the same order, and must not become a second
 * opinion.** An explanation that agreed with what is enforced by accident would be worse than none,
 * because it would be believed. `explain.test.ts` asserts that what this reports, flattened, IS
 * `ruleFor`'s answer — over every property CSS classifies, since drift would appear in whichever
 * one nobody thought to check.
 */
export function explain(rules: PropertyRules | undefined, property: string): Explained {
  const kind = PRIMITIVE[property];
  const known = kind !== undefined || property in SHORTHANDS || KEYWORDS[property] !== undefined;

  const selectors = [
    "*",
    ...kindsOf(property)
      .map((one) => `<${one}>`)
      .sort(),
    property,
  ];

  /** By name, so a tighter selector replaces a looser one and keeps what it replaced. */
  const found = new Map<string, Setting>();
  for (const selector of selectors) {
    const said = (rules?.[selector as keyof PropertyRules] ?? {}) as Record<string, unknown>;
    for (const [name, value] of Object.entries(said)) {
      if (value === undefined) continue;
      const before = found.get(name);
      found.set(name, { name, value, from: selector, ...(before === undefined ? {} : { overriding: before.from }) });
    }
  }

  /**
   * `hardcoded` is asked of each value's own kind, so where a length and a percentage get different
   * answers one row would be wrong for one of them. Two rows then, each from the walk the rule uses.
   */
  if (kind === "length-percentage") {
    const length = hardcodedDecision(rules, property, "length");
    const percentage = hardcodedDecision(rules, property, "percentage");
    if (length !== undefined && percentage !== undefined && length.value !== percentage.value) {
      found.delete("hardcoded");
      return {
        property,
        known,
        kind,
        settings: [...found.values(), { ...length, of: "length" }, { ...percentage, of: "percentage" }],
      };
    }
  }

  return { property, known, kind, settings: [...found.values()] };
}

/**
 * The kinds this project takes only from its tokens, for the RULE — which reads composite
 * properties no type describes.
 *
 * A kind selector is the only place this can come from: `border-left: 4px solid red` has no kind of
 * its own, so nothing about that property says a colour inside it was hardcoded. What the rule then
 * owns is the value; what exempts a property is its own `hardcoded: true`, asked separately.
 */
export function tokensOnlyKinds(rules: PropertyRules | undefined): readonly string[] {
  if (rules === undefined) return [];

  const kinds: string[] = [];
  for (const [key, rule] of Object.entries(rules)) {
    const kind = /^<(.+)>$/.exec(key);
    if (kind !== null && (rule as AnyRule).hardcoded === false) kinds.push(kind[1]);
  }
  return kinds;
}

/**
 * A dimension type carrying the project's units, or the shipped one when it said nothing.
 *
 * `units: ["px"]` turns `CssDimension<CssLengthUnit>` into `CssDimension<"px">` — the parameter is
 * already there for exactly this, which is why narrowing units costs nothing to express.
 */
function withUnits(value: string, units: readonly string[] | undefined): string {
  if (units === undefined || units.length === 0 || !value.startsWith("CssDimension<")) return value;
  return `CssDimension<${units.map((one) => JSON.stringify(one)).join(" | ")}>`;
}

/**
 * Which declared-variable kinds fit a property, for one the project gave a closed list.
 *
 * The same table the narrowing uses. A property CSS cannot classify has no answer here, and a
 * variable cannot be checked into it — which is right: nothing knows what kind belongs there.
 */
function kindsFor(property: string): string | undefined {
  const narrow = NARROW[PRIMITIVE[property] ?? ""];
  return narrow === undefined ? undefined : narrow.kinds.map((one) => JSON.stringify(one)).join(" | ");
}

interface Mapped {
  readonly rows: string;
  /**
   * How many properties `rows` describes — counted, not derived from its shape. Dividing the row
   * count by two assumes every row is a one-line doc comment and a declaration; a longer comment
   * would put `207.5` in a sentence a reader sees.
   */
  readonly narrowed: number;
  /** Shorthands this project switched off, dropped from the map rather than narrowed to nothing. */
  readonly removed: readonly string[];
  readonly uses: ReadonlySet<string>;
  /** Properties this project gave a closed list, so the completion table stops offering more. */
  readonly closed: readonly string[];
}

function propertyMap(rules: PropertyRules | undefined, isPackage = false): Mapped {
  const rows: string[] = [];
  const removed: string[] = [];
  const closed: string[] = [];
  const uses = new Set<string>(["Narrowed", "Token"]);

  /**
   * A shorthand this project switched off, which is a REMOVAL rather than a narrowing.
   *
   * Left in the map as `never` it would say *Type '"8px"' is not assignable to type 'never'*, which
   * names nothing a person can act on. Dropped from the map it is *'padding' does not exist in
   * type* — the property is gone, which is what the project asked for and what the message says.
   * The same choice came up in the config's own type and the same answer won, measured both ways.
   */
  for (const property of Object.keys(SHORTHANDS)) {
    if (ruleFor(rules, property).shorthand === false) removed.push(property);
  }
  const gone = new Set(removed);

  /**
   * The properties a closed list could reach — asked per PROPERTY, like every other setting.
   *
   * Walking the config's own KEYS would break on a kind selector: `"<time>": { values: [...] }`
   * would emit a row literally named `"<time>"` and constrain nothing.
   *
   * A name is itself; a kind selector is every property of that kind. `"*"` carrying a closed list
   * is refused in the config, because a list of permitted values for all 935 properties is not a
   * thing anybody means.
   */
  const candidates = new Set<string>();
  for (const key of Object.keys(rules ?? {})) {
    const kind = /^<(.+)>$/.exec(key);
    if (key === "*") continue;
    if (kind === null) {
      candidates.add(key);
      continue;
    }
    if ((rules?.[key as keyof PropertyRules] as AnyRule | undefined)?.values === undefined) continue;
    for (const property of Object.keys(PRIMITIVE)) {
      if (kindsOf(property).includes(kind[1])) candidates.add(property);
    }
  }

  /** A closed list is that list, whatever CSS would otherwise allow here. */
  for (const property of candidates) {
    if (gone.has(property)) continue;
    const rule = ruleFor(rules, property);
    const values = rule.values;
    if (values === undefined) continue;

    closed.push(property);
    /**
     * A number is written as a number, so the type carries only what a person may write.
     *
     * A quoted `"1"` beside the number would be a value nobody can write: `string-not-allowed`
     * refuses quotes in CSS, and is right to, since the quotes are part of a CSS string and a
     * browser drops the declaration. A type saying `"1"` is permitted while the checker refuses it
     * is a contradiction no amount of explaining fixes.
     *
     * `quoted` in `virtual.ts` emits a numeric value as a NUMBER, which is what makes this enough.
     * A hole handing over a string is unaffected — TypeScript widens `"1"` to `string`, which no
     * narrowed property accepts, and a numeric hole is a number.
     */
    const permitted = values.map((one) => JSON.stringify(one));

    /**
     * **A token of the right kind goes in too.**
     *
     * Without a `Token` in the list, `z-index: $layer.modal` would be refused — with the project's
     * own list in the message — however right the token was. A declared token IS one of these
     * values when its own range fits inside the list, which is what `Token<kind, permitted>` says.
     */
    const kinds = kindsFor(property);
    // Not in a package, as with `units` below: a need's value is the app's, proved there (round 12).
    // These are the only two slots that give a token a range — the family is closed.
    const token =
      kinds === undefined ? "" : isPackage ? ` | Token<${kinds}>` : ` | Token<${kinds}, ${permitted.join(" | ")}>`;
    if (kinds !== undefined) uses.add("Token");

    /**
     * `hardcoded: false` removes the LITERAL spelling and nothing else — the list still binds.
     *
     * A token must respect the range too; a project that dislikes that widens the range. A token is
     * checked against the list by its declared value, through `Token<kind, permitted>`, so this is
     * not a way around a range. It is the same list with one spelling of it taken away.
     *
     * A property with no kind cannot express that — nothing can check a token into it — so the
     * literals stay rather than the property being narrowed to nothing a person could write.
     */
    /*
     * Merged per PROPERTY here, where the rule and the open type ask per value kind (`hardcodedFor`).
     * Said out loud because it is the one reader left that way: a closed list names exact values, so
     * a project freeing percentages beside a list on a length-or-percentage property keeps the
     * stricter answer for the whole list. Measured nowhere in this repository or its template.
     */
    const onlyVariables = rule.hardcoded === false && kinds !== undefined;
    const written = onlyVariables ? "" : `${permitted.join(" | ")}`;
    const said = onlyVariables
      ? `only the ${values.length} value(s) this project permits, and only as one of its tokens`
      : `only the ${values.length} value(s) this project permits`;
    // No sentence about quoted spellings: a numeric value reaches the type as a number (`quoted` in
    // `virtual.ts`), so the union holds only what a person may write.
    rows.push(
      `  /**\n   * \`${property}\` — ${said}.\n   */\n` +
        `  ${JSON.stringify(property)}: ${written}${written === "" ? token.slice(3) : token} | CssGlobal | \`var(\${string})\`;`,
    );
  }
  const said = new Set(closed);

  for (const [property, primitive] of Object.entries(PRIMITIVE)) {
    const narrow = NARROW[primitive];
    if (narrow === undefined || gone.has(property) || said.has(property)) continue;

    /**
     * A kind this project writes only as a token: the literal value type goes, the token stays.
     *
     * `currentcolor` comes back explicitly. It is in the `<color>` grammar's own word list and is
     * therefore filtered out of the keywords below as "a value the value type already covers" — but
     * it is not a colour anybody hardcoded, it is a reference to the inherited one. Refusing it
     * would be refusing an escape hatch CSS itself provides.
     */
    const value = withUnits(narrow.value, ruleFor(rules, property).units);

    /**
     * A length or a percentage, asked one kind at a time — the same question the rule asks of each
     * value, through {@link hardcodedFor}. Merged per property, `"<percentage>": { hardcoded: true }`
     * beside a locked `<length>` either refused `100%` or accepted `12px`, whichever selector sorted
     * last; and the rule and the type disagreed about the same line.
     */
    const mixed = primitive === "length-percentage";
    const lengthLocked = mixed && hardcodedFor(rules, property, "length") === false;
    const percentLocked = mixed && hardcodedFor(rules, property, "percentage") === false;
    const onlyVariables = mixed ? lengthLocked && percentLocked : ruleFor(rules, property).hardcoded === false;
    /** The literal half a project set free, when it locked the other. */
    const freed =
      mixed && lengthLocked !== percentLocked
        ? lengthLocked
          ? 'CssDimension<"%">'
          : withUnits("CssDimension<CssLengthUnit>", ruleFor(rules, property).units)
        : undefined;

    /**
     * A property that takes SEVERAL values admits a multi-value string, and the shape is
     * deliberate.
     *
     * Narrowed to ONE value, `padding: 8px 12px` — correct CSS — would be refused. Writing the
     * repeat out as `` `${V} ${V}` `` cannot ship: measured, at 49 units by four positions
     * TypeScript silently stops checking, accepting anything.
     *
     * `` `${string} ${string}` `` is what is left. It admits every multi-value value, and it still
     * refuses a TOKEN of the wrong kind — a branded string is not a two-word template — so `gap:
     * $color.accent.main` does not compile.
     *
     * **The honest loss:** `gap: 8px red` passes. The count is the `too-many-values` rule's and the
     * words are `unknown-value`'s. What the type buys here is the kind of a token.
     */
    const several = (ARITY[property] ?? 1) > 1 ? " | `${string} ${string}`" : "";
    const words = (KEYWORDS[property] ?? "").split(" ").filter(Boolean);
    const keywords = value.includes("CssColor") ? words.filter((one) => !COLOURS.has(one)) : words;
    const head = keywords.length === 0 ? "never" : keywords.map((one) => JSON.stringify(one)).join(" | ");
    const kinds = narrow.kinds.map((one) => JSON.stringify(one)).join(" | ");

    for (const name of [
      "CssColor",
      "CssDimension",
      "CssAngleUnit",
      "CssLengthUnit",
      "CssResolutionUnit",
      "CssTimeUnit",
    ]) {
      if (value.includes(name)) uses.add(name);
    }

    /**
     * **The permitted values reach the TOKEN too, wherever the project set a range.**
     *
     * `Token<"length">` leaves the value unconstrained, so a token declared `30px` would go into a
     * property narrowed to `px` and to four values alike. With the range in the slot, a token whose
     * own value falls outside what the property permits is refused by the value, not by the kind.
     *
     * Only where a range EXISTS: `units` or `values` on the property. Nowhere else is there
     * anything to check against, so nowhere else can this get in the way.
     *
     * What it checks is the token's DECLARED value, which under a theme is the fallback rather than
     * what the browser will use. That is the honest limit, and it is narrow: a token themed into a
     * different range is a different token.
     */
    // Not in a package: a need's value is the app's, which the package cannot narrow and the app
    // proves (DESIGN.md, step 3) — with the range in the slot no need could go in at all (round 8).
    const ranged = isPackage || ruleFor(rules, property).units === undefined ? "" : `, ${value}`;

    /**
     * What a tokens-only property still takes BESIDE its tokens, per primitive.
     *
     * `currentcolor` for a colour: it is in the `<color>` grammar's own word list and is filtered
     * out of the keywords as "a value the value type already covers", but it is not a colour
     * anybody hardcoded — it is a reference to the inherited one, and refusing it would be refusing
     * an escape hatch CSS itself provides.
     *
     * **A bare `0` wherever the value is a dimension.** Without it, `"<length>": { hardcoded: false
     * }` refuses `padding-left: 0` — the most common declaration in CSS — with `Narrowed<never,
     * Token<…>>`. A zero length needs no unit in CSS, `CssDimension` holds `0 | "0"` for that
     * reason, and a project saying *lengths come from tokens* is not asking for `$space.none`.
     *
     * The number is how a block's `padding-left: 0` reaches the type — `quoted` in `virtual.ts`
     * writes a numeric value as a number — and `"0"` is `CssDimension`'s other spelling of the
     * same zero.
     *
     * Not for `<number>` or `<integer>`: a zero there is a number written out, which is exactly
     * what the setting is refusing.
     *
     * It goes in the VALUE slot, not beside the keywords: `Narrowed<K extends string, V>`
     * constrains its first parameter to `string`, and `0` is a number — measured, `TS2344` on every
     * row.
     */
    const zero = (onlyVariables || freed !== undefined) && value.includes("CssDimension") ? ` | 0 | "0"` : "";
    const kept = onlyVariables
      ? primitive === "color"
        ? `${head === "never" ? "" : `${head} | `}${COLOUR_REFERENCES.map((word) => JSON.stringify(word)).join(" | ")}`
        : head
      : head;
    const literals = onlyVariables ? "" : `${freed ?? value} | `;

    rows.push(
      `  /** \`${property}\` — ${narrow.said}${onlyVariables ? ", and only as one of this project's tokens" : freed !== undefined ? `, the ${lengthLocked ? "length" : "percentage"} only as one of this project's tokens` : ", and this project's tokens of that kind"}. */\n` +
        `  ${JSON.stringify(property)}: Narrowed<${kept}, ${literals}Token<${kinds}${ranged}>${several}${zero}>;`,
    );
  }

  return { rows: rows.join("\n"), narrowed: rows.length, removed, uses, closed };
}

/**
 * `AnyToken<K>` — the tokens this project declares of one kind, as a type.
 *
 * ```ts
 * const tone: AnyToken<"color"> = toggle ? $color.accent.quiet : $color.accent.main;
 * ```
 *
 * `Token<"color", …>` wants the token's RANGE as its second parameter, and a value toggled between
 * two tokens has two ranges — neither of which the author should have to name, and one of which is
 * a marker they cannot guess.
 *
 * Inference already carries the local case: `const tone = toggle ? $a : $b` needs no annotation and
 * drops into a hole. This is for where inference cannot reach — a class field, a parameter, a
 * return type.
 *
 * An INTERFACE keyed by kind rather than a conditional over a union, for two reasons. Hovering it
 * shows the tokens themselves rather than a computation. And a kind this project declares nothing
 * of is simply not a key, so `AnyToken<"time">` in a project with no times is refused by the
 * constraint with the kinds it does have — rather than resolving to `never` and failing later
 * against a value.
 */
function byKind(named: readonly Named[]): string {
  const kinds = new Map<string, string[]>();
  for (const one of named) {
    const already = kinds.get(one.kind) ?? [];
    const [group, ...rest] = one.path.split(".");
    already.push(`typeof ${expressionFor(rest.join("."), `$${group}`)}`);
    kinds.set(one.kind, already);
  }
  if (kinds.size === 0) return "";

  /**
   * One NAMED alias per kind, and the name is what keeps a diagnostic readable.
   *
   * A kind's tokens are a union of branded tokens, and a union EXPANDS wherever TypeScript prints
   * it: unnamed, refusing one colour reads `Token<"color", Fixed<"#10b981">> | Token<…> | … 5 more
   * …`, in which a reader cannot find the property they got wrong. Measured, the same refusal under
   * a named alias prints `ColorToken`.
   *
   * It is the shape `Keyword<…>` already uses in the property map, arrived at from the other side:
   * `Keyword<K>` survives printing because `K` stands naked in its union, while `TokenByKind[K]` is
   * an indexed access TypeScript resolves on sight — so the alias has to be given a name of its own
   * rather than made lazy. Measured: it then prints by name through `AnyToken<"color">` as well.
   */
  const aliasFor = (kind: string) =>
    `${kind
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join("")}Token`;

  const ordered = [...kinds.entries()].sort(([a], [b]) => a.localeCompare(b));

  const aliases = ordered
    .map(
      ([kind, each]) =>
        `/** Every \`${kind}\` token this project declares. */\n` +
        `export type ${aliasFor(kind)} = ${each.join(" | ")};\n`,
    )
    .join("\n");

  const rows = ordered.map(([kind]) => `  ${JSON.stringify(kind)}: ${aliasFor(kind)};`).join("\n");

  return (
    `\n${aliases}\n` +
    `/** Every token this project declares, by kind — what \`AnyToken\` reads. */\n` +
    `export interface TokenByKind {\n${rows}\n}\n\n` +
    `/** Any token of a kind — \`const tone: AnyToken<"color"> = toggle ? $a.b : $a.c\`. */\n` +
    `export type AnyToken<K extends keyof TokenByKind> = TokenByKind[K];\n`
  );
}

/**
 * Two lines: what wrote it, and — for the person who opened it wanting to change something — where
 * and how. The first stays exactly as it was, so a search for it still finds every generated file.
 */
const HEADER =
  "/* Generated by @ramonda/css from ramonda.css.ts. Do not edit. */\n" +
  "/* To change it, edit ramonda.css.ts and run `ramonda-css codegen`. */";

/**
 * Everything the shipped property map exports that this module does not define itself.
 *
 * **A generated `css-system/index.ts` REPLACES the shipped map for every file under it**, because
 * that is how a project's own settings reach a block — the virtual file imports the shapes from
 * here instead. So whatever this does not pass on simply stops existing: measured, a missing
 * `CssPropertyDescriptors`, `CssKeyframesShape` or `CssFontFaceDescriptors` is `TS2694` on every
 * named block, the moment a project declares its first token.
 *
 * `CssProperties` and `CssBlockShape` are absent on purpose: this module defines its own, narrowed
 * by the config, and that is what it is for.
 */
const PASSED_THROUGH = [
  "CssBlock",
  "CssCondition",
  "CssFontFaceDescriptors",
  "CssGlobal",
  "CssKeyframesShape",
  "CssPropertyDescriptors",
  // What `@@property( … )` binds — the generated name, carrying the kind its `syntax` declared. It
  // is the return type of a named site the virtual file writes, so it has to be reachable from the
  // same module the shapes are, or the site's own declaration does not resolve.
  "CssRegistered",
  "CssSpreadable",
  "CssValue",
  // What `@@property( … )` binds, and what `CssRegistered` resolves to — a project annotating a
  // setter writes this one, so it has to arrive from the module the project already imports.
  "CssVar",
  "Keyword",
  "Narrowed",
  "StyleValue",
] as const;

/**
 * Imported and re-exported LOCALLY, rather than exported straight through with `from`.
 *
 * Three of these are used in the module's own body — `CssValue` and `Narrowed` in the narrowed
 * rows, `CssGlobal` in a closed list — and a name cannot be imported and `export … from`-ed in one
 * file: TypeScript calls that `TS2300: Duplicate identifier`. Importing once and re-exporting the
 * binding is the spelling that works for both, so it is the spelling used for all of them and
 * there is one list rather than two that must agree about which name is in which half.
 */
const IMPORTED = `import type { CssProperties as Base, ${PASSED_THROUGH.join(", ")} } from "@ramonda/css/properties";`;

export function generate(
  declarations: Declarations,
  rules?: PropertyRules,
  path?: string,
  isPackage = false,
): Generated {
  const named = namesIn(declarations);
  verifyNames(named, path);

  /**
   * Nothing declared AND nothing narrowed is nothing to write.
   *
   * Either one on its own is enough, and the second case is real: a project may want strict
   * properties and no variables at all. Writing the module for the variables alone would have left
   * that project with a config it wrote and no types from it — silently, which is the shape of
   * fault this package keeps finding.
   */
  const constrained = Object.keys(rules ?? {}).length > 0;
  if (named.length === 0 && !constrained) return { css: "", module: "" };

  const root = named.map((one) => `  ${one.name}: ${one.value};`).join("\n");
  const registrations = named
    .map(registration)
    .filter((one) => one !== "")
    .join("\n\n");

  /**
   * A package's needs write no stylesheet: the app that uses the package sets every one of them, and
   * a `:root` here would fight the app's over import order (DESIGN.md, "A block in a package").
   */
  // Asked of the config, by the caller — the one answer `writeGenerated` and the checker use too.
  const css =
    named.length === 0 || isPackage
      ? ""
      : `${HEADER}\n\n:root {\n${root}\n}\n${registrations === "" ? "" : `\n${registrations}\n`}`;

  /**
   * A TYPE-ONLY import, and that is the whole runtime cost of `$`: none.
   *
   * A variable's value is the string `var(--name)`, written here rather than made by a factory, so
   * importing `$` pulls in no code at all — the import is erased and what is left is an object of
   * strings. The kind and the fallback ride in the type, where the checking happens, and a reader
   * opening this file still sees both.
   */
  const { rows, narrowed, removed, uses } = propertyMap(rules, isPackage);
  /** `ValueByKind` is named only by a token whose range is `"any"` — see `rangeOf`. */
  const open = named.some((one) => one.range === "any" || one.needed === true);
  /** And `Fixed` only by one declared BARE, which is the mark that it never changes. */
  const bare = named.some((one) => one.range === undefined && one.needed !== true);
  /** And `SetByTheApp` only by a package's need. */
  const needed = named.some((one) => one.needed === true);
  const fromPackage = [
    "CssColor",
    "CssDimension",
    "CssAngleUnit",
    "CssLengthUnit",
    "CssResolutionUnit",
    "CssTimeUnit",
    "Fixed",
    "SetByTheApp",
    "Token",
    "ValueByKind",
  ]
    .filter(
      (one) =>
        uses.has(one) ||
        (one === "ValueByKind" && open) ||
        (one === "Fixed" && bare) ||
        (one === "SetByTheApp" && needed),
    )
    .join(", ");

  const module =
    `${HEADER}\n\n` +
    `import type { ${fromPackage} } from "@ramonda/css";\n` +
    `${IMPORTED}\n\n` +
    /**
     * No `as const`: it is only legal on a literal, and `Object.freeze( … ) as const` is `TS1355`.
     *
     * Nothing is lost. Every leaf carries its own `as Token< … >`, which is where the literal types
     * come from, and `Object.freeze` returns `Readonly<T>` — so a group is readonly too.
     */
    (named.length === 0 ? "" : `${moduleTree(named)}\n`) +
    `/** The ${narrowed} properties this project narrows, and what each takes. */\n` +
    `interface Narrowings {\n${rows}\n}\n\n` +
    `/** What this project's blocks are checked against — the shipped map, with those replaced. */\n` +
    `export type CssProperties = Omit<Base, keyof Narrowings${removed.length === 0 ? "" : ` | ${removed.map((one) => JSON.stringify(one)).join(" | ")}`}> & Narrowings;\n\n` +
    (removed.length === 0
      ? ""
      : `/** The ${removed.length} shorthand(s) this project switched off — writing one is now an unknown property. */\n` +
        `export type Removed = ${removed.map((one) => JSON.stringify(one)).join(" | ")};\n\n`) +
    `/** The shape of one block here. The virtual file reads this. */\n` +
    `export type CssBlockShape = Partial<CssProperties> & {\n` +
    `  [nested: \`&\${string}\`]: CssBlockShape[];\n` +
    `} & { [at: \`@\${string}\`]: CssBlockShape[] } & { [dashed: \`-\${string}\`]: CssValue };\n` +
    `export type {\n${PASSED_THROUGH.map((one) => `  ${one},`).join("\n")}\n};\n\n` +
    `/**\n` +
    ` * What one property accepts in this project, as an ELEMENT takes it — \`const gap: Value<"gap"> = "8px"\`.\n` +
    ` *\n` +
    ` * A value made outside a block goes onto an element, a \`style\` or a registered property, and\n` +
    ` * every value there is a string — so a number the block's shape holds is written as text.\n` +
    ` */\n` +
    `export type Value<P extends keyof CssProperties> = Spelled<CssProperties[P]>;\n` +
    `type Spelled<V> = V extends number ? \`\${V}\` : V;\n` +
    byKind(named);

  return { css, module };
}
