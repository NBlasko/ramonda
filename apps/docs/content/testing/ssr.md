---
title: Testing server rendering
description: Assert the markup, the head, and — the part that matters — the state.
section: Testing
order: 104
---

# Testing server rendering

```ts
const page = await renderPage(<App />);

expect(page.title).toBe("Get started — Ramonda");
expect(page.body).toContain("Install it.");
expect(page.head).toContain('name="description"');
```

`renderPage` runs entirely in jsdom, so a server render is an ordinary test — no
server involved.

## Testing hydration

```tsx
const { body: html } = await renderPage(<App />);
const { getByText } = render(<App />, { hydrate: html });
```

Pass the markup as a string and the harness owns the container, so cleanup covers it —
which matters here, because a leaked hydration test leaves a live tree the next one
hydrates on top of.

## Every page, in one test

A new SSR project has this test in `src/every-page.test.tsx`. In an older one, add it yourself: it
uses nothing but the packages and your own `entry-server.tsx`.

```tsx
import type { PathOf } from "@ramonda/router";
import { render } from "@ramonda/testing-library";
import { expect, test } from "vitest";
import { App, type routes } from "./App";
import { plan, render as renderOnServer } from "./entry-server";

const pages: Record<PathOf<typeof routes> | "*", string> = {
  "/": "/",
  "/tournament": "/tournament?id=t1",
  "/shared": "/shared#t=abc",
  "*": "/no/such/page",
};

test.each(Object.entries(pages))("%s renders on the server and hydrates", async (route, address) => {
  const opened = new URL(address, window.location.origin);
  const asked = new URL(opened.pathname, opened);
  const { server, isr } = plan();
  const hasServer = server.length + isr.length > 0;
  if (server.includes(route) || (route === "*" && hasServer)) asked.search = opened.search;

  window.history.replaceState(null, "", asked);
  const { html, portals, redirect, status } = await renderOnServer({ url: asked });
  expect(redirect).toBeUndefined();
  expect(status).toBe(route === "*" ? 404 : 200);

  // A named portal's block stands outside the app, where the server's page puts it.
  document.body.innerHTML = Object.entries(portals ?? {})
    .map(([name, block]) => `<div data-ramonda-portal-target="${name}">${block}</div>`)
    .join("");
  const { container } = render(<App />, { url: address, hydrate: html });
  expect(container.textContent).not.toBe("");
});
```

Give each page the address a reader opens, with its query or its hash. The server half gets only what a
server gets: never the hash, and not the query of a page baked at build time. So a render that puts
either into its markup fails here with [`RMD007`](/reference/diagnostics/rmd007), and so does
[anything else the two sides disagree on](/ssr/mismatches). A new route fails the type check until it
has an address.

A test cannot see one thing: here the server half has a browser's `window`, so a render that reads
`window.innerWidth` agrees with itself. `ramonda-check` reports that one, as
[`browser-read-in-the-first-render`](/rules/browser-read-in-the-first-render).

## Check that nodes were *adopted*, not just correct

The DOM being right doesn't prove hydration worked — a tree thrown away and rebuilt
looks identical. Node identity is what separates "adopted" from "replaced":

```tsx
const before = container.firstElementChild;
render(<App />, { container, hydrate: true });
expect(container.firstElementChild).toBe(before); // same node
```

## Assert state, not only markup

If a test is about hydration, read the thing hydration restores. (A real lesson:
removing the router's URL re-read left every test green because the markup was right
while the *state* was wrong — only reading the state showed it.)

## Testing async server work

```tsx
class Profile extends Component {
  @state name = "";
  @mounted async load() {
    this.name = await getUser();
  }
  render() {
    return <p>{this.name || "…"}</p>;
  }
}

const { body: html } = await renderPage(<Profile />);
expect(html).toContain("Ada");
```

`renderPage` awaits promises returned by lifecycle methods. **Use a real macrotask
in the test**, not a resolved promise:

```ts
const slow = () => new Promise((r) => setTimeout(() => r("Ada"), 5));
```

A `Promise.resolve()` settles in a microtask, so a test using one would pass whether
or not the feature works — a real trap.

## Next

- [Hydration mismatches](/ssr/mismatches) — what a failure here usually is, and the fix.
- [Diagnostics](/reference/diagnostics) — the codes the framework reports.
