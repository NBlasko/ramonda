---
title: Rendering lists
description: Draw a list from an array with list() — lazy, each row keyed from its item.
section: Rendering lists
order: 40
---

# Rendering lists

To draw a list from an array — rows of tasks, a set of cards — use `list()`:

```tsx
class TaskList extends Component {
  @state tasks: Task[] = [];

  render() {
    return <ul>{list(this.tasks, (item) => <TaskRow key={item.id} item={item} />)}</ul>;
  }
}
```

```demo:ListDemo
```

Two arguments: the array, and the one way to turn an item into markup — a function
that returns one element, with a `key` computed from the item. Click a few counters, then
reverse the list — each count stays with its task.

## Which row is which

A list has to answer one question whenever the array changes: which row on screen is
which row in the new array. Get it wrong and a row's state lands on its neighbour — a
half-typed input, an open menu, a scroll position, all one row off, while the page
still looks right.

There are two answers, and both are exact.

**The object.** The same object is the same row, and its callback does not run again
unless something it read moved. This covers every update that keeps its references —
`filter`, a spread that touches one row, a [lens](/lens) write.

**Your key.** Every row's element carries a `key`, computed from the item:

```tsx
list(this.users, (user) => <UserRow key={user.id} item={user} />);
```

The moment an object is *new* — data from a refetch, a `JSON.parse`, an array built
fresh in a `@compute` — its callback runs, and the element it returns finds the DOM
node and the component of its key. A row without a key throws
([`RMD067`](/reference/diagnostics/rmd067)), in every build.

Write it from your data, never from the array index — the index *is* the position, so
keying by it says "this is the second row", which is exactly what stops being true when
rows move. Two different items under one key are reported
([`RMD002`](/reference/diagnostics/rmd002)); each still gets a row of its own, but the
key no longer says which is which.

## It does not iterate where you write it

This is the one thing that separates `list()` from a `.map()`, and it is the one
thing you cannot see:

```tsx
list(this.tasks, (task) => <li key={task.id}>{task.title}</li>)
```

**Nothing has run when that line finishes.** The callback has not been called once.
What comes back is a *description* — the array, and the way to turn one item into
markup — and the framework calls your callback later, while it is reconciling the
place the rows live in.

That is what pays for itself. When the array has not changed, the framework already
knows nothing about the list can differ, so **the callback is never called at all**
and not one row is touched. A `.map()` cannot do that: by the time anything can ask
whether the work was needed, every row has already been built.

## Skipping the callback needs a callback it can skip

The rule above has one condition, and it follows from what skipping means: to hand back last render's
rows, the framework has to be sure the callback would produce the same ones. It knows every value the
callback **read** — reads are tracked wherever they happen, however many helpers deep, in whatever
module. What it cannot know is a value read *outside* the callback and closed over:

```tsx
const label = this.label;
list(this.tasks, (task: Task) => <li key={task.id}>{task.title} {label}</li>)   // the row reads nothing
```

Nothing can look inside a closure and list what it captured. So the framework goes by the one thing it
can see: **an inline callback is a new function every render, and a new function might have captured
anything — so its rows are rebuilt.** A callback that *cannot* capture a render's locals has a stable
reference, and its rows are reused:

```tsx
class Board extends Component {
  @state tasks: Task[] = [];
  @state label = "";

  row(task: Task): VNode {
    return <li key={task.id}>{task.title} {this.label}</li>;    // reads its state INSIDE — tracked
  }

  render() {
    return <ul>{list(this.tasks, this.row)}</ul>;
  }
}
```

**A row is exactly one element, so a row method returns `VNode`** — not `RamondaNode`, the type a
markup helper elsewhere takes, which also allows nothing, text and arrays, none of which can be a row.

**A method is the form to reach for when a list is large.** A module-level function counts too, for the
same reason — it cannot see any render either.

**And an inline callback is not wrong, it is just not skipped.** It costs the callback call and a fresh
vnode per row per render, and — measured at 10 000 rows over five re-renders — **no extra DOM work at
all**: the diff finds the rows identical and touches nothing. So a short list keeps every guarantee and
pays nothing you can notice, and only a very large one is worth moving to a method.

**What you never get is a stale row from anything reactive.** Every signal the callback reads while a row
is built is recorded against that row — `@state`, `@persist`, a prop, a `@compute` over any of them — and a
write marks exactly the rows that read it. That is the guarantee, and it is why the rule is the callback's
shape rather than a promise to be careful.

**The boundary is a value that is not reactive at all**, and it is worth knowing because it looks like it
works until you make the callback a method:

```tsx
class Board extends Component {
  label = "old";                                    // not `@state`, and a row shows it
  row(task: Task) {
    return <li>{task.title} {this.label}</li>;      // ✗ nothing records this read
  }
}
```

A plain field is not a signal, so nothing records the read and nothing marks the row. `render()` gets away
with it because it re-runs whole — the markup outside the list shows the new value the next time anything
re-renders — and a reused row does not re-run, so it keeps the old one. It is the same answer a `@compute`
gives for a plain field, and the reason
[`@state` is for anything `render()` shows](/concepts/state#fields-that-arent-state). Mark it `@state`, or
leave the callback inline, which rebuilds every row and so reads it again.

**`ramonda-check` reports this before it ships**, as `row-reads-a-plain-field` — the runtime cannot, because
a plain field read leaves no trace to observe. It stays quiet for a field nothing writes, a field written
only in `@created`, an inline callback, and a read that never reaches the markup, which is what a plain
field is *for*: a `WebSocket` or a `Map` cannot be `@state`, because that is serialised into the page.

It follows that the description is not a list of things you can look at:

```tsx
const rows = list(this.tasks, (task) => <li key={task.id}>{task.title}</li>);

rows.length      // no
rows.map(...)    // no
[...rows]        // no
```

TypeScript refuses all three, and development throws with an explanation if the types
were bypassed. **If what you want is an array of values rather than a rendered list,
that is `.map()`** — and `.map()` is a perfectly good way to render one too, as long
as you give the rows a key.

## The selected row

A row that compares itself with one value of the component — the selected row, the open panel, the page a
menu is showing — asks `Active`:

```tsx
import { Active, Component, list, state } from "@ramonda/core";

class Board extends Component {
  @state tasks: Task[] = [];
  @state selectedId = "";
  private selection = this.use(Active, () => ({ value: this.selectedId }));

  renderRow(task: Task) {
    return <li key={task.id} className={this.selection.is(task.id) ? "selected" : ""}>{task.title}</li>;
  }

  render() {
    return <ul>{list(this.tasks, this.renderRow)}</ul>;
  }
}
```

`this.selection.is(task.id)` answers what `this.selectedId === task.id` answers. A row asking it while it is
built listens to its own key alone, so a move of `selectedId` from one task to another builds again two rows:
the one that was selected and the one that is now. Written as `this.selectedId === task.id`, every row reads
`selectedId`, and every row is built again. In js-framework-benchmark's table of 1,000 rows, a click that
selects a row takes 9.0 ms of script with `Active` and 21.4 ms with the comparison written
out (a Ryzen 5 2500U laptop, Chrome 152).

The key is whatever the row asks with: `task.id`, the task itself when there is no id, a key made of several
fields. Its type is the value's, taken from the callback: with `selectedId` a string, `is(task.done)` is a
compile error, as `this.selectedId === task.done` is. When the key can hold what the value's type cannot, name a
type that holds both: `this.use(Active<string>, () => ({ value: this.mode }))` for a tab's `string` id against a
`"list" | "grid"` mode, `Active<number | undefined>` for an optional id against a `number`.

`value` is whatever the callback returns: a `@state`, a `@compute`, a prop, the router's path,
`this.selected?.id`.

- **Several values** are several `Active`s: one for the selected row, one for the row being edited.
- **A condition that depends on the row** stays in the row: `this.selection.is(task.id) && !task.locked`.
- **A row that is a component** takes the answer as a prop: `<TaskRow item={task}
  selected={this.selection.is(task.id)} />`. A child is built again when its props change, so the answer
  goes down as a prop.

`Active` reads its value once in the component's update, after its `@watchProp`s and before its render, and
marks the two keys' rows there; they are built in the render that follows. Outside a list row — in `render()`,
a handler, an effect, a `@compute` — `is` is exactly the comparison, and follows the value as the comparison
would. So is a row built while the component waits in `@deferHydration`: the first move after the wait builds
those rows again, as the comparison would, and from then on each listens to its own key.

A write of the value therefore renders the component that holds the `Active`, whether or not its `render()`
reads the value. Hold it in the component whose `list()` builds the rows: that one renders on a select anyway.

**`ramonda-check` reports the comparison written out in a row**, as `row-compares-a-shared-value`:

```tsx expect-report:row-compares-a-shared-value
import { Component, list, state } from "@ramonda/core";

class Board extends Component {
  @state tasks: Task[] = [];
  @state selected = "";

  row(task: Task) {
    return <li key={task.id} className={this.selected === task.id ? "selected" : ""}>{task.title}</li>;
  }

  render() {
    return <ul>{list(this.tasks, this.row)}</ul>;
  }
}
```

It reads `===`, `!==` and a `switch`, with the row on one side and the component on the other, and follows
the row into a method of the same class it is handed to. A loose `==` (`"3" == 3`), an order (`star <=
this.rating`) and a set (`this.chosen.has(task.id)`) are other questions, each answered in the row as written.

## It's a function, not a `<List>` tag

A list is not a component: it has no state, no lifecycle, and nothing of its own to be. So `list()`
is a plain function call in a `{ }` slot rather than a tag, and that is what lets it sit anywhere an
expression can:

```tsx
{this.open ? list(this.results, (item: Task) => <ResultRow key={item.id} item={item} />) : null}

<ul>{list(this.todo, (item: Task) => <TaskRow key={item.id} item={item} />)}</ul>
<ul>{list(this.done, (item: Task) => <TaskRow key={item.id} item={item} />)}</ul>
```

`each` is read when the list is built, so it is always the current array. **It accepts
`null` and `undefined`** and renders nothing for them, which is what data that has not
arrived yet looks like:

```tsx
list(this.query.data, this.renderRow)   // no `?? []`
```

That is not politeness — `this.query.data ?? []` builds a fresh empty array on every
render, and a changed array costs the list its item scopes. RMD020 reports it.

## Lists of primitives, and repeated values

A value is its own key — `list(this.tags, (tag) => <li key={tag}>{tag}</li>)` — and
`["a", "a", "b"]` is fine: a value shown twice is one value, so its two rows show the
same thing, and no collision is reported. (If you genuinely need to tell two apart, they
aren't really interchangeable values — model them as objects with an id.)

## Refetched data, and objects that are re-created

Data from outside hands you **fresh objects meaning the same rows** — a refetch, a
`JSON.parse`, anything round-tripped through the network. Each is an item the list has
not seen, so its callback runs; the element it returns carries the row's key, so the row
keeps its DOM node, its component instance, and whatever that component was holding — a
half-typed input, an open menu, a scroll position:

```tsx
this.users = await api.getUsers();   // every object is new, every key is not
```

## Keeping the objects that did not change

A refetch runs every row's callback, because every object is new. `merge` hands back the
previous value wherever the new one equals it, so a refetch that changed nothing is not a
change at all, and a row whose data did not change keeps its object — and is skipped:

```tsx
this.rows = merge(this.rows, await api.getRows());
```

With an identity, an unchanged row comes back as the **same object** wherever it moved
to:

```tsx
this.rows = merge(this.rows, await api.getRows(), (row) => row.id);
```

[`@ramonda/query`](/query) does this for you on every fetch — there is nothing to
turn on.

## What about `.map()`?

`.map()` renders a list perfectly well, and it is not discouraged. What it needs is a
key on every row ([`RMD023`](/reference/diagnostics/rmd023) asks for one), because a `.map()`
has no identity of its own — without a key the rows are matched by position, so a
reorder or a removal from the middle hands every row below it the previous row's state
and DOM.

Plain markup looks like it gets away with that, because the diff patches the text and the
result reads correctly. It does not: an `<input>` inside that `<li>` holds a caret, a
selection and whatever the user typed, and those follow the **node** rather than the text.

One thing a missing key does *not* cost you is the boundary. Rows built from an array
cannot be confused with the siblings around them, keyed or not — every array in JSX
becomes its own group with its own key space, so an element toggling in or out beside the
array never reaches into it, and the array never reaches out.

**What `list()` adds is laziness.** It does not iterate where you write it, so a list
whose array did not change costs nothing at all — a 500-row table's render is 0.04% of its
commit. It also gives each row its own reactive scope, so a signal one row reads
invalidates that row and no other, and it finds an unchanged row by the item itself, so
its callback does not run again.

Either is a fine choice. `list()` is the one that scales.

```tsx
// A fixed set of tabs is a list too.
const TABS = ["overview", "activity", "settings"];

class Panel extends Component {
  @memoized
  select(name: string) {
    return () => {
      this.active = name;
    };
  }

  @state active = TABS[0];

  renderTab(name: string) {
    return <button key={name} type="button" onclick={this.select(name)}>{name}</button>;
  }
  render() {
    return <nav>{list(TABS, this.renderTab)}</nav>;
  }
}
```

`TABS` lives outside the class on purpose: a fresh array literal every render is a new
value every render, and a new array is one the list has to walk again
([`RMD020`](/reference/diagnostics/rmd020)).

## Next

- [The row callback](/lists/row-callback) — how an item becomes markup, and where the key goes.
