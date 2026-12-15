import { nearest } from "../compiler/rules";
import type { Kind, ValueByKind } from "../runtime/token";

/**
 * The variables a project DECLARES — their names, their kinds, and the fallback each one carries.
 *
 * Not to be confused with `compiler/variables.ts`, which asks a different question about the same
 * subject: what one BLOCK sets and reads. That one is about a block's own text; this one is about
 * what the project says exists before any block is written.
 *
 * ## What a declaration is, and why it is these three things
 *
 * `DESIGN.md` settles the shape, and each part earns its place:
 *
 * - **A name**, so `$color.primary.main` can be written instead of `var(--color-primary-main)` and
 *   completed one level at a time. Measured: a nested object offers 6 names, then 5, then 4, where a
 *   flat union of the same scale offers 88 at every position.
 * - **A fallback**, because that is what makes the type TRUE. A `var()` with no fallback can resolve
 *   to nothing, and then the declaration is not merely missing — it is invalid at computed-value
 *   time and the property falls back to its initial value. Measured in Chrome:
 *   `width: var(--unset)` laid the element out at 720px, with nothing reported anywhere.
 * - **A kind**, which is written rather than read off the value. Reading it was tried and refused,
 *   and the one-line reason is that `"0"` is a length or a number and the value cannot say which.
 *
 * ## Why the kind is written once per GROUP
 *
 * Writing it beside every variable is ceremony nobody keeps up, and a config nobody keeps up is a
 * config that drifts. So {@link kind} wraps a group and reaches every leaf under it, and a subgroup
 * may declare its own.
 *
 * It then pays for itself three times over: it narrows the FALLBACK as it is typed, it is the TYPE
 * at the use site, and it is the `syntax` of the `@property` rule codegen emits — which is a
 * guarantee no type can give, because it holds for a value that arrives at runtime from a server.
 */

/**
 * The kinds, and the `@property` syntax each one registers as.
 *
 * **These are CSS's own component names rather than a vocabulary of ours**, which is the whole
 * reason the `@property` half costs nothing: the kind IS the `syntax` descriptor, so there is no
 * mapping to keep in step and no kind that cannot be registered.
 */
export const SYNTAX: Record<Kind, string> = {
  angle: "<angle>",
  any: "*",
  color: "<color>",
  "custom-ident": "<custom-ident>",
  image: "<image>",
  integer: "<integer>",
  length: "<length>",
  "length-percentage": "<length-percentage>",
  number: "<number>",
  percentage: "<percentage>",
  resolution: "<resolution>",
  time: "<time>",
  "transform-function": "<transform-function>",
  "transform-list": "<transform-list>",
  url: "<url>",
} as const;

/** The kinds, as a list, for the message a wrong one gets. */
export const KINDS = Object.keys(SYNTAX) as readonly Kind[];
export type { Kind, Token, ValueByKind } from "../runtime/token";

/**
 * The marker on a boxed leaf.
 *
 * A REGISTERED symbol, and deliberately: a monorepo can end up with two copies of this package
 * loaded at once, and a module-local symbol would make one copy's variables invisible to the other's
 * codegen — which fails by emitting nothing rather than by saying anything. `Symbol.for` makes the
 * two copies agree.
 *
 * A symbol rather than a `kind` field, because a group is the author's own object and may well hold
 * a variable named `kind` or `value`. Those are ordinary names for a design system to use.
 */
export const IS_TOKEN: unique symbol = Symbol.for("ramonda.css.token");

/**
 * One declared token: what it is, what it starts as, and what it may become.
 *
 * `V` is everything the token MAY BE, which is the range when one is declared and the single
 * declared value otherwise. That is the type a property's narrowing is checked against and the one
 * `toStyle` accepts — so a token a theme moves between two colours is honest about both, and one
 * that never moves is exact.
 *
 * `value` is separate and is always the single initial: `:root` sets it and `@property` registers
 * it as the `initial-value`.
 */
export interface TokenDeclaration<K extends Kind = Kind, V = unknown> {
  readonly [IS_TOKEN]: true;
  readonly kind: K;
  /**
   * The initial — what the stylesheet sets and what `@property` registers. Absent on a NEED, which a
   * package declares and the app that uses it sets: see {@link kind} with a list.
   */
  readonly value?: string | number;
  /** Every value it may take, or `"any"`. Absent means it never changes. */
  readonly range?: readonly (string | number)[] | "any";
  /** Phantom: `V` is what it may BE, and nothing reads this. */
  readonly [RANGE]?: V;
}

declare const RANGE: unique symbol;

/**
 * A declared variable as a VALUE — what `$color.primary.main` is, once codegen has written it.
 *
 * A branded `string`, and each half of that is load-bearing. A string, because its runtime value is
 * `var(--color-primary-main)` and that has to be usable everywhere a CSS value goes: in a block, in
 * a hole, in a plain `style={{ … }}`, in a template literal. Branded, because the kind and the
 * fallback have to survive into the type, or a property narrowed to lengths could not refuse a
 * colour.
 *
 * The brand is REQUIRED rather than optional, which is the difference between a type that can refuse
 * something and one that cannot: an ordinary string is not a `Token`, so a slot that accepts
 * `Token<"length", …>` and nothing else can say so.
 *
 * It is a phantom: nothing reads `[TOKEN]` at runtime, and nothing is there to read.
 */
/** Whether a leaf has been declared, asked without depending on how the marker is spelled. */
export function isTokenDeclaration(one: unknown): one is TokenDeclaration {
  return typeof one === "object" && one !== null && (one as Partial<TokenDeclaration>)[IS_TOKEN] === true;
}

/** Any group, before its leaves are judged — the shape `T` is inferred from. */
type Group = { readonly [name: string]: unknown };

/**
 * The same group with every bare leaf REPLACED by what the kind accepts, which is the constraint.
 *
 * **A mapped type rather than a recursive union, and that is not a preference.** Constrained to `V
 * | TokenDeclaration | { [name: string]: Written<V> }`, `tsc` refuses the argument outright —
 * `TS2590: Expression produces a union type that is too complex to represent` — as soon as a group
 * holds a nested `kind( … )`: `V` for a length is 49 units times `${number}`, and a recursive union
 * multiplies that by every level.
 *
 * Mapped, the work is one check per leaf and the error lands ON the leaf, which is also the better
 * message: `Type '"30px"' is not assignable to type … ` beside `main`, rather than a paragraph
 * about the shape of the whole group.
 */
/** The long form: an initial value and what the variable may become. */
interface Ranged<V> {
  readonly value: V;
  readonly range: readonly V[] | "any";
}

type Leaves<K extends Kind, T> = {
  readonly [N in keyof T]: T[N] extends TokenDeclaration
    ? T[N]
    : T[N] extends string | number
      ? ValueByKind[K]
      : T[N] extends { readonly value: unknown }
        ? Ranged<ValueByKind[K]>
        : Leaves<K, T[N]>;
};

/**
 * The same shape with every bare value boxed, and a nested group keeping the kind it declared.
 *
 * The literal types survive because {@link kind} takes `const` type parameters — which is what makes
 * a variable's own value reach the use site, so a property narrowed to a scale can refuse one by
 * naming the offending VALUE rather than the variable.
 */
export type Declared<K extends Kind, T> = {
  // The leaf's own type, as `Leaves` keeps it: rebuilt, a nested need lost its `needed` mark (round 10).
  readonly [N in keyof T]: T[N] extends TokenDeclaration
    ? T[N]
    : T[N] extends string | number
      ? TokenDeclaration<K, T[N]>
      : T[N] extends { readonly range: infer R }
        ? R extends "any"
          ? TokenDeclaration<K, ValueByKind[K]>
          : R extends readonly (infer One)[]
            ? TokenDeclaration<K, One>
            : never
        : Declared<K, T[N]>;
};

/** Where a bad leaf was, spelled the way the author wrote it, so a message can point at it. */
function pathOf(trail: readonly string[]): string {
  return trail.join(".");
}

function refuse(message: string): never {
  throw new Error(`[ramonda-css] ${message}`);
}

/**
 * Declares a kind for a whole group of variables.
 *
 * ```ts
 * tokens: {
 *   $color: kind("color", { primary: { main: "#3b82f6" } }),
 *   $size: kind("length", { control: { md: "30px" }, weight: kind("number", { bold: 700 }) }),
 * }
 * ```
 *
 * The group is copied rather than written into: a config is an ordinary object a project may also
 * read for its own purposes, and a function that quietly replaced its strings with marker objects
 * would be a surprise nobody asked for.
 *
 * **Write the group in the call.** A group lifted out to a `const` first loses its literal types to
 * ordinary widening — `const c = { main: "#3b82f6" }` is `{ main: string }` before this function
 * ever sees it, and a `string` is not a colour. That is TypeScript's own behaviour rather than
 * something here, and `as const` on the lifted object restores it.
 */
export function kind<const K extends Kind, const T extends Group | readonly string[]>(
  of: K,
  group: T & Shape<K, T>,
): T extends readonly string[] ? Needed<K, T[number]> : Declared<K, T>;
/**
 * ONE signature, not an overload per shape: with two, an app's bad value was `TS2769`, "No overload
 * matches this call", led by the LIST signature's complaint about the wrong shape. One signature keeps
 * the error on the value, as it was before a list was allowed.
 */
export function kind(of: Kind, group: Group | readonly unknown[]): unknown {
  if (!Object.hasOwn(SYNTAX, of)) {
    const meant = nearest(String(of), KINDS as readonly string[]);
    refuse(
      `\`kind(${JSON.stringify(of)}, …)\` — CSS does not register that.` +
        `${meant === undefined ? "" : ` Did you mean \`${meant}\`?`}` +
        `\n\n        The kinds are CSS's own: ${KINDS.join(", ")}.`,
    );
  }

  const box = (one: unknown, trail: readonly string[]): unknown => {
    if (isTokenDeclaration(one)) return one;
    if (typeof one === "string" || typeof one === "number") {
      return { [IS_TOKEN]: true, kind: of, value: one } satisfies TokenDeclaration<Kind, typeof one>;
    }

    /**
     * The long form — an initial value and what the variable may become.
     *
     * Both halves are checked here rather than only by the type, because a config is JavaScript by
     * the time it runs and a wrong one is better met as a sentence than as whatever happens next. A
     * range that does not hold the initial is two values disagreeing about the same variable; an
     * empty one permits nothing, which cannot be what anybody meant.
     */
    if (typeof one === "object" && one !== null && !Array.isArray(one) && "value" in one) {
      const { value, range } = one as { value: string | number; range?: readonly (string | number)[] | "any" };
      // Anything else beside `value` was dropped without a word, and read later as an unknown token (round 8).
      const beside = Object.keys(one).filter((key) => key !== "value" && key !== "range");
      if (beside.length > 0) {
        refuse(
          `\`${pathOf(trail)}\` holds \`value\`, which makes it ONE token in its long form — { value, range } — ` +
            `so ${beside.map((key) => `\`${key}\``).join(", ")} beside it would be lost. Give the group's token another name than \`value\`.`,
        );
      }
      if (isTokenDeclaration(value)) {
        refuse(
          `\`${pathOf([...trail, "value"])}\` is a token made by \`kind\`, and the long form's \`value\` is a string ` +
            'or a number: { value: "#fff", range: [ … ] }.',
        );
      }
      if (typeof value === "object" && value !== null) {
        refuse(
          `\`${pathOf([...trail, "value"])}\` is a group, and a key called \`value\` makes the object holding it ONE ` +
            "token in its long form — { value, range }. Give the group another name.",
        );
      }
      // An app's token has a value: without one codegen has nothing to set, and a missing environment
      // variable here would read as a package's need.
      if (typeof value !== "string" && typeof value !== "number") {
        refuse(`\`${pathOf(trail)}\` has no value. A token in \`tokens\` starts as a string or a number.`);
      }

      if (Array.isArray(range)) {
        if (range.length === 0) {
          refuse(`\`${pathOf(trail)}\` has an empty \`range\`, which permits no value at all.`);
        }
        if (!range.includes(value)) {
          refuse(
            `\`${pathOf(trail)}\` starts as ${JSON.stringify(value)}, which its own \`range\` does not hold.` +
              `\n\n        The range is every value it may take, so it has to include the one it takes first.`,
          );
        }
      }

      return {
        [IS_TOKEN]: true,
        kind: of,
        value,
        ...(range === undefined ? {} : { range }),
      } as TokenDeclaration<Kind, unknown>;
    }
    if (typeof one !== "object" || one === null || Array.isArray(one)) {
      refuse(
        `\`${pathOf(trail)}\` is ${one === null ? "null" : Array.isArray(one) ? "a list" : typeof one}, ` +
          `which is neither a value nor a group.` +
          `\n\n        A token's fallback is a string or a number, and anything else here is a group of them.`,
      );
    }
    const copy: Record<string, unknown> = {};
    for (const [name, next] of Object.entries(one)) {
      if (name === "__proto__") refuse(UNSPEAKABLE(pathOf([...trail, name])));
      copy[name] = box(next, [...trail, name]);
    }
    return copy;
  };

  if (Array.isArray(group)) return needs(of, group);
  return box(group, []);
}

/**
 * The one name refused on both sides: the generated module writes each name as a quoted key, and
 * `"__proto__":` in an object literal sets the prototype instead of declaring a key. Any other name an
 * object already has — `constructor`, `valueOf` — is a key like any other.
 */
const UNSPEAKABLE = (where: string): string =>
  `\`${where}\`: \`__proto__\` cannot be a token's name — in the generated module it would set an object's ` +
  "prototype instead. Choose another.";

/**
 * What a package NEEDS: each name, with the group's kind and no value.
 *
 * A package's blocks read the app's tokens, and only the app knows what they are — a package that set
 * values of its own had them go nowhere, or fight the app's `:root` over import order (DESIGN.md, "A
 * block in a package"). So a need is a name and a kind: the kind checks every use in the package, and
 * the app proves it declares the name with that kind.
 *
 * A nested name is a path, `"primary.main"`, as a block reads it: `$color.primary.main`.
 */
function needs(of: Kind, names: readonly unknown[]): Record<string, unknown> {
  if (names.length === 0) {
    refuse(`\`kind(${JSON.stringify(of)}, [])\` names no token. List the names this package reads, like ["surface"].`);
  }
  // No prototype: a name is a key, and `constructor` or `valueOf` is one like any other — an app declares
  // either as an own key, and the generated module serves it.
  const tree: Record<string, unknown> = Object.create(null);
  const seen = new Set<string>();
  for (const name of names) {
    if (typeof name !== "string" || name.split(".").some((part) => part === "")) {
      refuse(
        `\`kind(${JSON.stringify(of)}, [ … ])\` lists ${typeof name === "string" ? `\`${name}\`` : JSON.stringify(name)}. ` +
          `A need is a name, or a path of names joined by dots, like "primary.main".`,
      );
    }
    if (name.split(".").includes("__proto__")) refuse(UNSPEAKABLE(`kind(${JSON.stringify(of)}, [ … ]) lists ${name}`));
    // An app's object holding `value` is ONE token in its long form, so a need with `value` anywhere in
    // its path is a name no app could declare (review rounds 3 and 4). `range` is not: without a
    // `value` beside it, an app's `range` is a group like any other.
    if (name.split(".").includes("value")) {
      refuse(
        `\`kind(${JSON.stringify(of)}, [ … ])\` lists \`${name}\`, and an app's object holding \`value\` is one ` +
          "token in its long form — { value, range } — so no app could declare this. Choose another name.",
      );
    }
    if (seen.has(name)) refuse(`\`kind(${JSON.stringify(of)}, [ … ])\` lists \`${name}\` twice.`);
    seen.add(name);

    const parts = name.split(".");
    let at = tree;
    for (const [index, part] of parts.entries()) {
      const path = parts.slice(0, index + 1).join(".");
      const last = index === parts.length - 1;
      const there = Object.hasOwn(at, part) ? at[part] : undefined;
      if (last ? there !== undefined : isTokenDeclaration(there)) {
        refuse(
          `\`kind(${JSON.stringify(of)}, [ … ])\`: \`${path}\` is a token and a group. A block reads one ` +
            `or the other, so a name is never both.`,
        );
      }
      if (last) {
        // No `range`: a package READS the app's token and never sets it, as a fixed one of the app's.
        at[part] = { [IS_TOKEN]: true, kind: of, needed: true };
      } else {
        if (there === undefined) at[part] = Object.create(null);
        at = at[part] as Record<string, unknown>;
      }
    }
  }
  return tree;
}

/**
 * What the second argument must be: a list of names as written, or a group whose every leaf the kind
 * accepts. The bare `T` beside it in the signature is what `const` infers from, so a value keeps its
 * literal type — a condition in its place widened `"30px"` to `string`.
 */
// An empty list names no token: `never` puts the error on the argument, where the runtime's is (round 6).
// The rest of `needs`'s refusals — `value` or `__proto__` in a path, an empty part, a name twice, a name
// that is also a group — are the runtime's only: each would be a template-literal walk over every name,
// and a config is loaded by the first build or check, which says them in a sentence (review round 9).
type Shape<K extends Kind, T> = T extends readonly [] ? never : T extends readonly string[] ? T : Leaves<K, T>;

/** `"primary.main"` as the nested object a block reads it through. */
type PathTo<P extends string, Leaf> = P extends `${infer Head}.${infer Rest}`
  ? { readonly [H in Head]: PathTo<Rest, Leaf> }
  : { readonly [H in P]: Leaf };

type Merged<U> = (U extends unknown ? (one: U) => void : never) extends (one: infer I) => void ? I : never;

/** Every listed name, nested by its path, each a token of the group's kind that may be ANY such value. */
export type Needed<K extends Kind, Names extends string> = Merged<
  Names extends unknown ? PathTo<Names, TokenDeclaration<K, ValueByKind[K]> & { readonly needed: true }> : never
>;
