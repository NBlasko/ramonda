import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { checkProject } from "../adapters/check";
import { PACKAGE, check, project, removeProjects } from "./checkFixture";

/**
 * The check command's typed rules: style props, a block a prop can constrain, overrides across
 * blocks, casts. Split from `check.test.ts` by subject; what the files share is `checkFixture.ts`.
 */

afterEach(removeProjects);

describe("a block a prop can constrain", () => {
  /** A component whose `css` takes a colour from the theme, one of two gaps, and a hover colour. */
  const CARD =
    `import type { CssBlock } from "@ramonda/css/properties";\n` +
    `export type CardStyle = {\n` +
    `  color?: string;\n` +
    `  gap?: "8px" | "16px";\n` +
    `  "&:hover"?: { color?: string }[];\n` +
    `};\n` +
    `export function Card(props: { css?: CssBlock<CardStyle> }) { return <div className={props.css}>x</div>; }\n`;

  const calling = (block: string) => ({
    "Card.tsx": CARD,
    "Use.tsx": `import { Card } from "./Card";\nconst a = <Card css={@@( ${block} )} />;\nexport default a;\n`,
  });

  test("a block the slot allows is quiet", () => {
    expect(check(calling(`color: red; gap: 8px;`)).findings).toEqual([]);
  });

  test("a state the slot allows is quiet too", () => {
    expect(check(calling(`&:hover { color: blue; }`)).findings).toEqual([]);
  });

  test("a property the slot does not allow is reported, and named", () => {
    const report = check(calling(`padding: 4px;`));

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("padding");
    expect(report.findings[0].file).toContain("Use.tsx");
  });

  test("a value the slot narrows is reported", () => {
    const report = check(calling(`gap: 20px;`));

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("20px");
  });

  /**
   * The CSS-wide keywords pass a narrowed value, as `Keyword<K>` lets them pass a closed list.
   * They are what CSS itself provides, not a value the project chose — DESIGN.md §13, decided by the
   * user. Everything else the slot refuses still is: another value, and `!important`.
   */
  test.each(["inherit", "initial", "unset", "revert", "revert-layer"])("a narrowed value takes `%s`", (word) => {
    expect(check(calling(`gap: ${word};`)).findings).toEqual([]);
  });

  test("and so does a narrowed value inside a state", () => {
    const report = check({
      "Card.tsx": CARD.replace(`"&:hover"?: { color?: string }[];`, `"&:hover"?: { gap?: "8px" }[];`),
      "Use.tsx": `import { Card } from "./Card";\nconst a = <Card css={@@( &:hover { gap: inherit; } )} />;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * `any` in an allow-list is left as it is. The widening asked whether a value is an array — a
   * state — and `any` answers yes to that, so `width?: any` became an array and `width: 10px` a
   * false error. A review of §13 found it.
   */
  test("a value typed `any` still takes anything", () => {
    const report = check({
      "Card.tsx": CARD.replace(`gap?: "8px" | "16px";`, `gap?: "8px" | "16px";\n  width?: any;`),
      "Use.tsx": `import { Card } from "./Card";\nconst a = <Card css={@@( width: 10px; )} />;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("and a state inside a state, which is where `@media` holding a `&:hover` puts it", () => {
    const report = check({
      "Card.tsx": CARD.replace(
        `"&:hover"?: { color?: string }[];`,
        `"@media (width > 1px)"?: { "&:hover"?: { gap?: "8px" }[] }[];`,
      ),
      "Use.tsx": `import { Card } from "./Card";\nconst a = <Card css={@@( @media (width > 1px) { &:hover { gap: inherit; } } )} />;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * A file with no `import` or `export` is a SCRIPT, and what the virtual file declares in it is
   * global — so two of them declaring one name is `TS2300`. A named type for the widening did that,
   * and `declare const` for `$` did it before §13. A review of §13 found both.
   */
  test("two script files, each with a block, do not collide", () => {
    const report = check({
      "A.tsx": `const a = <div className={@@( color: red; )}>x</div>;\n`,
      "B.tsx": `const b = <div className={@@( color: blue; )}>y</div>;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("a keyword does not open the slot to anything else", () => {
    expect(check(calling(`gap: inherit !important;`)).findings).toHaveLength(1);
    expect(check(calling(`padding: inherit;`)).findings).toHaveLength(1);
  });

  test("a property is reported INSIDE a state, not on the state", () => {
    const report = check(calling(`&:hover { padding: 4px; }`));

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("padding");
  });

  /**
   * **Every declaration in a state, not only the first** — which is what the nested type being an
   * ARRAY buys, and what a one-element TUPLE silently does not.
   *
   * `[{ … }]` was the spelling shipped first, and it gives a contextual type to element 0 alone:
   * the emitted `"&:hover":[{color},{padding},{margin}]` had its first declaration checked and the
   * rest accepted whatever they set. Measured on the playground's own `Chip` — the same
   * `float: left` was reported as the first declaration in a `&:hover` and silent as the second.
   *
   * The test above could not see it, because a single declaration is always element 0.
   */
  test("and so is one written after a declaration the slot allows", () => {
    const report = check(calling(`&:hover { color: blue; padding: 4px; }`));

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("padding");
  });

  test("every property a state sets outside the list is reported, not just one", () => {
    const report = check(calling(`&:hover { color: blue; padding: 4px; margin: 2px; float: left; }`));

    expect(report.findings.map((one) => one.message).join(" ")).toContain("padding");
    expect(report.findings.map((one) => one.message).join(" ")).toContain("margin");
    expect(report.findings.map((one) => one.message).join(" ")).toContain("float");
  });

  test("a state the slot does not allow is reported", () => {
    const report = check(calling(`&:focus { color: blue; }`));

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("focus");
  });

  /** No list of forbidden selectors: a combinator is refused because it is not a key. */
  test("a combinator is refused with no rule of its own", () => {
    const report = check(calling(`& > span { color: blue; }`));

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("span");
  });

  test("an ordinary block, in no slot, still takes every property", () => {
    const report = check({
      "Card.tsx":
        `const panel = @@( padding: 4px; display: flex; color: red; & > span { gap: 20px; } );\n` +
        `const a = <div className={panel}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * **The control above asserts SILENCE, and silence is also what a broken check gives** — measured
   * the hard way: an unresolvable constraint turned every block into `any` and sixteen tests went
   * quiet at once while this one still passed. So the control that guards ordinary blocks has to
   * assert a FAULT, not the absence of one.
   */
  test("and an ordinary block's own faults are still reported", () => {
    const report = check({
      "Card.tsx": `const panel = @@( colr: red; );\nconst a = <div className={panel}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("color");
  });
});

/**
 * A state in an allow-list written as a one-element TUPLE.
 *
 * **The fault is silent, which is the only reason it needs a rule.** `[{ … }]` type-checks, the
 * slot keeps working for the first declaration in the state, and everything written under that one
 * is accepted whatever it sets. Measured on the playground's `Chip`: the same `float: left` was a
 * `TS2353` as the first declaration inside `&:hover` and silent as the second.
 *
 * The docs said `{ … }[]` in prose before this rule existed, and prose is what
 * `check:events` already had to be written because nobody reads.
 */
describe("a state written as a tuple", () => {
  const slot = (state: string) => ({
    "Card.tsx":
      `import type { CssBlock } from "@ramonda/css/properties";\n` +
      `export type CardStyle = {\n  color?: string;\n  ${state}\n};\n` +
      `export function Card(props: { css?: CssBlock<CardStyle> }) { return <div className={props.css}>x</div>; }\n`,
    "Use.tsx": `import { Card } from "./Card";\nconst a = <Card css={@@( color: red; )} />;\nexport default a;\n`,
  });

  test("is reported, on the state, with the spelling that works", () => {
    const report = check(slot(`"&:hover"?: [{ color?: string }];`));

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("state-is-a-tuple");
    expect(report.findings[0].file).toContain("Card.tsx");
    expect(report.findings[0].message).toContain("{ … }[]");
  });

  test("an at-rule state is reported the same way", () => {
    const report = check(slot(`"@media (min-width: 40rem)"?: [{ color?: string }];`));

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("state-is-a-tuple");
  });

  /** The spelling that works, which is what the message asks for. */
  test("an array is quiet", () => {
    expect(check(slot(`"&:hover"?: { color?: string }[];`)).findings).toEqual([]);
  });

  /**
   * **A tuple of more than one is not this fault** and must not be reported: every element then has
   * a contextual type, so the slot holds. It is a strange thing to write and it is not wrong.
   */
  test("a tuple of two is not reported", () => {
    expect(check(slot(`"&:hover"?: [{ color?: string }, { color?: string }];`)).findings).toEqual([]);
  });

  /** A tuple somewhere that is not a block shape at all — the rule must not reach it. */
  test("a tuple in an ordinary type is left alone", () => {
    const report = check({
      "Card.tsx":
        `export type Pair = { "&weird"?: [{ nothing?: string }] };\n` +
        `const panel = @@( color: red; );\nconst a = <div className={panel}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * **The KEY is what tells an allow-list from any other type, and the element cannot help.**
   *
   * Measured while reviewing this rule: of 34 ordinary field names tried — `x`, `y`, `content`,
   * `order`, `filter`, `all`, `width`, `color` — **all 34 are CSS property names**. So a test made
   * of the property list passes `{ x?: number; y?: number }`, and the first version of this rule
   * reported a JSON-LD `"@type"` and somebody's own `"&ref"` in files holding no block at all.
   *
   * A key is asked whether it is CSS instead: `&` has to continue as a selector does, and `@` has to
   * name an at-rule that may sit inside a rule.
   */
  const odd = (type: string) => ({
    "Odd.tsx": `export type Doc = ${type};\nconst a = <div className="x">y</div>;\nexport default a;\n`,
  });

  test("a JSON-LD `@type` holding a tuple is not an allow-list", () => {
    expect(check(odd(`{ "@type"?: [{ color?: string }] }`)).findings).toEqual([]);
  });

  test("an `&` key that is not a selector is not a state", () => {
    expect(check(odd(`{ "&ref"?: [{ x?: number; y?: number }] }`)).findings).toEqual([]);
  });

  test("an at-rule that cannot nest is not a state either", () => {
    expect(check(slot(`"@keyframes spin"?: [{ color?: string }];`)).findings).toEqual([]);
  });

  test.each([
    ["& .title"],
    ["&[data-on]"],
    ["& > span"],
    ["@media (min-width: 40rem)"],
    ["@supports (display: grid)"],
    ["@container (width > 20rem)"],
  ])("but %s is, and is reported", (key) => {
    const report = check(slot(`"${key}"?: [{ color?: string }];`));

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("state-is-a-tuple");
  });

  /**
   * **An allow-list must be a `type`, not an `interface`** — and that is not this rule's doing. An
   * interface gets no implicit index signature, so it is never assignable to `CssBlockShape` and
   * `CssBlock<Interface>` is a `TS2344` whatever is written inside it. Measured with the correct
   * array spelling and with no state at all: both are refused, and the type alias beside them is
   * clean. Asserted here so the limit is written down somewhere that runs.
   */
  test("an interface is refused as an allow-list, however it is spelled", () => {
    const iface = (state: string) =>
      check({
        "Card.tsx":
          `import type { CssBlock } from "@ramonda/css/properties";\n` +
          `export interface CardStyle { color?: string;${state} }\n` +
          `export function Card(props: { css?: CssBlock<CardStyle> }) { return <div className={props.css}>x</div>; }\n`,
      });

    expect(iface(` "&:hover"?: { color?: string }[];`).findings.map((one) => one.code)).toEqual([
      "allow-list-is-an-interface",
    ]);
    expect(iface("").findings.map((one) => one.code)).toEqual(["allow-list-is-an-interface"]);
  });
});

/**
 * An `interface` handed to `CssBlock` — the one refusal an author cannot act on.
 *
 * ## Why it needs a rule when the compiler already speaks
 *
 * Every other typed rule answers something TypeScript cannot ask, which is why `inOrder` lets the
 * two of them speak at one character. This one is the opposite: the compiler DOES report it, as
 * `TS2344`, and what it says is *Type 'CardStyle' is not assignable to type
 * `{ [nested: \`&${string}\`]: CssBlockShape[] }`*. That names an index signature the author never
 * wrote and never has to write, and it never says the word `interface`.
 *
 * The cause is TypeScript's own: an interface gets no implicit index signature, so it satisfies no
 * shape built out of one, whatever is inside it. Measured with the correct array spelling and with
 * no state at all — both refused, and the `type` beside them clean. There is nothing to fix inside
 * the interface, and an author reading `TS2344` would go looking there.
 *
 * So this rule REPLACES the compiler's word rather than joining it, which is the first time a typed
 * rule has had to.
 */
describe("an allow-list written as an interface", () => {
  const card = (shape: string) => ({
    "Card.tsx":
      `import type { CssBlock } from "@ramonda/css/properties";\n${shape}` +
      `export function Card(props: { css?: CssBlock<CardStyle> }) { return <div className={props.css}>x</div>; }\n`,
  });

  test("is reported, and says to use a type", () => {
    const report = check(card(`export interface CardStyle { color?: string }\n`));

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("allow-list-is-an-interface");
    expect(report.findings[0].message).toContain("CardStyle");
    expect(report.findings[0].message).toContain("type");
  });

  /** The whole point: two messages for one fault is what this replaces. */
  test("and the compiler's TS2344 goes with it", () => {
    const report = check(card(`export interface CardStyle { color?: string }\n`));

    expect(report.findings.map((one) => one.code)).not.toContain(2344);
  });

  test("a type alias is clean", () => {
    expect(check(card(`export type CardStyle = { color?: string };\n`)).findings).toEqual([]);
  });

  /** An interface is an ordinary thing to write. Only one handed to `CssBlock` is this fault. */
  test("an interface nobody hands to CssBlock is left alone", () => {
    const report = check({
      "Card.tsx":
        `export interface Other { color?: string }\n` +
        `export type CardStyle = { color?: string };\n` +
        `const panel = @@( color: red; );\nconst a = <div className={panel}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });
});

/**
 * The rules that need a `ts.Program`, which is what makes them different from every rule in
 * `rules.ts` — those read a parsed block and nothing else.
 *
 * Both answer a question a stylesheet cannot: what a caller was PROMISED. The promise is the prop's
 * type, so the promise and the block are readable at once, in one file, by one pass.
 */
describe("a style prop nobody uses", () => {
  const card = (body: string, prop = "CssBlock") =>
    check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: ${prop} }) {\n${body}\n}\n`,
      "Use.tsx": `import { Card } from "./Card";\nconst a = <Card />;\nexport default a;\n`,
    });

  test("a prop that takes a block and never reaches one is reported", () => {
    const report = card(`  return <div className={@@( color: red; )}>x</div>;`);

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("style-prop-never-used");
    expect(report.findings[0].file).toContain("Card.tsx");
  });

  test("spread into a block, it is quiet", () => {
    expect(card(`  return <div className={@@( color: red; ...$(props.css); )}>x</div>;`).findings).toEqual([]);
  });

  /** The false report the FORWARD walk gave, which is why the pass runs backward from the spread. */
  test("reached through a local, it is quiet", () => {
    expect(card(`  const mine = props.css;\n  return <div className={@@( ...$(mine); )}>x</div>;`).findings).toEqual(
      [],
    );
  });

  test("handed on to another component's style prop, it is quiet", () => {
    const report = check({
      "Inner.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Inner(props: { titleCss?: CssBlock }) { return <div className={@@( ...$(props.titleCss); )}>x</div>; }\n`,
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\nimport { Inner } from "./Inner";\n` +
        `export function Card(props: { titleCss?: CssBlock }) { return <Inner titleCss={props.titleCss} />; }\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * Found by the OTHER tests, not by this one: seven of the allow-list tests above started failing
   * the moment this rule arrived, because a component with no styles of its own puts the prop
   * straight on the element and never spreads it. It has its own test now so it cannot regress
   * quietly.
   */
  test("put straight on an element, it is quiet", () => {
    expect(card(`  return <div className={props.css}>x</div>;`).findings).toEqual([]);
  });

  test("used for something that is not a style, it is still reported", () => {
    const report = card(`  console.log(props.css);\n  return <div className={@@( color: red; )}>x</div>;`);

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("style-prop-never-used");
  });

  /**
   * A destructured prop is TWO declarations of one thing — the binding and the signature it came
   * from — and they are different symbols. Asking about one alone reported the other.
   */
  test("destructured, it is one subject and not two", () => {
    const used = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card({ css }: { css?: CssBlock }) { return <div className={@@( ...$(css); )}>x</div>; }\n`,
    });

    expect(used.findings).toEqual([]);
  });

  test("and destructured but unused, it is reported ONCE", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card({ css }: { css?: CssBlock }) { return <div className={@@( color: red; )}>x</div>; }\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("style-prop-never-used");
  });

  /**
   * Destructured in the BODY, so the signature comes first in source order and the binding second —
   * and it is the binding the block uses. Reported unless the group is read as a whole.
   */
  test("destructured in the body, where the first declaration is not the used one", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: CssBlock }) {\n` +
        `  const { css } = props;\n` +
        `  return <div className={@@( ...$(css); )}>x</div>;\n}\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * **The shape every real component in this repository has, and the one the fixtures did not.**
   *
   * Props arrive through a generic base class as `Readonly<P>`, and a homomorphic mapped type
   * synthesises a new symbol per property — so `this.props.css` and the `css` it was declared as
   * are two symbols for one thing. Measured on the real shape: identical symbol 0 times, shares a
   * declaration 1. Comparing symbols reported every style prop on every real component while every
   * fixture above passed, which is why this one is written the long way.
   */
  test("props reached through a generic base class are the same prop", () => {
    const base =
      `export type RenderableProps<P> = Readonly<P> & { readonly key?: string };\n` +
      `export declare class Component<P = {}> { props: RenderableProps<P>; }\n`;

    const used = check({
      "base.ts": base,
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\nimport { Component } from "./base";\n` +
        `export class Card extends Component<{ css?: CssBlock }> {\n` +
        `  render() { return <div className={@@( ...$(this.props.css); )}>x</div>; }\n}\n`,
    });

    expect(used.findings).toEqual([]);

    const unused = check({
      "base.ts": base,
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\nimport { Component } from "./base";\n` +
        `export class Card extends Component<{ css?: CssBlock }> {\n` +
        `  render() { return <div className={@@( color: red; )}>x</div>; }\n}\n`,
    });

    expect(unused.findings).toHaveLength(1);
    expect(unused.findings[0].code).toBe("style-prop-never-used");
  });

  /**
   * **Six shapes a real component takes, each in both directions.**
   *
   * Written as a probe over a scratch project first, and three of them were FALSE REPORTS: a
   * renamed destructure, a prop handed to an ordinary function, and one read through a getter. The
   * fixtures above all declare their props inline and hand them straight to a block, which is the
   * one shape that never fails.
   */
  test("a renamed destructure is a use", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: CssBlock }) {\n` +
        `  const { css: mine } = props;\n` +
        `  return <div className={@@( ...$(mine); )}>x</div>;\n}\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("and when it is not used, the PROP is reported once — not the local as well", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: CssBlock }) {\n` +
        `  const { css: mine } = props;\n` +
        `  return <div className={@@( color: red; )}>{String(mine)}</div>;\n}\n`,
    });

    expect(report.findings.map((one) => one.code)).toEqual(["style-prop-never-used"]);
  });

  /** Handed to a plain function, which asking the POSITION's kind instead of its type would miss. */
  test("passed to an ordinary function that takes a block is a use", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `function wrap(b: CssBlock | undefined) { return <div className={@@( ...$(b); )}>y</div>; }\n` +
        `export function Card(props: { css?: CssBlock }) { return wrap(props.css); }\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("read through a getter is a use", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export class Card {\n` +
        `  props!: { css?: CssBlock };\n` +
        `  get mine() { return this.props.css; }\n` +
        `  render() { return <div className={@@( ...$(this.mine); )}>x</div>; }\n}\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * **A type of somebody else's that happens to be called `CssBlock`.**
   *
   * The extension carries this plugin and an editor opens it on every project there is, so a rule
   * that keys on a NAME reports in files that have never heard of this package. Measured on a
   * project declaring its own `type CssBlock = { className: string }` — it was reported.
   *
   * A compiled block is known by its BRAND, which is what a `unique symbol` is for: a look-alike
   * carries none, an import alias carries it, and a generated module re-exporting the real one
   * carries it too.
   */
  test("a type of the project's own, with the same name, is not a block", () => {
    const report = check({
      "Card.tsx":
        `type CssBlock = { className: string };\n` +
        `export function Card(props: { css?: CssBlock }) { return <div className="c">x</div>; }\n`,
      "Other.tsx": `const a = <div className={@@( color: red; )}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /** The control that guards every other prop in every project: this rule speaks about blocks only. */
  test("a prop that is not a block is never mentioned", () => {
    const report = check({
      "Card.tsx": `export function Card(props: { title?: string }) { return <div className={@@( color: red; )}>x</div>; }\n`,
    });

    expect(report.findings).toEqual([]);
  });
});

describe("a style prop the block overrides below the spread", () => {
  const card = (block: string, allows = `{ "padding-left"?: string }`) =>
    check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: CssBlock<${allows}> }) {\n` +
        `  return <div className={@@( ${block} )}>x</div>;\n}\n`,
    });

  test("a shorthand below the spread clears what the caller may send", () => {
    const report = card(`...$(props.css); padding: 8px;`);

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("style-prop-overridden");
    expect(report.findings[0].message).toContain("padding-left");
  });

  test("the same property below the spread is reported too", () => {
    const report = card(`...$(props.css); color: red;`, `{ color?: string }`);

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("style-prop-overridden");
  });

  test("above the spread it is quiet, and that is the order a slot is for", () => {
    expect(card(`padding: 8px; ...$(props.css);`).findings).toEqual([]);
  });

  test("a property the slot never promised is quiet", () => {
    expect(card(`...$(props.css); color: red;`).findings).toEqual([]);
  });

  /** A prop that promised nothing in particular cannot have a promise broken. */
  test("an unnarrowed block prop is quiet", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: CssBlock }) { return <div className={@@( ...$(props.css); padding: 8px; )}>x</div>; }\n`,
    });

    expect(report.findings).toEqual([]);
  });
});

/**
 * Spreading a block that might not be there.
 *
 * An optional prop — `css?: CssBlock` — is the ordinary shape for a style a caller MAY send, so it
 * is the shape a constrained prop has almost every time. The type used to refuse it while the
 * runtime had always skipped it, which is a type stricter than the thing it describes.
 */
describe("a spread of something that may be absent", () => {
  const spreading = (type: string) =>
    check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: ${type} }) {\n` +
        `  return <div className={@@( color: red; ...$(props.css); )}>x</div>;\n}\n`,
    });

  test("an optional block spreads", () => {
    expect(spreading("CssBlock").findings).toEqual([]);
  });

  test("and a conditional one, which is what `cond && block` is", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { on: boolean; css: CssBlock }) {\n` +
        `  return <div className={@@( color: red; ...$(props.on && props.css); )}>x</div>;\n}\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /** The refusal itself has to survive, or this loosening would have removed the check. */
  test("but something that is not a block is still refused", () => {
    const report = spreading("{ className: string }");

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("only a style block can be spread");
  });

  /**
   * **A BLOCK IS A STRING NOW, and a string is not a block.** Asked because it is the question the
   * change invites: if the type is `string & { … }`, has the brand stopped doing anything and is a
   * spread quietly taking whatever it is given?
   *
   * It has not, and each row below is a different way of arriving at a bare `string`. The last is
   * the one the brand buys that the old object shape could not even express: **concatenation loses
   * it**, so two blocks joined with a template cannot be handed to a spread and the merge cannot be
   * bypassed with `+`.
   */
  test.each([
    ["a bare `string`", "string"],
    ["a string literal type", `"r-c-red"`],
    ["a union with a string in it", "CssBlock | string"],
    ["`any`'s honest cousin, `unknown`", "unknown"],
  ])("a spread of %s is refused", (_what, type) => {
    const report = spreading(type);

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("only a style block can be spread");
  });

  /**
   * **Two findings, and they are two different faults on one line.** The spread refuses the joined
   * string because concatenation loses the brand; `blocks-joined-not-merged` says the join itself
   * was the mistake, whatever it was going to be used for. Both are kept on purpose — the typed
   * rules are left out of `inOrder`'s dedup for exactly this reason.
   */
  test("and two blocks joined with a template are refused, because concatenation loses the brand", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { a: CssBlock; b: CssBlock }) {\n` +
        `  return <div className={@@( ...$(\`\${props.a} \${props.b}\`); )}>x</div>;\n}\n`,
    });

    const said = report.findings.map((one) => one.message).join("\n");
    expect(said).toContain("only a style block can be spread");
    expect(said).toContain("mergeClassNames(a, b)");
    expect(report.findings).toHaveLength(2);
  });

  /**
   * **`className` takes any string, and that is not a hole in this.** A block is a string so it goes
   * there, and so does every other class name somebody writes — narrowing `className` on an
   * intrinsic element would refuse `className="lead"`.
   *
   * What narrows is the PROP a component declares. `css?: CssBlock<CardStyle>` refuses a property
   * the slot does not allow, and it refuses a bare `string` for the same reason a spread does; a
   * prop declared `string` narrows nothing, whatever it is called. See *a block a prop can
   * constrain*.
   */
  /**
   * **A PROP PUT STRAIGHT ON `className` IS A USE**, and it stopped being one when `css` went.
   *
   * `neverUsed` counts a JSX attribute as a use by NAME, because the prop's own type is a structural
   * shape this compiler may not import. `css` was that name; a block is a string now and goes on
   * `className`, which is the shape every component that forwards styles has. Reported as a prop
   * nobody used — a false report on the ordinary case, which is the one failure a checker does not
   * survive.
   */
  test("a prop put straight on `className` is used, and is not reported", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: CssBlock }) { return <div className={props.css}>x</div>; }\n`,
    });

    expect(report.findings.map((one) => one.code)).not.toContain("style-prop-never-used");
  });

  test("a component's own prop still refuses a bare string", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: CssBlock }) { return <div className={props.css}>x</div>; }\n`,
      "Use.tsx": `import { Card } from "./Card";\ndeclare const loose: string;\nconst a = <Card css={loose} />;\nexport default a;\n`,
    });

    expect(report.findings.length).toBeGreaterThan(0);
  });
});

/**
 * ~~A prop that takes only a static block.~~ **Every block is static now.**
 *
 * `StaticCssBlock` was the per-prop half of a setting: `ramonda.css.ts` could refuse a runtime
 * value for a whole project, and a component published to other projects could not rely on theirs,
 * so it said the same thing in its API. Both are gone, because a runtime value in a declaration is
 * refused everywhere — `hole-not-allowed` — and a refusal a caller cannot get past needs no second
 * spelling. `CssBlock` lost its second type parameter with it.
 *
 * What stays is the assertion that made the removal safe: a caller sending a runtime value is
 * refused, wherever in the block it stands, and told what to write instead.
 */
describe("a runtime value sent to a prop", () => {
  const calling = (block: string) =>
    check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: CssBlock }) { return <div className={props.css}>x</div>; }\n`,
      "Use.tsx":
        `import { Card } from "./Card";\n` +
        `class Host { brand = "red"; render() { return <Card css={@@( ${block} )} />; } }\n` +
        `export default Host;\n`,
    });

  test("a written value is quiet", () => {
    expect(calling(`color: red;`).findings).toEqual([]);
  });

  test.each([
    ["at the top level", `color: $(this.brand);`],
    ["inside a nested rule", `color: red;\n  &:hover { color: $(this.brand); }`],
    ["and inside a conditional group", `color: red;\n  when $(this.brand) { color: $(this.brand); }`],
  ])("one %s is refused, in the file that wrote it", (_what, block) => {
    const report = calling(block);

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("hole-not-allowed");
    expect(report.findings[0].file).toContain("Use.tsx");
  });

  /** The whole reason refusing one is affordable: a variant is still sayable without it. */
  test("a condition is not a runtime value, so a variant still goes through", () => {
    expect(calling(`color: red;\n  when $(this.brand) { color: blue; }`).findings).toEqual([]);
  });
});

/**
 * TWO BLOCKS JOINED INTO ONE STRING, where `merge` was meant.
 *
 * A block is a string, so a browser takes the join — and every class from both lands, with the
 * STYLESHEET breaking the tie instead of the call site. Measured through the real runtime:
 *
 *     base = padding-left: 40px    card = padding: 8px
 *     merge  panel r-cur-pointer r-disp-flex r-p-8px
 *     join   panel r-pl-40px r-cur-pointer r-disp-flex r-p-8px
 *
 * The brand already refuses a joined string where a BLOCK is wanted — asserted six ways in
 * `brand.types.test.ts` — but `className` takes a plain `string`, so the one place it matters is
 * the one place the type cannot speak.
 */
describe("two blocks joined into one string", () => {
  const card = (body: string) =>
    check({
      "Card.tsx":
        `const base = @@( padding-left: 40px; );\nconst card = @@( padding: 8px; );\n` +
        `declare const lead: string;\n` +
        `export const a = <div className={${body}}>x</div>;\n`,
    });

  test.each([
    ["a template", "`${base} ${card}`"],
    ["a `+`", "base + card"],
    ["a `+` chain with a separator between", 'base + " " + card'],
    ["an array joined", '[base, card].join(" ")'],
  ])("%s is reported", (_what, body) => {
    const report = card(body);

    expect(report.findings.map((one) => one.code)).toContain("blocks-joined-not-merged");
    expect(report.findings[0].message).toContain("mergeClassNames(a, b)");
  });

  /** And once, not once per operator — a `+` chain is one join however many `+` it holds. */
  /**
   * A `className` PROP joined with a block, which is the shape a splitting compiler made sharper.
   *
   * The rule counts BLOCKS, told apart by their brand, and a prop declared `string` carries none —
   * so a component that takes `className: string` and joins it was quiet. That is the ordinary way
   * a component is written when it does not use the block type, and it is where the merge never
   * runs: the caller's classes and the component's own both land, and the stylesheet decides alone.
   *
   * Told by the NAME, because the type cannot help: a block arriving as a `string` looks exactly
   * like a foreign class name, and reporting those is refused right below.
   */
  test.each([
    ["a template", "`${props.className} ${own}`"],
    ["a `+`", 'props.className + " " + own'],
    ["a bare className variable", "`${className} ${own}`"],
  ])("a `className` prop joined with a block, with %s, is reported", (_what, body) => {
    const report = check({
      "Card.tsx":
        `const own = @@( padding-left: 40px; );\n` +
        `declare const className: string;\n` +
        `declare const props: { className: string };\n` +
        `export const a = <div className={${body}}>x</div>;\n`,
    });

    expect(report.findings.map((one) => one.code)).toContain("blocks-joined-not-merged");
  });

  test("a chain is one finding, not one per `+`", () => {
    expect(card('base + " " + card').findings).toHaveLength(1);
  });

  /**
   * **ONE block beside anything else is the shape the documentation teaches, and it is correct.**
   * A foreign class keys on itself, so merging it changes nothing — measured, the two give the same
   * string byte for byte. Reporting it would be a false report on the ordinary case.
   */
  test.each([
    ["a class of your own, in a template", "`lead ${card}`"],
    ["a class of your own, with `+`", 'lead + " " + card'],
    ["the same block twice, which is not two", "`${card} ${card}`"],
    ["a block alone", "card"],
    ["a merge, which is the answer", "merge(lead, base, card)"],
  ])("%s is not reported", (_what, body) => {
    const report = check({
      "Card.tsx":
        `const base = @@( padding-left: 40px; );\nconst card = @@( padding: 8px; );\n` +
        `declare const lead: string;\n` +
        `declare function merge(...parts: string[]): string;\n` +
        `export const a = <div className={${body}}>x</div>;\n`,
    });

    expect(report.findings.map((one) => one.code)).not.toContain("blocks-joined-not-merged");
  });
});

/**
 * `style-prop-overridden`, at the edges — the shapes a block really takes.
 *
 * The rule compares a spread with what is written BELOW it in the same group, and a block is more
 * than a flat list: it holds conditional groups, nested rules and more than one spread.
 */
describe("what counts as below the spread", () => {
  const card = (block: string, allows = `{ "padding-left"?: string; color?: string }`) =>
    check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { on: boolean; css?: CssBlock<${allows}> }) {\n` +
        `  return <div className={@@( ${block} )}>x</div>;\n}\n`,
    });

  const rules = (block: string) => card(block).findings.map((one) => one.code);

  test("a conditional group below the spread still clears", () => {
    expect(rules(`...$(props.css); when $(props.on) { padding: 8px; }`)).toEqual(["style-prop-overridden"]);
  });

  test("a conditional group ABOVE it does not", () => {
    expect(rules(`when $(props.on) { padding: 8px; } ...$(props.css);`)).toEqual([]);
  });

  test("a nested rule is its own group, so what is inside it is not below the outer spread", () => {
    expect(rules(`...$(props.css); &:hover { padding: 8px; }`)).toEqual([]);
  });

  /**
   * It never arises: a spread may stand only at a block's top level or inside `when $( … ) { … }`, because
   * a block carries the context its declarations were written in. `spread-out-of-place` is what
   * says so, and it says it first.
   */
  test("a spread cannot go inside a nested rule at all, so the question never arises", () => {
    expect(rules(`&:hover { ...$(props.css); padding: 8px; }`)).toContain("spread-out-of-place");
  });

  /**
   * A longhand below a shorthand the caller may send is NOT a fault: `padding` sets four sides and
   * a later `padding-left` replaces one of them, so what the caller sent still mostly stands. Only
   * a declaration that CLEARS theirs is reported.
   */
  test("a longhand below a spread that allows the shorthand is quiet", () => {
    expect(card(`...$(props.css); padding-left: 4px;`, `{ padding?: string }`).findings).toEqual([]);
  });

  /**
   * **Two spreads are two promises and one declaration is still one fault.** Written the other way
   * round first — every spread, then everything after it — and this reported the same `padding`
   * twice, at the same character.
   */
  test("two spreads: a declaration below both is reported once", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: {\n` +
        `  a?: CssBlock<{ "padding-left"?: string }>;\n` +
        `  b?: CssBlock<{ "padding-top"?: string }>;\n` +
        `}) {\n` +
        `  return <div className={@@( ...$(props.a); ...$(props.b); padding: 8px; )}>x</div>;\n}\n`,
    });

    expect(report.findings.map((one) => one.code)).toEqual(["style-prop-overridden"]);
    // and it names BOTH, because a later spread does not undo what an earlier one promised
    expect(report.findings[0].message).toContain("padding-left");
    expect(report.findings[0].message).toContain("padding-top");
  });
});

/**
 * The two ways a rule is told it is wrong, and the TYPED rules have to honour both.
 *
 * Every rule in `rules.ts` gets this for free — `checkBlock` filters the silenced ones and
 * `checkedSource` drops the ignored ones. The typed rules take neither path, so a rule with no
 * escape hatch is what they were until this was asserted.
 */
describe("silencing a typed rule", () => {
  const unused =
    `import type { CssBlock } from "@ramonda/css/properties";\n` +
    `export function Card(props: { css?: CssBlock }) {\n` +
    `  return <div className={@@( color: red; )}>x</div>;\n}\n`;

  test("it is reported when nothing says otherwise", () => {
    expect(check({ "Card.tsx": unused }).findings.map((one) => one.code)).toEqual(["style-prop-never-used"]);
  });

  test("switched off by id in ramonda.css.ts, it is quiet", () => {
    const report = check({
      "Card.tsx": unused,
      "ramonda.css.ts": `export default { rules: { "style-prop-never-used": "off" } };\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("and the other typed rule is switched off the same way", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: CssBlock<{ "padding-left"?: string }> }) {\n` +
        `  return <div className={@@( ...$(props.css); padding: 8px; )}>x</div>;\n}\n`,
      "ramonda.css.ts": `export default { rules: { "style-prop-overridden": "off" } };\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("the ignore directive covers the next line, and says who took responsibility", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(\n` +
        `  // ramonda-css-ignore the prop is forwarded by a wrapper this file cannot see\n` +
        `  props: { css?: CssBlock },\n` +
        `) {\n` +
        `  return <div className={@@( color: red; )}>x</div>;\n}\n`,
    });

    expect(report.findings).toEqual([]);
    expect(report.exempted).toHaveLength(1);
    expect(report.exempted[0].reason).toContain("forwarded by a wrapper");
  });
});

/**
 * A component that declares a style prop and holds NO block of its own.
 *
 * It is an ordinary shape — a wrapper that only hands its prop on — and it has no overlay, so it
 * is in none of the per-file maps the block pass fills. Both halves are asserted: that the rule
 * still speaks there, and that the author can still tell it it is wrong.
 */
describe("a style prop in a file with no block", () => {
  const wrapper = (extra = "") =>
    `import type { CssBlock } from "@ramonda/css/properties";\n` +
    `export function Card(${extra}props: { css?: CssBlock }) {\n` +
    `  return <div className="card">x</div>;\n}\n`;

  test("it is still reported", () => {
    expect(check({ "Card.tsx": wrapper() }).findings.map((one) => one.code)).toEqual(["style-prop-never-used"]);
  });

  test("and the ignore directive still silences it", () => {
    const report = check({
      "Card.tsx": wrapper(`\n  // ramonda-css-ignore a wrapper this file cannot see spreads it\n  `),
    });

    expect(report.findings).toEqual([]);
    expect(report.exempted).toHaveLength(1);
  });

  test("and so does the config", () => {
    const report = check({
      "Card.tsx": wrapper(),
      "ramonda.css.ts": `export default { rules: { "style-prop-never-used": "off" } };\n`,
    });

    expect(report.findings).toEqual([]);
  });
});

/**
 * What a typed finding must NOT do to the diagnostics around it.
 *
 * Both were found by building one file where a typed finding and a TypeScript one land on the same
 * character — a component that takes a block and passes one on, which is the ordinary shape for a
 * wrapper.
 */
describe("a typed rule beside the compiler", () => {
  const passing =
    `import type { CssBlock } from "@ramonda/css/properties";\n` +
    `declare function Inner(p: { css?: CssBlock<{ color?: string }> }): JSX.Element;\n` +
    `export function Card(props: { css?: CssBlock<{ "padding-left"?: string }> }) {\n` +
    `  return <Inner css={@@( ...$(props.css); padding: 8px; )} />;\n}\n`;

  /**
   * `padding` is refused by the receiving slot AND clears what this component's caller may send.
   * Two different faults at one character, and the dedup between rules and the compiler used to
   * drop the compiler's — so a real type error disappeared behind a rule that never said it.
   */
  test("it does not silence a TypeScript error at the same character", () => {
    const codes = check({ "Card.tsx": passing }).findings.map((one) => one.code);

    expect(codes).toContain("style-prop-overridden");
    expect(codes).toContain(2353);
  });

  /**
   * An ambient declaration has no body, so nothing in it can ever put a prop on an element —
   * reporting one is a fault the author cannot act on and cannot be right about.
   */
  test("a prop on an ambient declaration is never reported", () => {
    const said = check({ "Card.tsx": passing }).findings.filter((one) => one.code === "style-prop-never-used");

    expect(said).toEqual([]);
  });

  test("and an interface declared beside a component is not a subject either", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export interface CardProps { css?: CssBlock }\n` +
        `export function Card(props: CardProps) { return <div className={@@( ...$(props.css); )}>x</div>; }\n`,
    });

    expect(report.findings).toEqual([]);
  });
});

/**
 * `match`, through a real `ts.Program` — the half a runtime test cannot reach.
 *
 * Three things are checked and each costs a parameter of the helper the virtual file writes: the
 * subject is the author's own expression, every key must be something the subject can hold, and
 * every arm's value is judged by the PROPERTY rather than by the call.
 */
describe("a match, type-checked", () => {
  const card = (block: string, field = `variant: "primary" | "secondary" = "primary"`) =>
    check({
      "Card.tsx": `class Card {\n  ${field};\n  render() {\n    return <div className={@@( ${block} )}>x</div>;\n  }\n}\nexport default Card;\n`,
    });

  test("arms the subject can hold are quiet", () => {
    expect(card(`color: match $(this.variant) { primary => red; secondary => blue; };`).findings).toEqual([]);
  });

  test("a key the subject can never hold is reported, at the key", () => {
    const report = card(`color: match $(this.variant) { primary => red; tertiary => blue; };`);

    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.findings[0].message).toContain("tertiary");
  });

  test("an arm's value is judged by the property, not by the call", () => {
    const report = card(`position: match $(this.variant) { primary => statik; secondary => absolute; };`);

    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.findings.map((one) => String(one.message)).join(" ")).toContain("statik");
  });

  test("a fault inside the SUBJECT is reported where it is written", () => {
    const report = card(`color: match $(this.varaint) { primary => red; };`);

    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.findings.map((one) => String(one.message)).join(" ")).toContain("varaint");
  });

  test("`_` needs no key the subject can hold", () => {
    expect(card(`color: match $(this.variant) { primary => red; _ => inherit; };`).findings).toEqual([]);
  });
});

/**
 * `narrower-after-a-whole-shorthand` across blocks — what the compiler cannot see, since a spread is
 * a value. The checker follows the spread to the block it names and reads what it sets, the way the
 * compiler reads its own block. Two whole shorthands, the narrower later, are both in `v` and no
 * order serves both; the merge warns about it in development, and this says it at the line.
 */
describe("a narrower whole shorthand after a wider one from another block", () => {
  const codes = (files: Record<string, string>) => check(files).findings.map((one) => one.code);

  test("through a spread in the same file", () => {
    expect(
      codes({
        "Card.tsx": `const base = @@( border: var(--x); );\nexport const card = @@( ...$(base); border-top: var(--y); );\n`,
      }),
    ).toContain("narrower-after-a-whole-shorthand");
  });

  test("through a spread of a block from another file", () => {
    expect(
      codes({
        "base.ts": `export const base = @@( font: caption; );\n`,
        "Card.tsx": `import { base } from "./base";\nexport const card = @@( ...$(base); font-variant: var(--v); );\n`,
      }),
    ).toContain("narrower-after-a-whole-shorthand");
  });

  const PACKAGE_MERGE = {
    "node_modules/@ramonda/css/index.d.ts": `export declare function mergeClassNames(...parts: unknown[]): string;\n`,
    "node_modules/@ramonda/css/package.json": `{ "name": "@ramonda/css", "types": "index.d.ts" }\n`,
  };

  test("but not when what they share is set again below", () => {
    expect(
      codes({
        "Card.tsx": `const base = @@( border-color: var(--x); );\nexport const card = @@( ...$(base); border-top: var(--y); border-top-color: red; );\n`,
      }),
    ).not.toContain("narrower-after-a-whole-shorthand");
  });

  test("two that only overlap, through a spread", () => {
    expect(
      codes({
        "Card.tsx": `const base = @@( border-color: var(--x); );\nexport const card = @@( ...$(base); border-top: var(--y); );\n`,
      }),
    ).toContain("narrower-after-a-whole-shorthand");
  });

  test("but not through an app's own function that happens to share the name", () => {
    expect(
      codes({
        "Card.tsx":
          `const mergeClassNames = (...parts: unknown[]) => parts.join(" ");\n` +
          `const base = @@( border: var(--x); );\nconst top = @@( border-top: var(--y); );\n` +
          `export const a = <div className={mergeClassNames(base, top)}>x</div>;\n`,
      }),
    ).not.toContain("narrower-after-a-whole-shorthand");
  });

  test("through mergeClassNames", () => {
    expect(
      codes({
        ...PACKAGE_MERGE,
        "Card.tsx":
          `import { mergeClassNames } from "@ramonda/css";\n` +
          `const base = @@( border: var(--x); );\nconst top = @@( border-top: var(--y); );\n` +
          `export const a = <div className={mergeClassNames(base, top)}>x</div>;\n`,
      }),
    ).toContain("narrower-after-a-whole-shorthand");
  });

  test.each([
    ["the other order, which the merge settles", "border-top: var(--y);", "border: var(--x);"],
    ["a narrower one that splits, whose pieces are stronger", "border: var(--x);", "border-top: 1px solid red;"],
    ["a longhand after it", "border: var(--x);", "border-top-color: red;"],
    ["a wider one that split", "border: 1px solid red;", "border-top: var(--y);"],
    ["two families that do not cover each other", "border: var(--x);", "padding: var(--p);"],
    // The block sets the family itself after the spread, and the merge clears the spread's whole one.
    ["a re-set of the family between them", "border: var(--x);", "border: 1px solid red; border-top: var(--y);"],
    // Of different importance: the important one is under the mirrored `i`, and it decides.
    ["an important wider one", "border: var(--x) !important;", "border-top: var(--y);"],
  ])("not for %s", (_what, first, second) => {
    expect(
      codes({ "Card.tsx": `const base = @@( ${first} );\nexport const card = @@( ...$(base); ${second} );\n` }),
    ).not.toContain("narrower-after-a-whole-shorthand");
  });
});

/**
 * `override-out-of-order` across blocks — what the merge could only warn about in development, with
 * no file and no line. Found by the second trial: a shared card with `@media print { border: none; }`,
 * spread into a block that sets `border-top-color` with no condition. The sheet emits the stronger
 * condition last, so the spread's one wins wherever both apply, whatever the author's order says.
 * Twelve build warnings went past, naming no file, and `npm run check` passed.
 */
describe("an override from another block that the sheet will not honour", () => {
  const found = (files: Record<string, string>) =>
    check(files).findings.filter((one) => one.code === "override-out-of-order");
  const BASE = `const card = @@( border: 1px solid red; @media print { border: none; } );\n`;

  test("a longhand after a spread whose shorthand is under a condition — at the longhand's line", () => {
    const findings = found({ "Card.tsx": `${BASE}export const accent = @@( ...$(card); border-top-color: blue; );\n` });
    expect(findings).toHaveLength(1);
    expect(findings[0].message).toContain("`border-top-color`");
    expect(findings[0].message).toContain("@media print");
    expect(findings[0].line).toBe(2);
  });

  test("a narrower shorthand, the trial's own second shape", () => {
    expect(
      found({ "Card.tsx": `${BASE}export const tint = @@( ...$(card); border-color: transparent; );\n` }),
    ).toHaveLength(1);
  });

  test("through a spread of a block from another file", () => {
    expect(
      found({
        "card.ts": `export ${BASE}`,
        "Accent.tsx": `import { card } from "./card";\nexport const accent = @@( ...$(card); border-top-color: blue; );\n`,
      }),
    ).toHaveLength(1);
  });

  test("through a spread of a spread", () => {
    expect(
      found({
        "Card.tsx": `${BASE}const panel = @@( ...$(card); );\nexport const accent = @@( ...$(panel); border-top-color: blue; );\n`,
      }),
    ).toHaveLength(1);
  });

  test("through mergeClassNames, told at the argument", () => {
    const findings = found({
      "node_modules/@ramonda/css/index.d.ts": `export declare function mergeClassNames(...parts: unknown[]): string;\n`,
      "node_modules/@ramonda/css/package.json": `{ "name": "@ramonda/css", "types": "index.d.ts" }\n`,
      "Card.tsx":
        `import { mergeClassNames } from "@ramonda/css";\n${BASE}const top = @@( border-top-color: blue; );\n` +
        `export const a = <div className={mergeClassNames(card, top)}>x</div>;\n`,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(4);
  });

  /** Told once per argument AND per rule, or an ignore on the first would hide the second. */
  test("two faults of one argument are two reports", () => {
    const { findings } = check({
      "node_modules/@ramonda/css/index.d.ts": `export declare function mergeClassNames(...parts: unknown[]): string;\n`,
      "node_modules/@ramonda/css/package.json": `{ "name": "@ramonda/css", "types": "index.d.ts" }\n`,
      "Card.tsx":
        `import { mergeClassNames } from "@ramonda/css";\n` +
        `const base = @@( border: var(--a, red); @media print { color: red; } );\n` +
        `const top = @@( border-top: var(--b, red); color: blue; );\n` +
        `export const a = <div className={mergeClassNames(base, top)}>x</div>;\n`,
    });
    const codes = findings.map((one) => one.code);
    expect(codes).toContain("override-out-of-order");
    expect(codes).toContain("narrower-after-a-whole-shorthand");
  });

  // Found by review: two spreads were never compared with each other, only a spread with what the
  // block writes itself — and the merge's dev warning, with no line, was all that was left.
  test("between two spreads in one block, at the later spread", () => {
    const findings = found({
      "Card.tsx":
        `const printable = @@( @media print { border: none; } );\nconst accent = @@( border-color: blue; );\n` +
        `export const card = @@( ...$(printable); ...$(accent); );\n`,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(3);
  });

  // Found by review: the block's own declarations were checked against spreads above them, but never
  // kept, so a spread BELOW one of them was compared with nothing.
  test("a spread below a conditioned declaration of the block's own", () => {
    const findings = found({
      "Card.tsx":
        `const card = @@( border-color: blue; );\n` +
        `export const page = @@(\n  @media print { border: none; }\n  ...$(card);\n);\n`,
    });
    expect(findings).toHaveLength(1);
  });

  /**
   * Under a SELECTOR too. The rule left selectors out, on the reasoning that specificity settles them —
   * which it does not between two of one weight, nor between one selector and itself.
   */
  describe("under a selector", () => {
    const after = (base: string, own: string) =>
      found({ "Card.tsx": `const base = @@( ${base} );\nexport const card = @@( ...$(base); ${own} );\n` });

    test.each([
      ["a wider property in a state as heavy", "&:hover { padding-left: 2px; }", "&:focus { padding: 9px; }"],
      [
        "the same state with no condition",
        "@media (min-width: 60rem) { &:hover { color: red; } }",
        "&:hover { color: blue; }",
      ],
      [
        "a state as heavy with no condition",
        "@media (min-width: 60rem) { &:hover { color: red; } }",
        "&:focus { color: blue; }",
      ],
    ])("%s", (_what, base, own) => {
      const findings = after(base, own);
      expect(findings).toHaveLength(1);
      expect(findings[0].line).toBe(2);
    });

    test("the same property in another state, with the rule to write here", () => {
      const [finding, ...others] = after("&:hover { color: red; }", "&:focus { color: blue; }");
      expect(others).toEqual([]);
      expect(finding.message).toContain("Set `color` under `&:hover:focus` too, for when both hold.");
    });

    test.each([
      ["the same state, wider, which the merge clears", "&:hover { padding-left: 2px; }", "&:hover { padding: 9px; }"],
      [
        "two shorthands that split, and a rule for both",
        "&:hover { border-top: 1px solid red; }",
        "&:focus { border: 2px solid blue; } &:hover:focus { border: 2px solid blue; }",
      ],
      [
        "what is set again below a `when`",
        "&:hover { padding-left: 2px; }",
        "&:focus { padding: 9px; when $(x) { color: red; } padding-left: 2px; }",
      ],
      [
        "breakpoints that never hold together",
        "@media (min-width: 64rem) { &:hover { color: red; } }",
        "@media (max-width: 40rem) { &:hover { color: blue; } }",
      ],
      [
        "a value chosen at run time, and a rule for both",
        "&:hover { color: red; }",
        "&:focus { color: $(x ? 'red' : 'blue'); } &:hover:focus { color: pink; }",
      ],
      ["one value in two states", "&:hover { color: red; }", "&:focus { color: red; }"],
      [
        "a nested rule set again below a `when`",
        "&:hover b { padding-left: 2px; }",
        "&:focus { & b { padding: 9px; } when $(x) { color: red; } & b { padding-left: 2px; } }",
      ],
      [
        "what the later block sets again",
        "&:hover { padding-left: 2px; }",
        "&:focus { padding: 9px; padding-left: 2px; }",
      ],
      ["what its own block cleared", "&:hover { padding-left: 2px; padding: 4px; }", "&:focus { padding: 4px; }"],
      [
        "a state over a condition, which it outweighs",
        "@media (min-width: 60rem) { color: red; }",
        "&:hover { color: blue; }",
      ],
      ["a heavier state", "&:hover { padding-left: 2px; }", "&.on:focus { padding: 9px; }"],
      ["no selector after a state, which loses in CSS too", "&:hover { padding-left: 2px; }", "padding: 9px;"],
    ])("but not %s", (_what, base, own) => {
      expect(after(base, own)).toHaveLength(0);
    });
  });

  /** Only one arm of a `match` is ever there, so none clears or answers for another. */
  test.each([
    [
      "one arm loses, whatever another sets",
      "@media (min-width: 40rem) { padding: 2px; }",
      "match $(k) { a => ( padding: 3px; ); _ => ( @media (min-width: 40rem) { padding: 4px; } ); }",
      1,
    ],
    [
      "one arm loses in a state",
      "&:hover { padding-left: 2px; }",
      "match $(k) { a => ( &:focus { padding: 9px; } ); _ => ( &:focus { padding-left: 2px; } ); }",
      1,
    ],
    [
      "what is set again below every arm",
      "&:hover { padding-left: 2px; }",
      "match $(k) { a => ( &:focus { padding: 9px; } ); _ => ( gap: 1px; ); } &:focus { padding-left: 2px; }",
      0,
    ],
    [
      "a longhand set again in every arm",
      "&:hover { padding-left: 2px; }",
      "&:focus { padding: 9px; } match $(k) { a => ( &:focus { padding-left: 2px; } ); _ => ( &:focus { padding-left: 2px; } ); }",
      0,
    ],
    [
      "a longhand set again in one arm only",
      "&:hover { padding-left: 2px; }",
      "&:focus { padding: 9px; } match $(k) { a => ( &:focus { padding-left: 2px; } ); _ => ( gap: 3px; ); }",
      1,
    ],
    [
      "a value set again by every answer",
      "&:hover { padding-left: 2px; }",
      "&:focus { padding: 9px; padding-left: match $(k) { a => 2px; _ => 2px; }; }",
      0,
    ],
    [
      "what stands below a `when` is read on",
      "@media print { padding: 2px; }",
      "& { when $(on) { gap: 1px; } } padding: 8px;",
      1,
    ],
    [
      "one of a `when` and its `else`",
      "&:hover { color: red; }",
      "when $(on) { &:focus { color: blue; } } else { gap: 1px; }",
      1,
    ],
    [
      "a longhand set again in a `when` and its `else`",
      "@media print { padding-left: 2px; }",
      "padding: 9px; when $(on) { @media print { padding-left: 1px; } } else { @media print { padding-left: 3px; } }",
      0,
    ],
    [
      "a longhand set again in a `when` alone",
      "@media print { padding-left: 2px; }",
      "padding: 9px; when $(on) { @media print { padding-left: 1px; } }",
      1,
    ],
    [
      "a longhand set again by both values of a choice",
      "@media print { padding-left: 2px; }",
      "padding: 9px; @media print { padding-left: $(on) ? 1px : 3px; }",
      0,
    ],
    [
      "a rule for both below a `when`",
      "&:hover { color: red; }",
      "&:focus { color: blue; } when $(on) { gap: 1px; } &:hover:focus { color: pink; }",
      0,
    ],
    [
      "a rule for both that opens with a `when`",
      "&:hover { color: red; }",
      "&:focus { color: blue; } &:hover:focus { when $(on) { gap: 1px; } color: pink; }",
      0,
    ],
    [
      "a `when` in a state says nothing about one whose name begins the same",
      "&.one { padding-left: 2px; }",
      "&.on { when $(on) { gap: 1px; } } &.two { padding: 9px; }",
      1,
    ],
  ])("%s", (_what, base, own, reports) => {
    expect(
      found({
        "Card.tsx": `declare const k: "a" | "b";\ndeclare const on: boolean;\nconst base = @@( ${base} );\nexport const card = @@( ...$(base); ${own} );\n`,
      }),
    ).toHaveLength(reports);
  });

  test.each([
    // Two reports in the third and the fourth: over the spread, and over the block's own guarded rule.
    ["a spread in one branch and the override in the other", "when $(on) { ...$(base); } else { color: blue; }", 0],
    [
      "the same beside a `when` inside the branch",
      "when $(on) { when $(two) { gap: 1px; } ...$(base); } else { color: blue; }",
      0,
    ],
    [
      "a guarded one clears nothing outside it, below a `when` inside the branch",
      "...$(base); when $(on) { when $(two) { gap: 1px; } @media print { color: red; } } color: blue;",
      2,
    ],
    [
      "and below a `match` inside the branch",
      "...$(base); when $(on) { match $(k) { a => ( gap: 1px; ); _ => ( gap: 2px; ); } @media print { color: red; } } color: blue;",
      2,
    ],
    ["a `match` with no arms", "...$(base); match $(k) { } color: blue;", 1],
    [
      "a `when` inside an arm",
      "match $(k) { a => ( when $(on) { gap: 1px; } ...$(base); ); _ => ( color: blue; ); }",
      0,
    ],
  ])("%s", (_what, card, reports) => {
    expect(
      found({
        "Card.tsx": `declare const k: "a" | "b";\ndeclare const on: boolean;\ndeclare const two: boolean;\nconst base = @@( @media print { color: black; } );\nexport const card = @@( ${card} );\n`,
      }),
    ).toHaveLength(reports);
  });

  /** A bare number is a number in the virtual file, not a string, and it was read as a value nobody knows. */
  test.each([
    ["a shorthand of one number", "&:hover { padding: 0; }", "&:focus { padding: 8px; }", 1],
    ["two numbers", "&:hover { flex: 1; }", "&:focus { flex: 2; }", 1],
    ["a negative one", "&:hover { z-index: -1; }", "&:focus { z-index: 1; }", 1],
    ["one number twice", "&:hover { opacity: 1; }", "&:focus { opacity: 1; }", 0],
    ["one that splits after a whole shorthand", "margin: var(--a);", "margin-inline: 0;", 0],
    ["one color in two spellings", "&:hover { color: #FFF; }", "&:focus { color: #fff; }", 0],
    ["one keyword in two cases", "&:hover { color: currentColor; }", "&:focus { color: currentcolor; }", 0],
    [
      "conditions nested the other way round, which clear",
      "@media (hover: hover) { @media (min-width: 40rem) { &:hover { color: red; } } }",
      "@media (min-width: 40rem) { @media (hover: hover) { &:hover { color: blue; } &:focus { color: blue; } } }",
      0,
    ],
    [
      "one query on two lines, which clears",
      "@media (hover: hover) and\n  (pointer: fine) { color: red; }",
      "@media (hover: hover) and (pointer: fine) { color: blue; }",
      0,
    ],
    [
      "two conditions as strong",
      "@supports (display: grid) { color: red; }",
      "@supports (display: flex) { color: blue; }",
      1,
    ],
    [
      "two conditions as strong, and one value",
      "@supports (display: grid) { color: red; }",
      "@supports (display: flex) { color: red; }",
      0,
    ],
    [
      "two conditions as strong, a whole shorthand and one that splits",
      "@supports (display: grid) { border: var(--x, red); }",
      "@supports (display: flex) { border: 1px solid red; }",
      0,
    ],
    [
      "two conditions as strong, one that splits and a whole one",
      "@supports (display: grid) { border: 1px solid red; }",
      "@supports (display: flex) { border-top: var(--x, red); }",
      1,
    ],
    [
      "a condition and its `not`",
      "@supports not (display: grid) { color: red; }",
      "@supports (display: grid) { color: blue; }",
      0,
    ],
    [
      "a media query and its `not`",
      "@media (hover: hover) { color: red; }",
      "@media not (hover: hover) { color: blue; }",
      0,
    ],
    [
      "a medium and its `not`",
      "@media not print { color: red; }",
      "@media print and (hover: hover) { color: blue; }",
      0,
    ],
    [
      "a condition and the `not` of another",
      "@supports not (display: grid) { color: red; }",
      "@supports (display: flex) { color: blue; }",
      1,
    ],
    [
      "two conditions never both there",
      "@media (prefers-color-scheme: dark) { color: red; }",
      "@media (prefers-color-scheme: light) { color: blue; }",
      0,
    ],
    [
      "conditions nested the other way round, which tie",
      "@media print { @supports (display: grid) { &:hover { color: red; } } }",
      "@supports (display: grid) { @media print { &:focus { color: blue; } } }",
      1,
    ],
  ])("as the sheet has it: %s", (_what, base, card, reports) => {
    expect(
      found({ "Card.tsx": `const base = @@( ${base} );\nexport const card = @@( ...$(base); ${card} );\n` }),
    ).toHaveLength(reports);
  });

  test("a `when` inside a state does not end the reading of the block", () => {
    expect(
      found({
        "Card.tsx": `${BASE}declare const on: boolean;\nexport const a = @@( ...$(card); &:hover { when $(on) { color: red; } } border-top-color: blue; );\n`,
      }),
    ).toHaveLength(1);
  });

  test.each([
    ["after a longhand it sets", "transition-duration: 1s;", "-webkit-transition: none;", 1],
    ["under a condition, then `all`", "@media print { -webkit-transition: none; }", "all: unset;", 1],
    ["before a longhand it sets", "-webkit-transition: none;", "transition-duration: 1s;", 0],
    ["before the standard form", "-webkit-transition: none;", "transition: none;", 0],
  ])("a prefixed shorthand %s", (_what, base, own, reports) => {
    expect(
      found({ "Card.tsx": `const base = @@( ${base} );\nexport const card = @@( ...$(base); ${own} );\n` }),
    ).toHaveLength(reports);
  });

  // And the block's own two declarations are the COMPILER's to compare — said once, not twice.
  test("but two of the block's own declarations are reported once, by the compiler", () => {
    expect(
      found({
        "Card.tsx": `const card = @@( color: red; );\nexport const page = @@( ...$(card); @media print { border: none; } border-color: blue; );\n`,
      }),
    ).toHaveLength(1);
  });

  test("and under a WEAKER condition than the spread's", () => {
    expect(
      found({
        "Card.tsx":
          `const base = @@( @media (min-width: 60rem) { padding: 2rem; } );\n` +
          `export const card = @@( ...$(base); @media (min-width: 40rem) { padding-left: 1rem; } );\n`,
      }),
    ).toHaveLength(1);
  });

  test.each([
    [
      "the other order: the spread with no condition, this one under it",
      "color: red;",
      "@media print { color: blue; }",
    ],
    ["both under the same condition", "@media print { color: red; }", "@media print { color: blue; }"],
    ["properties that do not touch", "@media print { border: none; }", "color: blue;"],
    // A selector adds specificity, which settles it before the sheet's order does.
    ["a spread's rule under a selector", "&:hover { color: red; }", "color: blue;"],
    // Of different importance: importance decides, whatever the conditions.
    ["an important one after it", "@media print { color: red; }", "color: blue !important;"],
  ])("not for %s", (_what, first, second) => {
    expect(
      found({ "Card.tsx": `const base = @@( ${first} );\nexport const card = @@( ...$(base); ${second} );\n` }),
    ).toEqual([]);
  });
});

/**
 * §17: a `$` token is a `var()` to the sheet, so a shorthand holding one reaches it WHOLE — in a
 * spread's block and in the block after it. The virtual file writes it as a property access,
 * `__vars.border.thin`, or inside a template when it is part of a value, and the walk read only
 * string literals, so these went unreported.
 *
 * The project declares its variables the way codegen does: its properties module exports one name per group.
 */
describe("a `$` token in a whole shorthand from another block", () => {
  const PROPS =
    `export * from ${JSON.stringify(join(PACKAGE, "src", "properties"))};\n` +
    `export declare const $border: { thin: string; top: string };\nexport declare const $color: { a: string; b: string };\n`;
  const CONFIG =
    `import { kind } from ${JSON.stringify(join(PACKAGE, "dist", "config.js"))};\n` +
    `export default { tokens: {\n` +
    `  $border: kind("any", { thin: "1px solid red", top: "2px solid blue" }),\n` +
    `  $color: kind("color", { a: "#000", b: "#fff" }),\n} };\n`;
  const findings = (base: string, card: string) =>
    checkProject(
      project(
        {
          "props.ts": PROPS,
          "ramonda.css.ts": CONFIG,
          "Card.tsx": `const base = @@( ${base} );\nexport const card = @@( ...$(base); ${card} );\n`,
        },
        "./src/props.ts",
      ),
      // This fixture maps its own module in place of codegen's, so codegen's being absent is no news.
    ).findings.filter((one) => one.code !== "generated-module-stale");

  test("the project's variables resolve, so nothing else is reported", () => {
    expect(findings("border: $border.thin;", "border-top-color: $color.a;")).toEqual([]);
  });

  test.each([
    ["a variable in each", "border: $border.thin;", "border-top: $border.top;"],
    ["a variable as part of each value", "border: 2px solid $color.a;", "border-top: 1px solid $color.a;"],
    ["a variable as part of the wider one only", "border: 2px solid $color.a;", "border-top: $border.top;"],
  ])("is reported: %s", (_what, base, card) => {
    expect(findings(base, card).map((one) => one.code)).toEqual(["narrower-after-a-whole-shorthand"]);
  });

  test("two tokens in two states are two values, and one is one", () => {
    const codes = (base: string, card: string) => findings(base, card).map((one) => one.code);
    expect(codes("&:hover { color: $color.a; }", "&:focus { color: $color.b; }")).toEqual(["override-out-of-order"]);
    expect(codes("&:hover { color: $color.a; }", "&:focus { color: $color.a; }")).toEqual([]);
  });

  test("not for a longhand after it", () => {
    expect(findings("border: $border.thin;", "border-top-color: $color.a;")).toEqual([]);
  });
});

/**
 * §11: an allow-list's literal values, judged as CSS. A component narrowing its slot to
 * `"font-weight"?: "notexisting"` refused every caller and said nothing itself — the value is not
 * CSS, and only the component's author can fix it. Judged by the compiler's own value rules, so a
 * value is refused here exactly when it would be refused written in a block.
 */
describe("an allow-list value that is not CSS", () => {
  const card = (allows: string) =>
    check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `type CardStyle = ${allows};\n` +
        `export function Card(props: { css?: CssBlock<CardStyle> }) {\n` +
        `  return <div className={props.css}>x</div>;\n}\n`,
    }).findings;

  test("is reported, naming the value and the property", () => {
    const found = card(`{ "font-weight"?: "notexisting" | 600 }`).filter((one) => one.code === "allow-list-not-css");
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("notexisting");
    expect(found[0]?.message).toContain("font-weight");
  });

  test("and one in a nested state", () => {
    const found = card(`{ "&:hover"?: { color?: "blu" }[] }`).filter((one) => one.code === "allow-list-not-css");
    expect(found).toHaveLength(1);
  });

  /** A keyword in a third spelling: the rule refuses it from a caller, the type refuses the lower case (review, 2026-12-21). */
  test("and a keyword in a spelling no caller can send", () => {
    const found = card(`{ display?: "Flex" | "grid" }`).filter((one) => one.code === "allow-list-not-css");
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("Flex");
  });

  test.each([
    `{ "font-weight"?: 400 | 600; gap?: "8px" | "16px" }`,
    `{ color?: "red" | "var(--brand)" }`,
    `{ color?: "currentColor" | "Canvas" }`,
    `{ width?: string }`,
  ])("%s is not", (allows) => {
    expect(card(allows).map((one) => one.code)).not.toContain("allow-list-not-css");
  });
});

/** What the second review found in the cross-block and allow-list checks. */
describe("the cross-block check, second review", () => {
  const found = (files: Record<string, string>) =>
    check(files).findings.filter((one) => one.code === "narrower-after-a-whole-shorthand");

  test("a pair inside one block after a spread is the compiler's, and is said once", () => {
    const report = found({
      "Card.tsx": `const base = @@( color: red; );\nexport const card = @@( ...$(base); border: var(--x); border-top: var(--y); );\n`,
    });
    expect(report).toHaveLength(1);
  });

  test("a block spread a second time counts a second time", () => {
    const report = found({
      "Card.tsx":
        `const a = @@( border: var(--x); );\nconst b = @@( ...$(a); color: red; );\n` +
        `export const card = @@( ...$(a); border: 1px solid red; ...$(b); border-top: var(--y); );\n`,
    });
    expect(report).toHaveLength(1);
  });

  test("a guarded group clears only what stands under its own condition", () => {
    const report = found({
      "Card.tsx":
        `declare const on: boolean;\nconst base = @@( border: var(--x); );\n` +
        `export const card = @@( ...$(base); when $(on) { border: 1px solid red; } border-top: var(--y); );\n`,
    });
    expect(report.map((one) => one.code)).toEqual(["narrower-after-a-whole-shorthand"]);
  });
});

describe("the allow-list check, second review", () => {
  test("a literal that would change how the probe reads is not judged", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { css?: CssBlock<{ "background-image"?: "url(a;b.png)" }> }) {\n` +
        `  return <div className={props.css}>x</div>;\n}\n`,
    }).findings.map((one) => one.code);
    expect(report).not.toContain("allow-list-not-css");
  });
});

/**
 * A `style` attribute setting a token its declaration does not allow — the attribute's
 * half of `token-set-against-its-declaration`. Measured before: both spellings passed while
 * `toStyle` refused the same setting.
 */
describe("a `style` attribute setting a token", () => {
  const CONFIG =
    `import { kind } from ${JSON.stringify(join(PACKAGE, "dist", "config.js"))};\n` +
    `export default { tokens: { $color: kind("color", {\n` +
    `  sunken: "#f3f4f6",\n` +
    `  moving: { value: "#ffffff", range: ["#ffffff", "#111827"] },\n` +
    `}) } };\n`;
  const found = (jsx: string) => {
    const card = `export const Card = (on: boolean, v: string) => ${jsx};\n`;
    const out = checkProject(project({ "ramonda.css.ts": CONFIG, "Card.tsx": card })).findings;
    return out
      .filter((one) => one.code === "token-set-against-its-declaration")
      .map((one) => ({ column: one.column, message: one.message }));
  };

  test.each([
    ["an object key", `<p style={{ "--color-sunken": "red" }}>x</p>`, 62],
    ["an object key with a value from code", `<p style={{ "--color-sunken": v }}>x</p>`, 62],
    ["a string", `<p style="color: red; --color-sunken: red">x</p>`, 71],
    ["a string in braces", `<p style={"--color-sunken: red"}>x</p>`, 60],
  ])("a FIXED one is reported: %s, on the name", (_what, jsx, column) => {
    const [only, ...rest] = found(jsx);

    expect(rest).toEqual([]);
    expect(only.column).toBe(column);
    expect(only.message).toContain("`$color.sunken` is declared without a `range`");
  });

  test.each([
    ["a value outside it", `<p style={{ "--color-moving": "red" }}>x</p>`],
    ["one arm of a ternary outside it", `<p style={{ "--color-moving": on ? "#111827" : "red" }}>x</p>`],
  ])("a ranged one is reported for %s", (_what, jsx) => {
    expect(found(jsx).map((one) => one.message)).toEqual([expect.stringContaining("`red` is not in the `range`")]);
  });

  test.each([
    ["a value in the range", `<p style={{ "--color-moving": on ? "#111827" : "#ffffff" }}>x</p>`],
    ["a value from code for a ranged one", `<p style={{ "--color-moving": v }}>x</p>`],
    ["a name nobody declared", `<p style={{ "--brand": "red" }}>x</p>`],
    ["an ordinary property", `<p style={{ color: "red" }}>x</p>`],
  ])("nothing for %s", (_what, jsx) => {
    expect(found(jsx)).toEqual([]);
  });
});

/** The `style` attribute's half of `unknown-custom-property` — see `dollarRule.test.ts` for the block's. */
describe("a made-up custom property in a `style` attribute, with `unknownCustomProperties: false`", () => {
  const CONFIG =
    `import { kind } from ${JSON.stringify(join(PACKAGE, "dist", "config.js"))};\n` +
    `export default { tokens: { $color: kind("color", { moving: { value: "#fff", range: "any" } }) },\n` +
    `  externalCustomProperties: ["--mui-primary"], unknownCustomProperties: false };\n`;
  const found = (jsx: string) =>
    checkProject(project({ "ramonda.css.ts": CONFIG, "Card.tsx": `export const Card = () => ${jsx};\n` }))
      .findings.filter((one) => one.code === "unknown-custom-property")
      .map((one) => one.message.split(" is ")[0]);

  test.each([
    ["set as an object key", `<p style={{ "--brand": "red" }}>x</p>`, ["`--brand`"]],
    ["read in an object value", `<p style={{ color: "var(--brand)" }}>x</p>`, ["`--brand`"]],
    ["set and read in a string", `<p style="--a: red; color: var(--b)">x</p>`, ["`--a`", "`--b`"]],
  ])("is reported: %s", (_what, jsx, names) => {
    expect(found(jsx)).toEqual(names);
  });

  test.each([
    ["a token set by name", `<p style={{ "--color-moving": "red" }}>x</p>`],
    ["an outside name", `<p style={{ "--mui-primary": "red", color: "var(--mui-primary)" }}>x</p>`],
  ])("is not: %s", (_what, jsx) => {
    expect(found(jsx)).toEqual([]);
  });
});

/** `"same-block"` in a `style` attribute: the attribute is its own block — set and read there, or neither. */
describe('a made-up custom property in a `style` attribute, with `"same-block"`', () => {
  const CONFIG =
    `import { kind } from ${JSON.stringify(join(PACKAGE, "dist", "config.js"))};\n` +
    `export default { tokens: { $color: kind("color", { a: "#000" }) }, unknownCustomProperties: "same-block" };\n`;
  const found = (jsx: string) =>
    checkProject(project({ "ramonda.css.ts": CONFIG, "Card.tsx": `export const Card = () => ${jsx};\n` }))
      .findings.filter((one) => one.code === "unknown-custom-property")
      .map((one) => one.message.split(" and ")[0]);

  test("set and read in one attribute is allowed", () => {
    expect(found(`<p style={{ "--gap": "4px", padding: "var(--gap)" }}>x</p>`)).toEqual([]);
    expect(found(`<p style="--gap: 4px; padding: var(--gap)">x</p>`)).toEqual([]);
  });

  test("read without being set there is refused", () => {
    expect(found(`<p style={{ padding: "var(--gap)" }}>x</p>`)).toEqual(["`--gap` is read here"]);
  });
});

/** Review round 2, at the level of a project: what a `@@keyframes` sets, and one report per fault. */
describe("a registered property an animation sets, and a made-up name nothing sets", () => {
  test("a frame setting a registered property counts as setting it", () => {
    const card =
      `export const angle = @@property( syntax: "<angle>"; inherits: false; initial-value: 0deg; );\n` +
      `const turn = @@keyframes( from { $(angle): 0deg; } to { $(angle): 90deg; } );\n` +
      `export const dial = @@( transform: rotate(var($(angle))); animation: $(turn) 1s linear; );\n`;
    const found = checkProject(project({ "Card.tsx": card })).findings.map((one) => one.code);

    expect(found).not.toContain("registered-never-set");
  });

  test("a name the strict option refuses is not ALSO reported as set by nothing", () => {
    const found = checkProject(
      project({
        "ramonda.css.ts": `export default { unknownCustomProperties: false };\n`,
        "Card.tsx": `export const a = @@( padding: var(--nope); );\n`,
      }),
    ).findings.map((one) => one.code);

    expect(found).toEqual(["unknown-custom-property"]);
  });
});

/** Review round 4: the number-subject message's advice, followed, passes the type check. */
test("`match` over a word made in code — the advice for a number — is clean", () => {
  const card =
    `declare const n: number;\n` +
    `export const a = @@( padding: match $(n > 2 ? "large" : "small") { large => 8px; small => 2px; }; );\n`;

  expect(checkProject(project({ "Card.tsx": card })).findings).toEqual([]);
});

/**
 * A value CAST to a block, which the type cannot refuse and the runtime does not survive.
 *
 * A block prop takes only what `@@( … )` compiles to, and `tsc` refuses a plain object, a plain
 * string and an unconstrained block. A cast is the one way past it, and measured through
 * `mergeClassNames`: an object cast to a block throws `part.split is not a function` from inside the
 * render; a style string becomes the classes `color:` and `red;`; and a block or a class the prop's
 * allow-list refuses lands silently.
 */
describe("a value cast to a block", () => {
  const card = (body: string, file = "Card.tsx") =>
    check({
      [file]:
        `import type { CssBlock, StyleValue } from "@ramonda/css/properties";\n` +
        `import type { CssBlock as Css } from "@ramonda/css/properties";\n` +
        `type CardStyle = { gap?: "8px" | "16px" };\n` +
        `type CardCss = CssBlock<CardStyle>;\n` +
        `declare const anything: unknown;\n` +
        `declare const wide: CssBlock;\n` +
        `export const a = ${body};\n`,
    });

  /**
   * A block written in place and cast at once is the compiler's: the cast is the block's context, so
   * `gap: 4px` is checked against the allow-list and refused there (`TS2322`). The cast that gets
   * past is one of a block that was made somewhere else.
   */
  test("a block cast where it is written is refused by the type, not by this", () => {
    expect(card(`@@( gap: 4px; ) as CssBlock<CardStyle>`).findings.map((one) => one.code)).toEqual([2322]);
  });

  test.each([
    ["a plain object, through `unknown`", `({ gap: "2px" }) as unknown as CssBlock<CardStyle>`],
    ["a string of classes", `"r-g-16px" as CssBlock<CardStyle>`],
    ["a block held somewhere, narrowed by a cast", `wide as CssBlock<CardStyle>`],
    ["through an alias of the import", `anything as Css<CardStyle>`],
    ["through a type alias", `anything as CardCss`],
    ["to the brand the block is built on", `"color: red" as StyleValue`],
    ["to a list of blocks, which hands out each of them", `[anything] as CssBlock<CardStyle>[]`],
  ])("%s is reported", (_what, body) => {
    expect(card(body).findings.map((one) => one.code)).toEqual(["cast-to-a-block"]);
  });

  test("the old angle-bracket cast too, in a `.ts` file", () => {
    expect(card(`<CssBlock>anything`, "card.ts").findings.map((one) => one.code)).toEqual(["cast-to-a-block"]);
  });

  test.each([
    ["a block, written as one", `@@( gap: 8px; )`],
    ["a cast to something that is not a block", `anything as string`],
    ["`as const`", `["a", "b"] as const`],
  ])("%s is not reported", (_what, body) => {
    expect(card(body).findings.map((one) => one.code)).toEqual([]);
  });

  /**
   * The one place a block is MADE is `mergeClassNames`, and it is a cast — so a program that holds
   * this package's source rather than its declaration files, as a monorepo pointing `paths` at it
   * does, must not hear about it. Told by where the brand is declared: a cast inside that package.
   */
  test("the package's own `mergeClassNames`, in a program holding its source, is not reported", () => {
    const tsconfig = project({
      "Card.tsx": `import { mergeClassNames } from "@ramonda/css";\nexport const a = mergeClassNames("x");\n`,
    });
    const options = JSON.parse(readFileSync(tsconfig, "utf8"));
    options.compilerOptions.paths["@ramonda/css"] = [join(PACKAGE, "src", "index.ts")];
    writeFileSync(tsconfig, JSON.stringify(options));

    expect(checkProject(tsconfig).findings.filter((one) => one.code === "cast-to-a-block")).toEqual([]);
  });

  /** A project's own type of that NAME is not ours — the brand says which is which. */
  test("a look-alike named `CssBlock` is not reported", () => {
    const report = check({
      "Card.tsx": `type CssBlock = { className: string };\ndeclare const anything: unknown;\nexport const a = anything as CssBlock;\n`,
    });

    expect(report.findings).toEqual([]);
  });
});
