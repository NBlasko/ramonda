---
title: Refs
description: Reach the real element on the page — to focus it, measure it, or hand it to a library.
section: Lifecycle and subscriptions
order: 35
---

# Refs

Sometimes you need the actual element on the page — to focus an input, measure
something, scroll it, or hand it to a library that wants a real node (a chart, an
editor, a map). A **ref** gives you that node.

```tsx
import { createRef } from "@ramonda/core";

export class SearchBox extends Component {
  private input = createRef<HTMLInputElement>();

  focusIt() {
    this.input.current?.focus();
  }

  render() {
    return <input ref={this.input} type="search" aria-label="Search" />;
  }
}
```

```demo:RefFocus
```

## `current` is empty until the element exists

`this.input.current` is `null` until the element is on the page. So reach for it from
an event handler or from `@mounted` — never from `render()`, where the element doesn't
exist yet.

```tsx
@mounted
ready() {
  this.input.current?.focus();
}
```

## Not for changing what's on screen

A ref is for things state can't express. Don't use it to read or rewrite what the
component shows — that is [state](/concepts/state)'s job, and the next render would
overwrite whatever you changed by hand anyway.

## A ref goes on an element, not on a component

A component may render one element, several, or none, so `<Card ref={…} />` has no answer
to *which* element it would mean. Put the ref inside the component, on the element that
should carry it:

```tsx
import { createRef } from "@ramonda/core";

class Card extends Component {
  private box = createRef<HTMLDivElement>();

  render() {
    return <div ref={this.box}>…</div>;
  }
}
```

If the caller is the one who needs it, take the ref as an ordinary prop and place it
where you know it belongs:

```tsx
import type { RefTarget } from "@ramonda/core";

class Card extends Component<{ box?: RefTarget<HTMLDivElement> }> {
  render() {
    return <div ref={this.props.box}>…</div>;
  }
}
```

## Callback refs

`ref` also takes a function, called with the node when it appears and `null` when it
goes away:

```tsx
import { Component, createRef } from "@ramonda/core";

class Watched extends Component {
  private observer = new IntersectionObserver(() => {});

  private box = createRef<HTMLDivElement>((node) => {
    if (node) this.observer.observe(node);
  });

  render() {
    return <div ref={this.box} />;
  }
}
```

When the element is built, or taken over from a page the server sent, the callback runs once the
element's own children are in place, so it can reach into them. `current` is set before that, while
the children are built, so a component inside the element can already read it. Whatever the callback adds to the element stays there — see
[A library that is not Ramonda](/concepts/libraries).

The callback goes to `createRef`, not into the JSX. A `ref` prop takes a ref — something
that can receive the element — and a function written in the attribute would also be a new
one on every render, which
[`RMD020`](/reference/diagnostics/rmd020)
reports.

An element hands its ref the element once, as it takes the ref; a render that keeps the element keeps
the ref as it is, so a `current` your code sets stays as you set it.

A ref is cleared when its element is removed, so it can't keep a detached node alive. A ref on one
element is cleared last: every component inside the element still finds it set in its `@destroyed`. An element a render
built before it threw is removed with that render, and its ref is cleared the same way.

## One ref on several elements

One ref can be on several elements — in one component or in several. `current` holds the element that
took it last, and the callback is handed each element as it takes the ref. When the element holding it
is removed, or given another ref, the ref goes to the element that took it last of those still holding
it, and the callback is handed that element; with none, `current` is `null` and the callback is handed
`null`. It is handed over once the update is over, when everything the update removes is gone, so the
callback is never handed an element on its way out; until then `current` reads `null`, in a `@destroyed`
of that update too. A render that
leaves every element holding the ref it held hands the callback nothing.

An element of an app still mounted holds its ref wherever the app is: in a container taken out of the
document, and in a [`Portal`](/composition/portal) waiting for a target, whose block is kept off the page and
comes back whole. So a ref that goes to another holder can go to that element, as a ref on that element
alone keeps it — `current` is then an element off the document, and `current.isConnected` says which.

A callback that throws as its element is removed stops nothing else being removed: the error goes to the
component whose render removed it, once the update is over, and on to its `@catchError` — a render that
threw included.

## `Ref`, `RefTarget` and `RefCallback`

`createRef` is the only one of these you call. The other two appear when a type is written by hand
— a field annotation, a function that takes a ref.

**Call `createRef` where an identity belongs** — a field, or anywhere that runs once. From a
`render()`, a `@compute`, a `@memoized` member or a hook's props callback it answers a new object
every pass: the child is handed a changed `ref` on every render, and the ref you meant to read is
replaced before you can. [`RMD061`](/reference/diagnostics/rmd061) reports it, and
[`ref-built-where-it-cannot-be-kept`](/rules/ref-built-where-it-cannot-be-kept) says the same before
it runs.

**`Ref<T>`** is what `createRef<T>()` hands back: a `current` that is the node or `null`, and the
`setCurrent` the framework calls. Annotating a field with it is the usual reason to name it —
`private input: Ref<HTMLInputElement> = createRef()`. It is a type only: there is no class to
construct, so `createRef` is the one way to make a ref.

**`RefTarget<T>`** is what a `ref` prop accepts, and it is deliberately smaller than `Ref<T>`: only
`setCurrent`. `Ref<T>` holds a mutable `current`, which makes it invariant — a
`createRef<HTMLElement>()` would be refused on a `<p>`, because `Ref<HTMLElement>` is not a
`Ref<HTMLParagraphElement>`. Asking only for the setter is the direction that is safe: a ref that
can hold any element can certainly hold this one. Take `RefTarget<T>` when you write a component
that forwards a ref onward.

**`RefCallback<T>`** is the function `createRef` takes — `(current: T | null) => void`.

## Next

- [A library that is not Ramonda](/concepts/libraries) — handing the element to a chart, a map or
  an editor, and what it may do inside.
- [Hooks](/hooks) — state and lifecycle with no element at all.
