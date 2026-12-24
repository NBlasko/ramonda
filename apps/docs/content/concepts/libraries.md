---
title: A library that is not Ramonda
description: Hand a chart, a map or an editor written for the plain DOM an element of its own, and it draws there through every render.
section: Lifecycle and subscriptions
order: 36
---

# A library that is not Ramonda

A chart, a map, a rich-text editor — many libraries are written for the plain DOM. They take an
element and build their own nodes inside it. A component gives such a library an element of its own
and the library draws there:

```tsx
import { createRef } from "@ramonda/core";

export class SalesChart extends Component<{ points: readonly number[] }> {
  private host = createRef<HTMLDivElement>();
  private chart: LineChart | undefined;

  @mounted({ env: "client" })
  start() {
    const host = this.host.current;
    if (!host) return;
    this.chart = new LineChart(host);
    this.chart.draw(this.props.points);
  }

  @watchProp((p: { points: readonly number[] }) => p.points)
  redraw() {
    this.chart?.draw(this.props.points);
  }

  @destroyed
  stop() {
    this.chart?.destroy();
  }

  render() {
    return <div ref={this.host} className="chart" />;
  }
}
```

Four members, each with one job:

- **The [ref](/concepts/refs)** holds the element the library is handed.
- **[`@mounted`](/reference/decorators/mounted)** starts the library once that element is on the
  page. `env: "client"` keeps it to the browser: a server render has no page to draw on.
- **[`@watchProp`](/reference/decorators/watchProp)** hands the library new data when the parent
  passes new `points`. It runs before the render, with `this.props` already holding the new value.
- **[`@destroyed`](/reference/decorators/destroyed)** lets the library release what it holds when
  the component leaves the page.

## The element is yours, its insides are the library's

`render()` returns `<div ref={this.host} className="chart" />` — an element with **no children of
its own**. Ramonda writes that element and its attributes; everything inside it belongs to the
library. Each render after the first leaves the library's nodes as they are: the `<svg>` or
`<canvas>` it built, the nodes it adds later, the ones it rebuilds with `innerHTML`.

This holds on both kinds of page:

- **Built in the browser.** The element is made by the first render, and the library fills it.
- **Served, then [hydrated](/ssr).** The server sends `<div class="chart"></div>`, the browser
  adopts that element, `@mounted` runs, and the library fills it. Every update after that keeps
  the library's nodes, exactly as on a page built in the browser.

A library started from the ref's own [callback](/concepts/refs#callback-refs) keeps its nodes the
same way, on both kinds of page. `@mounted({ env: "client" })` is the place to start one: it
runs once, in the browser only, with the element on the page.

**One element, one owner.** An element whose children the render also writes can still take a node
from a library — a node added beside the render's own stays — but where it sits once the render's
children move is not fixed. An empty element gives the library a place nothing else touches.

## What the library may not do

**Take out a node the render placed.** Hand a library `<div ref={this.host}><p>{this.n}</p></div>`,
and let it write `innerHTML`: the `<p>` is gone, and the render goes on as if it were there. What the
element shows stops following the render — the next update may write into the `<p>` that is gone, or
put it back and take out every node it does not recognise, the library's drawing included. An element
with no children of its own has nothing to take out, which is why it is the one to hand over. A development build says so when it happens, as
[`RMD068`](/reference/diagnostics/rmd068).

**Run on the server.** A library that touches `window`, `document` or a measurement throws there.
Start it in `@mounted({ env: "client" })`, as above, and the server never calls it.

## What it costs, and when not to reach for one

What the library draws is outside Ramonda. Its nodes are not in any `render()`, so
[`ramonda-check`](/reference/check) does not see them, a server render does not send them, and its
events are the library's to handle.

So reach for a library when it does something a `render()` cannot do well — a chart drawn on a
canvas, a map tiled from a server, an editor with its own selection model. For a handful of
elements that state can describe, render them: then the page follows the state on its own.

## Next

- [Subscriptions](/concepts/subscriptions) — for a library that sends events back, connected and
  disconnected with the component.
- [Refs](/concepts/refs) — the element itself, and a callback for when it appears.
