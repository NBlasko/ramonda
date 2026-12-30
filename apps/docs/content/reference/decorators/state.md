---
title: state
description: Marks a field as reactive — read it in a render and the component re-renders when it is assigned.
section: Reference
order: 134
---

# `@state`

Marks a field as **reactive**. Read it while rendering and the component renders again whenever it
is assigned.

## The situation it is for

A search box. The typed text has to be remembered between renders, and changing it has to redraw
what is on screen — that is what a `@state` field is:

```tsx
import type { EventOn } from "@ramonda/core";

class Search extends Component {
  @state query = "";

  onType(e: EventOn<HTMLInputElement>) {
    this.query = e.currentTarget.value;
  }

  render() {
    return (
      <label>
        Search
        <input value={this.query} oninput={this.onType} />
      </label>
    );
  }
}
```

Two things happen because of the one decorator. `this.query = …` in the handler is a **change**, so
the component renders again. And `render()` reading `this.query` is what **ties** it to the field —
nothing declares that, and a render that stopped reading it would stop being woken by it.

There is no setter and no separate place for state to live. It is a field: read it with
`this.query`, change it with `this.query = "ada"`.

See [State](/concepts/state) for the reactivity model this is the front door to.

## Assignment is what fires

A signal fires when it is **assigned**, not when the value it holds changes inside. So this does
nothing:

```tsx
class Recent extends Component {
  @state queries: string[] = [];

  remember(query: string) {
    this.queries.push(query);
  }

  render() {
    return <p>{this.queries.length} searched</p>;
  }
}
```

and this does:

```tsx
class Recent extends Component {
  @state queries: string[] = [];

  remember(query: string) {
    this.queries = [...this.queries, query];
  }

  render() {
    return <p>{this.queries.length} searched</p>;
  }
}
```

Mutating in place is reported both ways — as [`RMD005`](/reference/diagnostics/rmd005) when it runs,
and by `ramonda-check` as [`state-mutated-in-place`](/rules/state-mutated-in-place) before it does.

## What it refuses

**Anything but a field.** A getter that derives is [`@compute`](/reference/decorators/compute); a
method is not state.

**A write during a render.** `render()` reads state; it does not write it. A write there schedules
another render from inside a render, and is reported as
[`RMD001`](/reference/diagnostics/rmd001) — with
[`state-written-while-rendering`](/rules/state-written-while-rendering) finding it in the source,
including through a helper the render calls three files away.

## Read by its name

A `@state` field is read and written by its name: `this.total`, `this.total = 3`. The
[build](/reference/build#the-state-fields-it-writes) keeps its value in a slot of the instance, behind
a getter and a setter on the class, so `Object.keys(this)` and `JSON.stringify(this)` list the
instance's own properties, and the field is not among them. With the decorator — in a class the build
leaves as it is, or with [`ramonda({ compile: false })`](/reference/build#the-jsx-it-compiles) — the
field is an own property, and they list it. Every question about the instance's own properties
answers differently between the two — `Object.hasOwn(this, "total")` is `false` with the build and `true` with
the decorator — and `delete this.total` does nothing with the build and empties the field with the
decorator, and `Object.defineProperty(this, "total", { enumerable: false })` hides the field with the
build and keeps it with the decorator. So in a component or hook [`ramonda-check`](/reference/check) reports each as
[`instance-copied`](/rules/instance-copied): `JSON.stringify(this)`, also as `JSON.stringify({ cart: this })`, `for…in` over `this`,
`delete this.total`, `this.hasOwnProperty` and `this.propertyIsEnumerable`, and over `this`
`Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `getOwnPropertyDescriptors`,
`getOwnPropertySymbols`, `getOwnPropertyDescriptor`, `hasOwn`, and `Reflect.ownKeys`,
`getOwnPropertyDescriptor`, `deleteProperty`, and `Object.defineProperty`, `defineProperties` and
`Reflect.defineProperty`. One that names its property — `delete this.timer`,
`Object.hasOwn(this, "timer")` — is reported when the name is a `@state` field, or is not written as a
literal; on a plain field it answers the same both ways. The same holds for a hook the component holds,
`this.form`, and for a `const` that holds either, `const self = this`. `"total" in this` and
`Reflect.get(this, "total")` read the same both ways.

An instance is not copied either. `{...this}`, `<Row {...this} />`, `const { props, ...rest } = this`,
`Object.assign(copy, this)` and `structuredClone(this)` carry
the framework's own fields along with the app's, and with the build the field's signal, so a write
to the copy renders the original. `ramonda-check` reports each as `instance-copied` too. To copy or
send the state, name the fields:

```ts
const saved = { items: this.items, total: this.total };
```

That reads the same in a class the build writes and in one that keeps the decorator.

## Saving it, or sending it to a worker

IndexedDB, `postMessage` and `structuredClone` copy what you give them. In development an array or a
plain object read from `@state` is wrapped, so that a change in place can be reported, and the wrapper
cannot be copied: they throw a `DataCloneError`. The finished app has no wrapper. Hand them a copy, in
development and in production alike:

```ts
store.put(this.items);                              // ✗ DataCloneError in development
store.put(this.items.map((item) => ({ ...item }))); // ✓ rows with no object inside
store.put(JSON.parse(JSON.stringify(this.items)));  // ✓ any depth
```

`[...this.items]` copies the list and not the rows, so it is enough for strings and numbers only. JSON
turns a `Date` into a string and drops `undefined`; where that matters, copy each level by name.

## What it costs

One signal per field, and a comparison on assignment: writing the value it already holds re-renders
nothing.

**It is part of the hydration blob.** A `@state` field is serialised so the browser resumes with the
value the server had — which is why [`@persist`](/reference/decorators/persist) beside it adds
nothing and is reported as [`RMD046`](/reference/diagnostics/rmd046). A value that cannot be
serialised is reported as [`unserializable-state`](/rules/unserializable-state).

## Next

- [State](/concepts/state) — the model, and what a signal compares.
- [`@compute`](/reference/decorators/compute) — a value derived from state, cached.
- [`@persist`](/reference/decorators/persist) — for the fields `@state` does not cover.
