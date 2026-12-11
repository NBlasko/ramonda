---
title: Matching and URLs
description: The two primitives under the router a job outside it needs — the route a pathname is, and refusing an href that is not a destination.
section: Routing
order: 76
---

# Matching and URLs

[The router](/routing) gives you a `Router`, a `RouteOutlet`, a `Link` and a `Navigator`, the
last two typed against your registered route table, and an app that uses those rarely needs this page.

Two of the things those are built on are exported, because a job outside the router needs the same
answer: a server deciding which route a request is, and an href built from data that has to be a
real destination. Both are plain functions. Neither touches the router's state, and neither renders
anything.

The router's other helpers — parsing a URL into its state, building one back, matching a pathname
against a pattern written as a string — are not exported. Each takes or gives a string nothing
checks, beside the typed routes and [`params`](/routing/params) that answer the same questions.

## `matchCompiled(pathname, routes)`

The route a pathname is, in your table: its view, its `:param` values and its pattern. This is what
the outlet uses on every navigation, and what a server uses to answer a request it renders — a
pathname that lands on `*` is a 404.

```tsx
import { createRoutes, matchCompiled } from "@ramonda/router";

const table = createRoutes({ "/": <Profile />, "/players/:id": <Player />, "*": <NotFound /> });

matchCompiled("/players/8", table);
// { vnode: <Player />, params: { id: "8" }, key: "/players/:id" }
```

A trailing slash is removed first, as the Router does: `/players/8/` is `/players/:id`, so a static
host that redirects `/x` to `/x/` does not turn a real page into a 404.

It returns the table's `*` fallback and empty params when nothing matches, so there is no null to
handle. A miss always has `key: "*"`; with no `*` route in the table its `vnode` is `undefined`, so a
server that renders a 404 page writes one in.

## `sanitizeHref(href)`

Answers whether a string is somewhere you can navigate, and returns `"/"` when it is not.

```ts
import { sanitizeHref } from "@ramonda/router";

sanitizeHref("/settings");             // "/settings"
sanitizeHref("https://example.com");   // "https://example.com"
sanitizeHref("javascript:alert(1)");   // "/"
sanitizeHref("//evil.com");            // "/"
```

**What it allows** is a path starting with a single `/`, and an `http://` or `https://` URL.
Everything else becomes `"/"`: `javascript:`, `data:` and `vbscript:` are the ones that matter, and
a protocol-relative `//host` is refused too — it looks like a path and is a different site.

**It replaces rather than throws**, which is a deliberate trade. An href built from data comes from
wherever that data came from, and a page that renders a broken link is a better outcome than a page
that does not render. The cost is that a mistake is silent: if a link goes to the home page for no
apparent reason, this is the first thing to check.

## Next

- [Params, query and hash](/routing/params) — reading these values inside a routed page, where the
  router has already done the matching for you.
- [The router on the server](/routing/server) — where a request's URL replaces `window.location`.
