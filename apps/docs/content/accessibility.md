---
title: Accessibility
description: What Ramonda does for you, the thirty-five checks it runs on your markup, and the part of accessibility that no tool can answer.
section: Across the app
order: 116
---

# Accessibility

**About a third of the rules `ramonda-check` runs are about accessibility** — thirty-five of
one hundred and three — and it is the part of the framework that is least visible until you run it. This page
says what runs without being asked, what the checker reads, and, at the end, the part none of it
can answer.

## What you get without asking

**An ARIA attribute is written as a string, never as a presence flag.** HTML's own booleans work by
being *there*: `disabled=""` disables a control, and the parser never reads the value — which is why
`disabled="false"` disables it too and is [reported](/reference/diagnostics/rmd029). ARIA is the
opposite: its attributes are enumerated strings, so an `aria-hidden` written with no value is not
`aria-hidden="true"` — the empty one means neither true nor false, and the element stays exactly
where it was.

```tsx
<div aria-hidden={true} />             {/* aria-hidden="true" */}
<button disabled={true}>Save</button>  {/* disabled=""        */}
```

The framework keys this on the NAME rather than on the value being a boolean, so both are right
without you thinking about it.

**A form field gives `aria-invalid` too.** `aria-invalid={field.invalid}` on a control announces the
field's validity along with its value, so a message a sighted reader sees is a state a screen reader
reports — and `@ramonda/check` reports a field in a form that leaves it out. See
[Writing a control](/forms/fields#writing-a-control).

## What the checker reads

Thirty-five rules, in seven groups. Each has [its own page](/rules) with what it reports and what to
write instead.

**Nothing to announce it by** — the element exists and has no accessible name.

- [`control-with-no-label`](/rules/control-with-no-label),
  [`label-that-names-nothing`](/rules/label-that-names-nothing),
  [`named-only-by-a-placeholder`](/rules/named-only-by-a-placeholder),
  [`unnamed-image`](/rules/unnamed-image), [`unnamed-frame`](/rules/unnamed-frame),
  [`empty-heading-or-link`](/rules/empty-heading-or-link),
  [`region-with-no-name`](/rules/region-with-no-name),
  [`media-with-no-captions`](/rules/media-with-no-captions)

**ARIA written, and doing nothing.** This is the group with the sharpest failure mode: **the browser
keeps whatever you write.** An attribute is a string, so a misspelled name, an invented role and a
value outside the specification all reach the inspector looking perfectly healthy and none of them
does anything.

- [`unknown-aria-attribute`](/rules/unknown-aria-attribute), [`unknown-role`](/rules/unknown-role),
  [`aria-value`](/rules/aria-value), [`aria-with-no-subject`](/rules/aria-with-no-subject),
  [`aria-state-with-no-role`](/rules/aria-state-with-no-role),
  [`aria-state-the-role-does-not-have`](/rules/aria-state-the-role-does-not-have)

**ARIA fighting the element it is on.** A written `role` always wins, so a role can take away what
the tag already supplied.

- [`aria-that-contradicts-the-tag`](/rules/aria-that-contradicts-the-tag),
  [`role-that-fights-the-tag`](/rules/role-that-fights-the-tag),
  [`role-takes-no-name`](/rules/role-takes-no-name),
  [`role-missing-required-aria`](/rules/role-missing-required-aria),
  [`live-region-that-contradicts-its-role`](/rules/live-region-that-contradicts-its-role)

**Hidden from the tree, and still reachable.** The worst of the three: an element a screen reader
cannot see and a keyboard can still land on, so the focus disappears into nothing.

- [`aria-hidden-on-focusable`](/rules/aria-hidden-on-focusable),
  [`aria-hidden-around-something-focusable`](/rules/aria-hidden-around-something-focusable),
  [`presentation-role-on-focusable`](/rules/presentation-role-on-focusable)

**The keyboard.** A click handler works for a pointer and for nothing else.

- [`click-with-no-keyboard-path`](/rules/click-with-no-keyboard-path),
  [`half-built-keyboard-path`](/rules/half-built-keyboard-path),
  [`interactive-inside-interactive`](/rules/interactive-inside-interactive),
  [`positive-tabindex`](/rules/positive-tabindex), [`access-key`](/rules/access-key)

**The shape of the page**, which is how somebody who cannot see it navigates.

- [`heading-skips-a-level`](/rules/heading-skips-a-level),
  [`more-than-one-main`](/rules/more-than-one-main),
  [`landmarks-that-cannot-be-told-apart`](/rules/landmarks-that-cannot-be-told-apart),
  [`table-with-no-headers`](/rules/table-with-no-headers),
  [`option-that-cannot-choose`](/rules/option-that-cannot-choose),
  [`autocomplete-that-fills-nothing`](/rules/autocomplete-that-fills-nothing)

**Ids, because ARIA is built on them.** `aria-labelledby` is a reference, and a reference to nothing
announces nothing.

- [`duplicate-id`](/rules/duplicate-id),
  [`reference-to-an-id-that-is-not-there`](/rules/reference-to-an-id-that-is-not-there)

## Every one of them fails your build

There is no warning level. An accessibility rule reports a fault exactly as the rule for an
`async render()` does, and a reported fault fails the command.

That is deliberate, and the reason is what a warning actually does: it is read once and then not
read at all. Thirty-five of them printing under a passing build is thirty-five things nobody has to
decide about.

**While a fault is on its way out, say so on the line:**

```tsx
// ramonda-check-ignore the menu becomes a <button> in the nav rewrite (#88)
<div className="menu" onclick={this.open}>Menu</div>
```

The reason is **mandatory** — an empty directive is itself reported — and every annotated site is
printed back on every run with the words its author wrote. When the fault is fixed the ignore goes
with it: one on a line where nothing is reported is an error of its own. See
[how to say "not here"](/reference/check#every-rule-fails-the-run-and-how-to-say-not-here).

**An ignore is for a fault being fixed, never for markup that is right.** An empty backdrop's
`onclick` is not reported in the first place — it is a hit area beside the real exits, not a control.
Where a rule refuses markup that is right, the rule is the fault, and it is ours to fix.

## What it cannot see

This is the half worth reading twice, because a green run is easy to mistake for an answer.

**An element that spreads props is left alone entirely.** `<img {...rest} />` may carry the very
attribute a rule is looking for, and nothing here can know. Silence on a spread is not approval.

**A value it cannot resolve is not judged.** `<div role={kind}>` is a role the checker cannot read,
so the rules about roles say nothing about it. The same is true of an `id` built at runtime, an
`aria-label` from a translation call, a `tabIndex` from a prop.

**And the part no tool answers at all.** Every rule here is about markup that is provably wrong —
a name that is absent, a role that contradicts its tag, a reference to an id nothing declares. None
of them can tell you whether the announcement makes sense, whether the reading order matches what
the page means, or whether somebody can actually complete what they came to do. That needs a
keyboard, a screen reader, and somebody using them.

The checker's job is to take the mechanical mistakes off the table so the time goes to that.

## Next

- [Rules](/rules) — all one hundred and three, including the thirty-five above.
- [Checking your app](/reference/check) — how to run it, and what it proves that a running page
  cannot.
- [Writing a control](/forms/fields#writing-a-control) — the ARIA attribute a form field hands its
  control.
