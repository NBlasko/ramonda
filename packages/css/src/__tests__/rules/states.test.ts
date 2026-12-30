import { checkBlock } from "../../compiler/rules";
import { describe, expect, test } from "vitest";
import { findBlocks } from "../../compiler/scan";
import { readBlock } from "../../compiler/read";

const findings = (css: string) => {
  const source = `const a = @@( ${css} );`;
  const [site] = findBlocks(source);
  return checkBlock(readBlock(source, site.open, "Card.tsx", { tolerant: true }).block, {}).map((one) => ({
    ...one,
    text: source.slice(one.at, one.at + one.length),
  }));
};
const rules = (css: string) => findings(css).map((one) => one.rule);

/**
 * A selector whose weight the stylesheet has no layer for — see `layerPathFor`. Each has another
 * spelling that says the same thing: a class or an attribute.
 */
describe("selector-weight", () => {
  test.each([
    ["an id on the element", "&#main { color: red; }"],
    ["an id above it", "#app & { color: red; }"],
    ["an id inside a function", "&:not(#main) { color: red; }"],
    ["one arm of a list", "&:hover, &#main { color: red; }"],
    [":where() on the element", "&:where(.on) { color: red; }"],
    [":where() above it", ":where(.dark) & { color: red; }"],
    [":where() around it", ":where(&):hover { color: red; }"],
    [":where() around it, for a child", ":where(&) > b { color: red; }"],
    ["more classes than there are layers", "&.a.b.c.d.e.f { color: red; }"],
    ["more types than there are layers", "& ul li a b { color: red; }"],
    ["under a condition", "@media (min-width: 40rem) { &#main { color: red; } }"],
  ])("%s is reported", (_what, css) => {
    expect(rules(css)).toEqual(["selector-weight"]);
  });

  test.each([
    ["a state", "&:hover { color: red; }"],
    ["a theme above it", ".dark & { color: red; }"],
    ["children of any kind", "& > * { margin: 0; }"],
    [":where() around a child", "& :where(p) { margin: 0; }"],
    ["a list whose arms weigh differently", "&:hover, &:focus-within .title { color: red; }"],
    ["as heavy as there are layers", "&.a.b.c.d.e { color: red; }"],
    ["the element alone, which is the block", "& { color: red; }"],
    ["a list whose arms do not name the element", "b, i { color: red; }"],
    ["a list where one arm does not", "&:hover, b { color: red; }"],
    ["a list in a list", "&:hover, &.on { & b, & i { color: red; } }"],
  ])("%s is not", (_what, css) => {
    expect(rules(css)).toEqual([]);
  });

  test("what adds no weight is told what to write, and only `:where()` is told to go", () => {
    expect(findings("&:where(.on) { color: red; }")[0].message).toContain("without `:where()`");
    for (const css of ["* + & { color: red; }", "&:has(> *) { color: red; }"]) {
      const [found] = findings(css);
      expect(found.rule).toBe("selector-weight");
      expect(found.message).not.toContain(":where()");
      expect(found.message).toContain("&:not(:first-child)");
    }
    expect(findings("&:hover, { color: red; }")[0].message).toContain("Take the comma out");
  });

  test.each(["& :-webkit-any(h1, h2)", "&:-moz-any(.on)", "&:hover { &:-webkit-any(.on)"])(
    "`%s` is told to be `:is()`",
    (open) => {
      const found = findings(`${open} { color: red; }${open.includes("{") ? " }" : ""}`);
      expect(found.map((one) => one.rule)).toEqual(["selector-weight"]);
      expect(found[0].message).toContain("Write `:is()`");
    },
  );

  test("nested, it is said once and at the selector that made it so", () => {
    const found = findings("&:hover { &#main { &:focus { color: red; } } }");
    expect(found.map((one) => one.rule)).toEqual(["selector-weight"]);
    expect(found[0].text).toBe("&#main");
  });
});

/** The parent is the list as `:is(…)`, which drops a pseudo-element: the rule styled nothing. */
describe("a rule nested in a list that names a pseudo-element", () => {
  test.each([
    ["&::before, &::after { &:hover { color: red; } }"],
    ["&.on, &::before { .dark & { color: red; } }"],
    ["& > b, &::after { @media print { &:first-child { color: red; } } }"],
  ])("%s is reported", (css) => {
    expect(rules(css)).toEqual(["rule-out-of-place"]);
  });

  test.each([
    ["one of them", "&::before { &:hover { color: red; } }"],
    ["the list itself", "&::before, &::after { & { color: red; } }"],
    ["a condition inside", "&::before, &::after { @media print { color: red; } }"],
    ["a list without one", "&:hover, &.on { &:focus { color: red; } }"],
  ])("%s is not", (_what, css) => {
    expect(rules(css)).toEqual([]);
  });
});

/**
 * Two selectors of ONE weight are in one layer, so what orders them there is the condition and the
 * breadth — never which was written later, which is what CSS goes by. Measured in all three engines:
 * `&:first-child { padding-left: 2px; } &:last-child { padding: 9px; }` gave 2px where CSS gives 9px.
 */
describe("override-out-of-order between two states of one weight", () => {
  test.each([
    ["a shorthand after its longhand", "&:hover { padding-left: 2px; } &:focus { padding: 9px; }"],
    ["a whole one after a split one", "&:hover { border: 1px solid red; } &:focus { border: var(--b); }"],
    [
      "a plain state after one under a condition",
      "@media (hover: hover) { &:hover { color: red; } } &:focus { color: blue; }",
    ],
    ["an ancestor's state", "&:hover { padding-left: 2px; } .dark & { padding: 9px; }"],
    ["the same child in two states", "& b:hover { padding-left: 2px; } & b:focus { padding: 9px; }"],
    [
      "two breakpoints that hold together",
      "@media (min-width: 40rem) { &:hover { color: red; } } @media (min-width: 20rem) { &:focus { color: blue; } }",
    ],
    [
      "two shorthands that overlap",
      "@media (min-width: 40rem) { &:hover { border-color: red; } } &:focus { border-top: 1px solid blue; }",
    ],
    ["two that overlap, one of them whole", "&:hover { border-color: red; } &:focus { border-top: var(--b); }"],
    [
      "a value chosen in code, whichever answer comes first",
      "&:hover { padding: $(t) ? 4px : var(--p); } &:focus { padding: var(--q); }",
    ],
    ["and the other way round", "&:hover { padding: $(t) ? var(--p) : 4px; } &:focus { padding: var(--q); }"],
    ["one attribute in any case", `&[data-x="a" i] { padding-left: 2px; } &[data-x="A"] { padding: 9px; }`],
    ["a wider whole shorthand", "&:hover { border-top: var(--a); } &:focus { border: var(--b); }"],
    ["a prefix after the standard name", "&:hover { transform: none; } &:focus { -webkit-transform: scale(2); }"],
    ["a state in a list of states", "&:hover, &.on { &:focus { padding-left: 2px; } } &.a:active { padding: 9px; }"],
    [
      "a container and the viewport",
      "@container (min-width: 40rem) { &:hover { color: red; } } @media (max-width: 30rem) { &:focus { color: blue; } }",
    ],
    [
      "one query of several",
      "@media (min-width: 40rem) { &:hover { color: red; } } @media (max-width: 20rem), (min-width: 30rem) { &:focus { color: blue; } }",
    ],
    ["a name in a list and on its own", "& :is(h1, h2) { padding-left: 1px; } & h1 { padding: 2px; }"],
    ["a language and its region", "&:lang(en) { margin-left: 1px; } &:lang(en-GB) { margin: 2px; }"],
    [
      "the first of its type, which may be any child",
      "&:first-of-type { padding-left: 1px; } &:nth-child(2) { padding: 2px; }",
    ],
    [
      "one set again under a condition of its own",
      "@media print { &:hover { color: red; } } &:focus { color: blue; @media (min-width: 40rem) { color: cyan; } }",
    ],
    ["an empty one and one with something beside it", "&:empty { color: red; } &:has(+ .x) { color: blue; }"],
    [
      "states of a pseudo-element, denied on the element",
      "&:not(:active)::-webkit-scrollbar-thumb:hover { gap: 1px; } &::-webkit-scrollbar-thumb:hover { color: red; } &::-webkit-scrollbar-thumb:active { color: blue; }",
    ],
    [
      "a rule for both in one arm of a list only",
      "&:hover, &.on { color: red; } &:focus { color: blue; } &:hover:focus { color: pink; }",
    ],
    ["two lists with an arm in common", "&:hover, &.on { color: red; } &:hover, &.off { color: blue; }"],
    ["one and not the two at once", "&:not(:hover:focus) { opacity: 0; } &:hover:active { opacity: 1; }"],
    [
      "two strings that differ past an escape",
      String.raw`&:hover { content: "a\"b, c"; } &:focus { content: "a\"b,c"; }`,
    ],
    [
      "a rule for any descendant that is not for both",
      ".dark &:hover { color: red; } .dark > &:focus { color: blue; } .dark &:hover:active { color: pink; }",
    ],
    [
      "a rule for both by one logical axis",
      "&:hover { padding: 1px; } &:focus { padding: 2px; } &:hover:focus { padding-inline: 3px; }",
    ],
    [
      "a choice with one important answer, which clears nothing important",
      "&:hover { padding-left: 1px !important; padding: $(x) ? 4px !important : 8px; } &:focus { padding-left: 3px !important; }",
    ],
    ["two whole shorthands, the wider one first", "&:hover { border: var(--a); } &:focus { border-top: var(--b); }"],
    ["one property by its two names", "&:hover { -webkit-appearance: none; } &:focus { appearance: auto; }"],
    ["a longer prefix denied", `&:not([href^="https"]) { color: red; } &[href^="http"] { color: blue; }`],
    [
      "the first child denied, and the first three",
      "&:not(:first-child) { color: red; } &:nth-child(-n+3) { color: blue; }",
    ],
    ["a region denied, and its language", "&:not(:lang(en-GB)) { color: red; } &:lang(en) { color: blue; }"],
    ["inside one thing and not inside another", "&:is(.dark *) { color: red; } &:not(.on *) { color: blue; }"],
    [
      "a condition and the `not` of more",
      "@supports not ((display: grid) and (gap: 1px)) { &:hover { color: red; } } @supports (display: grid) { &:focus { color: blue; } }",
    ],
    ["two addresses in two cases", "&:hover { mask: url(#AB1); } &:focus { mask: url(#ab1); }"],
    [
      "an important rule for one of them",
      "&:hover { color: red; } &:focus { color: blue; } &:hover:active { color: pink !important; }",
    ],
    [
      "prefixed ones, and a rule for both that is not",
      "&:hover { -webkit-user-select: none; } &:focus { -webkit-user-select: text; } &:hover:focus { user-select: text; }",
    ],
    ["a language and a prefix of it", `&[lang|="en"] { color: red; } &[lang^="en-g"] { color: blue; }`],
    ["a language and its start with a dash", `&[lang|="en"] { color: red; } &[lang^="en-"] { color: blue; }`],
    [
      "a rule another branch clears",
      "&:hover { color: red; } when $(off) { &:hover { color: gray; } } &:focus { color: blue; }",
    ],
    [
      "a rule for both by three sides of four",
      "&:hover { padding: var(--a); } &:focus { padding: var(--b); } &:hover:focus { padding-top: 1px; padding-right: 1px; padding-bottom: 1px; }",
    ],
    [
      "a rule for a direct child only",
      ".dark & { padding-left: 2px; } &:hover { padding: 9px; } .dark > &:hover { padding: 9px; }",
    ],
    ["a prefix and a longer one", `&[href^="http"] { color: red; } &[href^="https"] { color: blue; }`],
    ["a prefix and an ending", `&[href^="http"] { color: red; } &[href$=".pdf"] { color: blue; }`],
    [
      "a rule that asks for more in a list",
      "&:hover { color: red; } &:focus { color: blue; } &:hover:focus:is(b &) { color: pink; }",
    ],
    [
      "a rule for one arm of an `:is()` only",
      "&:is(:hover, :focus) { color: red; } &:active { color: blue; } &:hover:active { color: pink; }",
    ],
    ["one property in two states", "&:hover { color: red; } &:focus { color: blue; }"],
    [
      "one property in a state and an attribute",
      `&:focus-visible { color: red; } &[aria-invalid="true"] { color: blue; }`,
    ],
    [
      "a third rule under a condition",
      "&:hover { color: red; } &:focus { color: blue; } @media print { &:hover:focus { color: pink; } }",
    ],
    [
      "a third rule in a branch",
      "&:hover { color: red; } &:focus { color: blue; } when $(x) { &:hover:focus { color: pink; } }",
    ],
    [
      "a third rule about more",
      "&:hover { color: red; } &:focus { color: blue; } &:hover:focus:active { color: pink; }",
    ],
    [
      "a third rule that sets less",
      "&:hover { padding: 1px; } &:focus { padding: 2px; } &:hover:focus { padding-top: 3px; }",
    ],
    ["one arm of a list", "&:hover, &:focus b { padding-left: 2px; } &:focus { padding: 9px; }"],
  ])("%s is reported", (_what, css) => {
    expect(rules(css)).toEqual(["override-out-of-order"]);
  });

  test.each([
    ["one value in two states", "&:hover { color: red; } &:focus { color: red; }"],
    [
      "a third rule for when both hold",
      "&:hover { color: red; } &:focus { color: blue; } &:hover:focus { color: pink; }",
    ],
    [
      "a third rule in a list, above them",
      "&:focus:hover, &.on.big { padding: 1px; } &:hover { padding-left: 2px; } &:focus { padding: 9px; }",
    ],
    [
      "three states with `:not()`",
      "&:hover:not(:focus):not(:active) { color: red; } &:focus:not(:active) { color: blue; } &:active { color: pink; }",
    ],
    [
      "a rule for both, one per arm of the list",
      "&:hover, &.on { color: red; } &:focus { color: blue; } &:hover:focus { color: pink; } &.on:focus { color: pink; }",
    ],
    [
      "a rule for both in every branch",
      "&:hover { color: red; } &:focus { color: blue; } when $(x) { &:hover:focus { color: pink; } } else { &:hover:focus { color: cyan; } }",
    ],
    [
      "a rule for a theme and a state",
      ".dark & { color: white; } &:hover { color: blue; } .dark &:hover { color: pink; }",
    ],
    [
      "states of a pseudo-element, denied on it",
      "&::-webkit-scrollbar-thumb:hover:not(:active) { color: red; } &::-webkit-scrollbar-thumb:active { color: blue; }",
    ],
    [
      "a rule for both in the first one's branch",
      "when $(x) { &:hover { color: red; } &:hover:focus { color: pink; } } &:focus { color: blue; }",
    ],
    ["a rule for both in the later one's list", "&:hover { color: red; } &:focus, &:hover:focus { color: blue; }"],
    ["two at once and not the two at once", "&:not(:hover:focus) { opacity: 0; } &:hover:focus { opacity: 1; }"],
    ["one color in two spellings", "&:hover { color: #FFF; } &:focus { color: #ffffff; }"],
    ["one number in two spellings", "&:hover { opacity: .5; } &:focus { opacity: 0.5; }"],
    [
      "one list in two spellings",
      "&:hover { box-shadow: 0 0 1px red, 0 0 2px red; } &:focus { box-shadow: 0 0 1px red,0 0 2px red; }",
    ],
    ["one string in two spellings", `&:hover { quotes: "a" "b"; } &:focus { quotes: 'a' 'b'; }`],
    [
      "an important rule for both",
      "&:hover { color: red; } &:focus { color: blue; } &:hover:focus { color: pink !important; }",
    ],
    ["an important rule for every state", "color: green !important; &:hover { color: red; } &:focus { color: blue; }"],
    [
      "prefixed ones, and a prefixed rule for both",
      "&:hover { -webkit-user-select: none; } &:focus { -webkit-user-select: text; } &:hover:focus { -webkit-user-select: text; }",
    ],
    [
      "a rule for a child, where one is about any descendant",
      ".dark &:hover { color: red; } .dark > &:focus { color: blue; } .dark > &:hover:focus { color: pink; }",
    ],
    [
      "a rule for both by its logical sides",
      "&:hover { padding: 1px; } &:focus { padding: 2px; } &:hover:focus { padding-inline: 3px; padding-block: 2px; }",
    ],
    [
      "a rule for both that quotes a value otherwise",
      `&[data-x="a"] { color: red; } &:hover { color: blue; } &[data-x='a']:hover { color: green; }`,
    ],
    [
      "a rule for both that counts a child otherwise",
      "&:first-child { color: red; } &:hover { color: blue; } &:nth-child(1):hover { color: green; }",
    ],
    [
      "a rule for both of a physical side and a logical one",
      "&:hover { padding: 4px; } &:focus { padding-inline: 8px; } &:hover:focus { padding-inline: 8px; }",
    ],
    [
      "a rule for both that sets the logical side only",
      "&:hover { margin-left: 4px; } &:focus { margin-inline: 8px; } &:hover:focus { margin-inline: 8px; }",
    ],
    [
      "a rule for both by the later one's prefixed name",
      "&:hover { transition: color 1s; } &:focus { -webkit-transition: opacity 1s; } &:hover:focus { -webkit-transition: opacity 1s; }",
    ],
    [
      "a rule for both by the longhands of a logical border",
      "&:hover { border-block-start: var(--a); } &:focus { border-block-start: var(--b); } &:hover:focus { border-block-start-color: red; border-block-start-width: 1px; border-block-start-style: solid; }",
    ],
    [
      "heights that never meet",
      "@media (height < 40rem) { &:hover { color: red; } } @media (height >= 40rem) { &:focus { color: blue; } }",
    ],
    [
      "a height's `max-` below the other's `min-`",
      "@media (min-height: 40rem) { &:hover { color: red; } } @media (max-height: 30rem) { &:focus { color: blue; } }",
    ],
    [
      "a band of heights",
      "@media (min-height: 20rem) and (max-height: 39rem) { &:hover { color: red; } } @media (min-height: 40rem) { &:focus { color: blue; } }",
    ],
    [
      "two densities",
      "@media (min-resolution: 2dppx) { &:hover { color: red; } } @media (max-resolution: 1x) { &:focus { color: blue; } }",
    ],
    [
      "two shapes of a screen",
      "@media (aspect-ratio > 16 / 9) { &:hover { color: red; } } @media (aspect-ratio <= 16/9) { &:focus { color: blue; } }",
    ],
    [
      "one medium with `only`, and what it is not",
      "@media only screen { &:hover { color: red; } } @media not screen { &:focus { color: blue; } }",
    ],
    ["one choice in both", "&:hover { color: $(on) ? blue : gray; } &:focus-visible { color: $(on) ? blue : gray; }"],
    [
      "one `match` in both, which splits",
      "&:hover { padding: match $(k) { a => 1px; _ => 2px; }; } &:focus { padding: match $(k) { a => 1px; _ => 2px; }; }",
    ],
    ["an enabled control and the attribute", "&:enabled { color: red; } &[disabled] { color: blue; }"],
    ["a required one and none asked", "&:required { color: red; } &:not([required]) { color: blue; }"],
    ["one that is written in and the attribute", "&:read-write { color: red; } &[readonly] { color: blue; }"],
    ["a combinator spaced two ways", "&:has(>img) { padding: 0; } &:not(:has(> img)) { padding: 4px; }"],
    ["a state in capitals", "&:HOVER { color: red; } &:not(:hover) { color: blue; }"],
    ["an attribute in capitals", "&[DATA-ON] { color: red; } &:not([data-on]) { color: blue; }"],
    ["a theme and none of it", ".dark & { color: red; } &:not(.dark *) { color: blue; }"],
    [
      "a theme by its attribute, and none of it",
      `[data-theme="dark"] & { color: red; } &:not([data-theme="dark"] *) { color: blue; }`,
    ],
    ["a theme's state, and none of the theme", ".app .dark:hover & { color: red; } &:not(.dark *) { color: blue; }"],
    ["a child of one and no child of it", ".card > & { color: red; } &:not(.card > *) { color: blue; }"],
    ["a child it has and no such thing inside", "&:has(> img) { padding: 0; } &:not(:has(img)) { padding: 1px; }"],
    ["one of what it has none of", "&:has(> img) { padding: 0; } &:not(:has(img, video)) { padding: 1px; }"],
    [
      "a `@supports` with a comma in its value, and its `not`",
      "@supports (color: color-mix(in srgb, red, blue)) { &:hover { color: red; } } @supports not (color: color-mix(in srgb, red, blue)) { &:focus { color: blue; } }",
    ],
    [
      "one of two features, and neither",
      "@supports (display: grid) or (display: flex) { &:hover { color: red; } } @supports not ((display: grid) or (display: flex)) { &:focus { color: blue; } }",
    ],
    ["a prefix denied, and a longer one", `&:not([href^="http"]) { color: red; } &[href^="https"] { color: blue; }`],
    [
      "the first children denied, and the first",
      "&:not(:nth-child(-n+3)) { color: red; } &:first-child { color: blue; }",
    ],
    ["a language denied, and its region", "&:not(:lang(en)) { color: red; } &:lang(en-GB) { color: blue; }"],
    ["what is inside something, and what is not", "&:is(.dark *) { color: red; } &:not(.dark *) { color: blue; }"],
    [
      "a condition and its `not`",
      "@supports not (display: grid) { &:hover { color: red; } } @supports (display: grid) { &:focus { color: blue; } }",
    ],
    ["one value by its two names", "&:hover { -webkit-user-select: none; } &:focus { user-select: none; }"],
    ["an empty value and a prefix", `&[href^="http"] { color: red; } &[href=""] { color: blue; }`],
    ["two languages by `|=`", `&[lang|="en"] { color: red; } &[lang|="fr"] { color: blue; }`],
    ["a language and another by `|=`", `&[lang="en"] { color: red; } &[lang|="fr"] { color: blue; }`],
    [
      "a rule its branch clears",
      "&:hover { color: red; } when $(off) { &:hover { color: gray; } &:focus { color: gray; } }",
    ],
    [
      "a rule for both by its longhands",
      "&:hover { padding: var(--a); } &:focus { padding: var(--b); } &:hover:focus { padding-top: 1px; padding-right: 1px; padding-bottom: 1px; padding-left: 1px; }",
    ],
    ["its own marker and one inside", "&::marker { color: red; } & ::marker { color: blue; }"],
    ["two prefixes of one attribute", `&[href^="http"] { color: red; } &[href^="/"] { color: blue; }`],
    ["two endings of one attribute", `&[href$=".pdf"] { color: red; } &[href$=".zip"] { color: blue; }`],
    ["a value and a prefix it does not have", `&[href="/a"] { color: red; } &[href^="http"] { color: blue; }`],
    [
      "whole shorthands, and a rule for both that splits",
      "&:hover { padding: var(--x); } &:focus { padding: var(--y); } &:hover:focus { padding: 4px; }",
    ],
    [
      "a rule for both by what a state implies",
      "&:hover { color: red; } &:focus-visible { color: blue; } &:hover:focus { color: pink; }",
    ],
    [
      "a rule for both, one per arm of an `:is()`",
      "&:is(:hover, :focus) { color: red; } &:active { color: blue; } &:hover:active { color: pink; } &:focus:active { color: pink; }",
    ],
    ["an empty one and one with something in it", "&:empty { color: red; } &:has(.x) { color: blue; }"],
    ["now and before", "&:current { color: red; } &:past { color: blue; }"],
    ["a longhand after its shorthand", "&:hover { padding: 9px; } &:focus { padding-left: 2px; }"],
    ["a heavier one after", "&:hover { padding-left: 2px; } &.on:focus { padding: 9px; }"],
    ["a lighter one after, which loses in CSS too", "&.on:hover { padding-left: 2px; } &:focus { padding: 9px; }"],
    ["two children", "& > .title { padding-left: 2px; } & > .body { padding: 9px; }"],
    ["the element and a child", "&:hover { padding-left: 2px; } & .on { padding: 9px; }"],
    ["two pseudo-elements", "&::before { padding-left: 2px; } &::after { padding: 9px; }"],
    ["a state and its negation", "&:hover { padding-left: 2px; } &:not(:hover) { padding: 9px; }"],
    ["two states that exclude each other", "&:enabled { padding-left: 2px; } &:disabled { padding: 9px; }"],
    ["two values of one attribute", `&[data-size="s"] { padding-left: 2px; } &[data-size="m"] { padding: 9px; }`],
    [
      "conditions that exclude each other",
      "@media (prefers-color-scheme: dark) { &:hover { padding-left: 2px; } } " +
        "@media (prefers-color-scheme: light) { &:focus { padding: 9px; } }",
    ],
    ["importance, which decides first", "&:hover { padding-left: 2px !important; } &:focus { padding: 9px; }"],
    [
      "breakpoints that never hold together",
      "@media (min-width: 64rem) { &:hover { color: red; } } @media (max-width: 40rem) { &:focus { color: blue; } }",
    ],
    [
      "a child in two values of the element's attribute",
      `&[data-size="s"] .title { padding-left: 2px; } &[data-size="l"] .title { padding: 9px; }`,
    ],
    ["a child in two states of the element", "&:disabled b { padding-left: 2px; } &:enabled b { padding: 9px; }"],
    ["odd and even", "&:nth-child(odd) { padding-left: 2px; } &:nth-child(even) { padding: 9px; }"],
    ["the first and an even one", "&:first-child { padding-left: 2px; } &:nth-child(2n) { padding: 9px; }"],
    [
      "breakpoints that share an edge",
      "@media (width >= 40rem) { &:hover { color: red; } } @media (width < 40rem) { &:focus { color: blue; } }",
    ],
    [
      "one state under breakpoints that never hold together",
      "@media (min-width: 64rem) { &:hover { color: red; } } @media (max-width: 40rem) { &:hover { color: blue; } }",
    ],
    ["the two directions", "&:dir(ltr) { padding-left: 2px; } &:dir(rtl) { padding: 9px; }"],
    [
      "values of one attribute in a list",
      `&:is([data-size="s"], [data-size="xs"]) { padding-left: 2px; } &[data-size="m"] { padding: 9px; }`,
    ],
    ["a list denied inside a list", "&:not(:is(:hover, :focus)) { padding-left: 2px; } &:hover { padding: 9px; }"],
    ["two themes above it", `[data-theme="dark"] & { padding-left: 2px; } [data-theme="light"] & { padding: 9px; }`],
    ["a prefixed name `all` cleared", "&:hover { -webkit-transition: none; all: unset; } &:focus { all: unset; }"],
    [
      "one set again by every answer",
      "@media print { padding-left: 2px; } padding: 9px; @media print { padding-left: $(t) ? 1px : 3px; }",
    ],
    [
      "a value and its negation in other quotes",
      `&[data-open="true"] { padding-left: 2px; } &:not([data-open=true]) { padding: 9px; }`,
    ],
    ["two names in lists", "& :is(h1, h2) { padding-left: 1px; } & :is(p, ul) { padding: 2px; }"],
    ["two classes in lists", "& > :is(.title, .head) { padding-left: 1px; } & > :is(.body, .foot) { padding: 2px; }"],
    ["two names of the element itself", "&:is(button) { padding-left: 1px; } &:is(a) { padding: 2px; }"],
    ["two languages", "&:lang(en) { margin-left: 1px; } &:lang(fr) { margin: 2px; }"],
    ["a link and what is none", "&:link { padding-left: 1px; } &:not(:any-link) { padding: 2px; }"],
    ["an only child and a second", "&:only-child { padding-left: 1px; } &:nth-child(2) { padding: 2px; }"],
    [
      "a first child and the second of its type",
      "&:first-child { padding-left: 1px; } &:nth-of-type(2) { padding: 2px; }",
    ],
    ["a focus ring and no focus", "&:focus-visible { padding-left: 1px; } &:not(:focus) { padding: 2px; }"],
    [
      "a longhand set again in both branches",
      "@media print { padding-left: 2px; } padding: 9px; when $(x) { @media print { padding-left: 1px; } } else { @media print { padding-left: 3px; } }",
    ],
    [
      "a longhand set again however two choices fall",
      "@media print { padding-left: 2px; } padding: 9px; when $(x) { when $(y) { @media print { padding-left: 1px; } } else { @media print { padding-left: 4px; } } } else { @media print { padding-left: 3px; } }",
    ],
    ["the first and the rest", "&:first-child { padding-left: 2px; } &:nth-child(n+2) { padding: 9px; }"],
    ["the first three and the rest", "&:nth-child(-n+3) { padding-left: 2px; } &:nth-child(n+4) { padding: 9px; }"],
    [
      "an attribute missing and one set",
      `&:not([data-open]) { padding-left: 2px; } &[data-open="true"] { padding: 9px; }`,
    ],
    ["one name in two places", "& .header .title { padding-left: 2px; } & .footer .title { padding: 9px; }"],
    ["children reached differently", "& > li > b { padding-left: 2px; } & > p > b { padding: 9px; }"],
    ["two attributes that name", "& [data-title] { padding-left: 2px; } & [data-body] { padding: 9px; }"],
    [
      "one cleared in the branch around it",
      "when $(t) { when $(u) { &:hover { padding-left: 2px; } } &:hover { padding: 4px; } } &:focus { padding: 4px; }",
    ],
    ["a list denied", "&:not(.on, .off) { padding-left: 2px; } &.on { padding: 9px; }"],
    [
      "a longhand set again under the later one",
      "&:hover { padding-left: 2px; } &:focus { padding: 9px; padding-left: 2px; }",
    ],
    ["a longhand its own state cleared", "&:hover { padding-left: 2px; padding: 4px; } &:focus { padding: 4px; }"],
    [
      "one cleared in the same branch",
      "when $(t) { &:hover { padding-left: 2px; padding: 4px; } } &:focus { padding: 4px; }",
    ],
    ["properties that do not meet", "&:hover { padding-left: 2px; } &:focus { margin: 9px; }"],
  ])("%s is not", (_what, css) => {
    expect(rules(css)).toEqual([]);
  });

  /** One of two branches is taken, so no element carries both. */
  test.each([
    ["match", "match $(t) { a => ( &:hover { padding-left: 2px; } ); _ => ( &:focus { padding: 9px; } ); }"],
    ["when and else", "when $(t) { &:hover { padding-left: 2px; } } else { &:focus { padding: 9px; } }"],
    ["else when", "when $(t) { &:hover { padding-left: 2px; } } else when $(u) { &:focus { padding: 9px; } }"],
    [
      "a choice under a selector",
      "&.on { when $(t) { &:hover { padding-left: 2px; } } else { &:focus { padding: 9px; } } }",
    ],
    ["a condition, not a selector", "when $(t) { @media (min-width: 1px) { gap: 1px; } } else { gap: 2px; }"],
  ])("branches of one %s are not compared", (_what, css) => {
    expect(rules(css)).toEqual([]);
  });

  test.each([
    [
      "two choices, which can both be taken",
      "when $(t) { &:hover { padding-left: 2px; } } when $(u) { &:focus { padding: 9px; } }",
    ],
    ["a branch and what is above it", "&:hover { padding-left: 2px; } when $(t) { &:focus { padding: 9px; } }"],
    [
      "one cleared in another arm",
      "match $(t) { a => ( &:hover { padding-left: 2px; } ); _ => ( &:hover { padding: 4px; } ); } &:focus { padding: 9px; }",
    ],
    ["children counted by both", "&:nth-child(2n) { padding-left: 2px; } &:nth-child(3n) { padding: 9px; }"],
    ["two in one branch", "when $(t) { &:hover { padding-left: 2px; } &:focus { padding: 9px; } }"],
  ])("%s are", (_what, css) => {
    expect(rules(css)).toEqual(["override-out-of-order"]);
  });

  /** A frame is a moment: it has no weight, and frames are written out in order. */
  test("and frames are not compared", () => {
    const source = "const a = @@keyframes( from, to { padding-left: 2px; } to { padding: 9px; } );";
    const [site] = findBlocks(source);
    const { block } = readBlock(source, site.open, "Card.tsx", { tolerant: true });
    expect(checkBlock(block, { at: "keyframes" })).toEqual([]);
  });

  /** The change to write, which is right wherever the second one always sets as much as the first. */
  test.each([
    ["&:hover { color: red; } &:focus { color: blue; }", "Set the first `color` under `&:hover:not(:focus)` instead."],
    // An SVG attribute is read as it is written.
    [
      "& svg[viewBox]:hover { color: red; } & svg[viewBox]:focus { color: blue; }",
      "`& svg[viewBox]:hover:not(:focus)`",
    ],
    // What stands beside the theme is not in it.
    [".dark + & { color: red; } &:not(.dark *) { color: blue; }", "`.dark + &:is(.dark *)`"],
    ["&:hover { border-top: var(--a); } &:focus { border-block: var(--b); }", "for when both hold"],
    // One subject, and another answer.
    [
      "&:hover { color: $(on) ? blue : gray; } &:focus { color: $(on) ? gray : blue; }",
      "Set the first `color` under `&:hover:not(:focus)` instead.",
    ],
    // One text, and two values: `transition: 1s` sets a delay of 0s.
    [
      "&:hover { transition-delay: $(on) ? 1s : 2s; } &:focus { transition: $(on) ? 1s : 2s; }",
      "is written to override `transition-delay`",
    ],
    // The first of the two may be there with the second.
    [
      "@supports (display: grid) or (display: flex) { &:hover { color: red; } } @supports not (display: grid) { &:focus { color: blue; } }",
      "for when both hold",
    ],
    // Two heights a tall screen is over.
    [
      "@media (min-height: 20rem) { &:hover { color: red; } } @media (min-height: 20rem) and (max-height: 40rem) { &:focus { color: blue; } }",
      "for when both hold",
    ],
    // The later one is a child's only, and the first would lose the element further down.
    [
      ".dark:hover & { color: red; } .dark > &:active { color: blue; }",
      "Set `color` under `.dark:hover > &:active` too",
    ],
    // One card can stand in another, and `:not()` would ask for any card without the focus.
    [
      ".card:hover & { color: red; } .card:focus-within & { color: blue; }",
      "Set `color` under `.card:hover:focus-within &` too",
    ],
    [
      "& .item:hover .x { color: red; } & .item:focus-within .x { color: blue; }",
      "Set `color` under `& .item:hover:focus-within .x` too",
    ],
    // A parent is one element, so it can be denied.
    [
      ".card:hover > & { color: red; } .card:focus-within > & { color: blue; }",
      "Set the first `color` under `.card:hover:not(:focus-within) > &` instead.",
    ],
    ["&:hover { padding-left: 2px; } &:focus { padding: 9px; }", "first `padding-left` under `&:hover:not(:focus)`"],
    ["&:hover::before { color: red; } &:focus::before { color: blue; }", "`&:hover:not(:focus)::before`"],
    ["& > a:hover { color: red; } & > a:focus { color: blue; }", "`& > a:hover:not(:focus)`"],
    ["&:hover { color: red; } &:not(:disabled) { color: blue; }", "`&:hover:disabled`"],
    ["&:hover { color: red; } &.on:focus-within { gap: 1px; } &.on { color: blue; }", "`&:hover:not(.on)`"],
    ["&:hover { color: red; } when $(x) { &:focus { color: blue; } }", "`&:hover:focus` too, in the same branch, for"],
    [
      "@media print { &:hover { color: red; } } @media print { @supports (display: grid) { &:focus { color: blue; } } }",
      "too, under the same `@media print` and `@supports (display: grid)`, for when both hold.",
    ],
    ["&:hover ::before { color: red; } &:focus ::before { color: blue; }", "`&:hover:focus ::before` too"],
    [
      "&:hover { color: red; } @media print { &:hover { gap: 1px; } } &:focus { color: blue; }",
      "`&:hover:not(:focus)`",
    ],
    [
      "@supports (display: grid) { &:hover { color: red; } } @supports (display: flex) { &:focus { color: blue; } }",
      "`&:hover:focus` too, under the same `@supports (display: flex)`, for when both hold.",
    ],
    [
      "&:hover { border-color: red; } &:focus { border-top: 1px solid blue; }",
      "Set `border-top` under `&:hover:focus` too",
    ],
    [
      "&::-webkit-scrollbar-thumb:hover { color: red; } &::-webkit-scrollbar-thumb:active { color: blue; }",
      "`&::-webkit-scrollbar-thumb:hover:not(:active)`",
    ],
    [".dark & { color: white; } &:hover { color: blue; }", "`.dark &:not(:hover)`"],
    ["&:hover { color: white; } .dark & { color: blue; }", "Set `color` under `.dark &:hover` too"],
    [
      "&:hover, &:focus { color: red; } &:focus { color: blue; }",
      "Write `&:focus` as a rule of its own, out of `&:hover, &:focus`.",
    ],
    ["& a, & b { color: red; } & b { color: blue; }", "Write `& b` as a rule of its own, out of `& a, & b`."],
    [
      "&:hover, &:focus { color: red; } &:focus, &:hover { color: blue; }",
      "Write `&:hover` and `&:focus` as rules of their own, out of `&:hover, &:focus` and `&:focus, &:hover`.",
    ],
    // `:focus-visible:not(:focus)` is nothing: the ring would be gone for good, and nobody told.
    ["&:focus-visible { color: red; } &:focus { color: blue; }", "Set `color` under `&:focus-visible:focus` too"],
    [
      "&:nth-child(2) { color: red; } &:nth-child(even) { color: blue; }",
      "Set `color` under `&:nth-child(2):nth-child(even)` too",
    ],
    [".dark & { color: red; } .dark > & { color: blue; }", "Use `:not()` so that only one of the two holds."],
    [
      "&:hover { color: red; } &:-moz-focusring { color: blue; }",
      "Set `color` under `&:hover:-moz-focusring` too, for when both hold.",
    ],
    ["&:hover, &.on { color: red; } &:focus { color: blue; }", "Use `:not()`"],
    ["&.a.b.c.d:hover { color: red; } &.a.b.c.d:focus { color: blue; }", "Use `:not()`"],
  ])("`%s` is told what to write", (css, advice) => {
    const found = findings(css);
    expect(found.map((one) => one.rule)).toEqual(["override-out-of-order"]);
    expect(found[0].message).toContain(advice);
  });

  /** Denying one alone would let the first, now heavier, win over the other, and nothing would say so. */
  test("a state that fights two later ones is told to deny both", () => {
    const found = findings("&:hover { color: red; } &:focus { color: blue; } &:active { color: pink; }");
    expect(found.map((one) => /under `([^`]+)` instead/.exec(one.message)?.[1])).toEqual([
      "&:hover:not(:focus):not(:active)",
      "&:hover:not(:focus):not(:active)",
    ]);
  });

  /** A heavier selector wins over more than it did, and nothing reports what it turns round. */
  test.each([
    [
      "a heavier state",
      "&.on { color: red; } &:hover { color: blue; } &:focus { color: blue; } &.on:checked { color: pink; }",
    ],
    [
      "the later one's own condition",
      "&:hover { color: red; } &:focus { color: blue; @media print { color: black; } }",
    ],
  ])("nor is a spelling told that would win over %s", (_what, css) => {
    for (const { message } of findings(css)) expect(message).not.toMatch(/ under `[^`]+` (?:instead|too)/);
    expect(findings(css)).not.toEqual([]);
  });

  /** `ramonda-css-ignore` covers one line, and must not take the word about another with it. */
  test("two longhands that share nothing are two faults, and one and its shorthand are one", () => {
    const print = "@media print { &:hover { padding: 4px; } } ";
    expect(findings(`${print}&:focus { padding-top: 1px; padding-left: 2px; }`)).toHaveLength(2);
    expect(findings(`${print}&:focus { padding-top: 1px; padding: 2px; }`)).toHaveLength(1);
  });

  test("and the rule told for a list that names it too is taken", () => {
    expect(rules("& a { color: red; } & b { color: red; } & b { color: blue; }")).toEqual([]);
  });

  /** Each branch has a line of its own, and each of those may lose. */
  test.each([
    [
      "a `when` with no `else`",
      "&:hover { padding-left: 2px; } &:focus { padding: 9px; when $(x) { padding-left: 1px; } }",
      2,
    ],
    [
      "two branches of three",
      "&:hover { padding-left: 2px; } &:focus { padding: 9px; when $(x) { padding-left: 1px; } else when $(y) { color: red; } else { padding-left: 3px; } }",
      3,
    ],
  ])("a longhand set again in %s settles nothing", (_what, css, reports) => {
    expect(findings(css).map((one) => one.rule)).toEqual(Array(reports).fill("override-out-of-order"));
  });

  test.each([
    ["branches", "when $(a) { &:focus { color: blue; } } when $(b) { &:focus { color: green; } }"],
    [
      "conditions",
      "&:focus { color: blue; } @media print { &:focus { gap: 1px; } } when $(b) { &:focus { color: green; } }",
    ],
  ])("one state in two %s is two faults", (_what, css) => {
    expect(findings(`&:hover { color: red; } ${css}`)).toHaveLength(2);
  });

  test("where `:not()` would win over its own longhand, a rule for both is told", () => {
    const [found] = findings("&:hover { padding: 4px; padding-left: 8px; } &:focus { padding: 8px; }");
    expect(found.message).toContain("Set `padding` under `&:hover:focus` too");
  });

  /** `:not(:focus)` would make the first one heavier than the rule under the condition, which wins today. */
  test("nor is `:not()` offered where a later one wins by its condition", () => {
    const css = "&:hover { color: red; } &:focus { color: blue; } @media print { &:active { color: pink; } }";
    expect(findings(css)[0].message).toContain("Use `:not()` so that only one of the two holds.");
  });

  test("it names both, and stands on the one that will not win", () => {
    const [found] = findings("&:hover { padding-left: 2px; } &:focus { padding: 9px; }");
    expect(found.text).toBe("padding");
    expect(found.message).toContain("`&:hover`");
    expect(found.message).toContain("`&:focus`");
  });
});
