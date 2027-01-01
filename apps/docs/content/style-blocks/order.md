---
title: Which declaration wins
description: Two declarations of one property, and what decides between them — the later one, as in CSS, and where conditions or selectors differ, the more specific one.
section: Style blocks
order: 112
---

# Which declaration wins

Two declarations of the same property, and both apply. Plain CSS answers with whichever was written
last, and so does a block — under the same condition, **the later one wins**. That includes a
shorthand and its longhand: `padding: 8px; padding-left: 40px` leaves `40px` on the left, and written
the other way round, `padding` sets all four. [Shorthands](/style-blocks/shorthands) has the detail.

Where the two sit under **different** conditions, a block answers with a rule instead: **the more
specific case wins, whatever order you wrote it in.**

**A selector comes before all of that, and it is CSS's own rule**: the heavier selector wins, whatever
the conditions. [Two selectors](#two-selectors) has it.

## The four things that decide it

Between two declarations under the same selector, in this order:

```
1  a condition beats no condition          padding: 8px          then  @media … { padding: 40px }
2  a narrower max-width beats a wider one  max-width: 64rem      then  max-width: 40rem
3  a wider min-width beats a narrower one  min-width: 40rem      then  min-width: 64rem
4  a standard property beats its prefix    -webkit-box-shadow    then  box-shadow
```

So this does what you meant, and the order you wrote the two breakpoints in does not matter:

```tsx
const card = <div className={@@(
  padding: 8px;
  @media (min-width: 40rem) { padding: 16px; }
  @media (min-width: 64rem) { padding: 24px; }
)}>…</div>;
```

At 70rem the element gets `24px`. Not because that line is last, but because `64rem` is the narrower
case — write the three in any order and the answer is the same.

**Write them out of order and you are told.** A declaration that cannot override the one above it is
refused rather than quietly ignored:

> `padding` is written to override `@media (min-width: 64rem)` above it, and it will not — the
> stylesheet emits the rule that applies to a wider viewport first, so the earlier one wins wherever
> both apply. Write it above, or put it under the same condition.

## A prefix is a fallback, so it goes first

`-webkit-box-shadow` and `box-shadow` are the **same property** to the engine, so one of them has to
be written first and the other wins. The sheet always puts the prefixed one first, which is what a
prefixed fallback means and is the order you would write by hand:

```tsx
const card = @@(
  -webkit-box-shadow: 0 0 1px #0003;
  box-shadow: 0 0 9px #0003;
);
```

Written the other way round it is refused, because the sheet cannot give that order:

> `-webkit-box-shadow` is written to override `box-shadow` above it, and it will not — the
> stylesheet emits a vendor prefix before the standard property it is another name for, so the
> earlier one wins wherever both apply.

You rarely need one. This stylesheet is built on `@layer`, and every engine that has cascade layers
already has the unprefixed `transform`, `box-shadow`, `user-select` and `appearance`.

## Two conditions that can both be true

A stylesheet has one position for each rule, and two conditions that may hold at the same time each
want a different one. There is no order to give them, so it is refused:

```tsx expect-report:override-out-of-order
const card = @@(
  @supports (display: grid) { color: red; }
  @supports (display: flex) { color: blue; }
);
```

> `@supports (display: grid)` and `@supports (display: flex)` can both hold at once, and the
> stylesheet cannot be ordered for both — it has one position for each rule, and whichever the
> build reads first would win.

Conditions that **exclude** each other are fine, and they are most of what anybody writes — a colour
scheme, an orientation, a medium. No element is ever matched by both, so nothing has to be ordered:

```tsx
const card = @@(
  @media (prefers-color-scheme: light) { color: #111; }
  @media (prefers-color-scheme: dark) { color: #eee; }
);
```

## Two selectors

`&:hover` is heavier than the element alone, and `&.on:hover` is heavier than `&:hover`. **The heavier
one wins**, wherever it is written and whatever condition either is under, as in plain CSS:

```tsx
const card = @@(
  padding-left: 4px;
  &:hover { padding: 8px; }
  @media (min-width: 40rem) { padding-left: 24px; }
);
```

Hovered, the element has `8px` on the left at every width.

**Two selectors that weigh the same** cannot set one property to two values if both can hold at once:

```tsx expect-report:override-out-of-order
const field = @@(
  &:focus-visible { border-color: green; }
  &[aria-invalid="true"] { border-color: red; }
);
```

> `border-color` under `&[aria-invalid="true"]` is written to override `border-color` under
> `&:focus-visible`, and it may not: the two selectors weigh the same, so another block can decide which
> one wins. Set the first `border-color` under `&:focus-visible:not([aria-invalid="true"])` instead.

In plain CSS the later one wins. Here the stylesheet holds each rule once, for every block that uses it, so
the order of two rules is not one block's to decide. Say which state wins, with `:not()` on the other:

```tsx
const field = @@(
  &:focus-visible:not([aria-invalid="true"]) { border-color: green; }
  &[aria-invalid="true"] { border-color: red; }
);
```

Or give the moment when both hold a rule of its own. It is heavier than the two, so it wins wherever you
write it:

```tsx
const link = @@(
  &:hover { color: red; }
  &:focus { color: blue; }
  &:hover:focus { color: purple; }
);
```

Two states that never hold together, such as `:enabled` and `:disabled`, need neither. Nor do two that set
the same value.

**Three kinds of selector are refused**, because the stylesheet has no place for their weight:

| written | write instead |
|---|---|
| `&#main`, `#app &` — an id | a class or an attribute |
| `&:where(.on)`, `:where(.dark) &`, `* + &` — a selector on the element that adds no weight | the same without `:where()`, or a state such as `&:not(:first-child)` |
| `:-webkit-any(…)`, `:-moz-any(…)` | `:is(…)` |
| more than five classes, attributes and states, or more than three elements | a class, or a block, on the element itself |

A rule nested in a list that names a pseudo-element, such as `&::before, &::after { &:hover { … } }`,
is refused too, because a browser drops those selectors there. Write it under each one.

`& :where(p)` is allowed, because it is about another element. It weighs the same as that element's
own block, so set there only what the child does not set itself.

## A condition your code decides

`when $(…) { … }` is not a stylesheet condition at all — it is a group merged when the expression
holds, so the answer comes from the merge rather than from the sheet. **Later wins, which is the
order you wrote:**

```tsx
const card = (compact: boolean, loud: boolean) => @@(
  when $(compact) { color: red; }
  when $(loud) { color: blue; }
);
```

With both true the element is blue. Not sometimes — a block is one merge of maps in source order,
and the element ends up carrying one class for `color`, chosen before anything reaches the page.

That is why these need no rule and no ordering band: the two above never both reach the stylesheet,
so there is no position for them to fight over. Two CSS conditions are the opposite case — both
rules exist in the sheet and something has to decide between them — which is the section above.

## A mode is not a size

`prefers-color-scheme` and `@media print` are weaker than a breakpoint; `@supports`, `orientation`,
`prefers-contrast` and `forced-colors` are stronger. So a theme goes above the breakpoints that
refine it:

```tsx
const card = <div className={@@(
  @media (prefers-color-scheme: dark) { color: white; }
  @media (min-width: 64rem) { color: black; }
)}>…</div>;
```

The full order, weakest first:

```
prefers-reduced-motion  →  prefers-color-scheme  →  print  →  BREAKPOINTS
   →  @supports  →  orientation  →  prefers-contrast  →  forced-colors
   →  anything else  →  HEIGHTS
```

**Breakpoints sit in the middle**, so a breakpoint beats a dark-mode rule and `forced-colors` beats a
breakpoint. That is Tailwind's order, and the reason to keep it is which mistake stays quiet: theming
usually lives in the block you reuse, and the block reusing it usually adjusts at a breakpoint.

**Heights go by their number too**: a taller `min-height` beats a shorter one, and a shorter
`max-height` beats a taller one. A condition with a width and a height in it goes by the width, and a
mode with either of them goes by the size: `(orientation: landscape) and (max-height: 500px)` stands
with the heights. In a container query, `inline-size` is a width and `block-size` is a height. Use one
of the two names throughout, because in a vertical writing mode they are two different sides.

Anything else, `@media (hover: hover)` or a width in a unit that cannot be turned into a number, has
one place for all of them. Where two conditions share a place and both can hold, nothing says which
should win, so setting one property under both is refused:

```
`@media (min-aspect-ratio: 1/2)` and `@media (min-aspect-ratio: 1/1)` can both hold at once …
End the first where the second begins: `(1/2 <= aspect-ratio < 1/1)`.
```

The same goes for one width in two units, `640px` and `40rem`. Write both in one unit.

## Reusing a block does not change any of it

`...$(base)` merges another block's declarations. Two declarations of one property under different
conditions are two different things set, so both survive the merge and the list above decides:

```tsx
const base = @@( @media (prefers-color-scheme: dark) { color: white; } );

const card = <div className={@@(
  ...$(base);
  @media (min-width: 40rem) { color: blue; }
)}>…</div>;
```

At 40rem and up the element is blue, in dark mode too — the breakpoint is further down the list.

**Write it the other way round and it is refused**, on the line you wrote — by `ramonda-css` and
in the editor, which follow the spread to the block it names, in this file or another:

```tsx
const base = @@( @media (min-width: 40rem) { color: blue; } );

const card = @@(
  ...$(base);
  @media (prefers-color-scheme: dark) { color: white; }
);
```

The same goes for `mergeClassNames(base, modifier)`. What the check cannot follow — a block that
arrives as a prop, or is chosen at run time — the merge still warns about, in development only:

```
[@ramonda/css] `color` is composed later under `@media (prefers-color-scheme: dark)` than under
`@media (min-width: 40rem)`, and it will not override it — the stylesheet emits the stronger
condition last, so the earlier one wins wherever both apply. Put the two under one condition, or
compose them the other way round.
```

## The one place the stylesheet decides instead of you

Everything above is decided where you wrote it. There is one exception, it is reported rather than
silent, and it is worth understanding once.

A stylesheet has **one** order, and a rule in it is shared by every element that names it — so it
cannot follow any single block's order. It emits unconditional rules before conditional ones, which
is what makes the ordinary shape right:

```tsx
const card = @@(
  padding: 8px;
  @media (min-width: 40rem) { padding: 24px; }   /* wins on a wide screen, as you would expect */
);
```

And it is why the opposite cannot compile: a block that puts the conditional declaration first is
asking the sheet for an order it has no way to give, so it is refused with the sentence above rather
than emitted and quietly wrong.

## If you read the output

Two things will look unfamiliar. Both are deliberate and neither is anything you write against.

**A shorthand becomes the longhands it sets.** `padding: 8px` is four rules, not one:

```css
@layer ramonda.i, ramonda.a, ramonda.v, ramonda.p, ramonda.u, ramonda.c, ramonda.s;
@layer ramonda {
  @layer p {
    .r-pt-8px { padding-top:8px; }
    .r-pr-8px { padding-right:8px; }
    .r-pb-8px { padding-bottom:8px; }
    .r-pl-8px { padding-left:8px; }
  }
  @layer c { … @media (min-width: 40rem) { … } … }
}
```

That is what lets two blocks settle their own conflicts: no two classes on an element set the same
property, so the one you wrote later simply wins and the stylesheet is never asked.

A few values are not split — a `var()`, a value one browser would drop whole, a system font. Those
keep their shorthand, and the layers below are what order them against the longhands they cover;
[Shorthands](/style-blocks/shorthands#what-stays-whole) lists them.

**What each layer holds.** `ramonda.a` holds `all`, `ramonda.v` a shorthand that reached the
stylesheet whole, `ramonda.p` a longhand this split out of a shorthand, `ramonda.u` every longhand
you typed yourself, `ramonda.c` everything conditional, and `ramonda.s` everything under a selector,
with a layer inside it for each weight. The order reads as *the more precisely
you said it, the stronger it is* — so a longhand you write after a whole shorthand wins, as it does
in plain CSS.

Every name is a word, and a word means the same in every release — which is what makes a published
package safe to drop into an application. None is a count of what a shorthand covers: a count moves
when CSS adds a longhand, and two releases would disagree.

One thing follows from that, and the build refuses it: a narrower shorthand after a wider one when
both reach the stylesheet whole — see [Shorthands](/style-blocks/shorthands#two-whole-shorthands).

You never write against these names. **`ramonda` is the name to put in your own `@layer` statement**,
and it orders everything inside it — see [composing](/style-blocks/composing#the-one-place-this-is-not-plain-css).

## Next

- **[Shorthands](/style-blocks/shorthands)** — what a shorthand becomes, and the few that stay whole.
- **[In the browser](/style-blocks/browser)** — from a rule or an element back to the line that
  wrote it.
- **[Composing](/style-blocks/composing)** — merging blocks, conditions, and your own stylesheet.
- **[What is checked](/style-blocks/checking)** — every rule, including the two above.
