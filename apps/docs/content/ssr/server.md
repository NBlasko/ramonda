---
title: The server plumbing
description: A DOM to render into and the shell the render goes into — the two pieces every SSR app used to write itself, and got wrong the same two ways.
section: Server rendering
order: 86.5
---

# The server plumbing

[`renderPage`](/ssr/render) turns your app into markup. Two things have to happen around it:
Node needs a DOM to render into, and the markup needs a document to go into. `@ramonda/server` is
those two, and nothing else.

```install
@ramonda/server
```

It brings its own DOM — you do not install one alongside it.

## The whole loop

```tsx
import { readFile } from "node:fs/promises";
import { renderPage } from "@ramonda/core";
import { fillDocument, installDom } from "@ramonda/server";

const template = await readFile("dist/index.html", "utf8");

async function handle(url: string): Promise<string> {
  const dom = installDom(url);
  try {
    const { body, title, head, lang, dir, data, portals } = await renderPage(<App />);
    return fillDocument({ template, html: body, title, head, lang, dir, data, portals });
  } finally {
    dom.close();
  }
}
```

The shell is your built `index.html` with markers where the render goes:

```html
<!doctype html>
<html>
  <head>
    <title>My app</title>
    <!--head-->
  </head>
  <body>
    <div id="app"><!--ssr--></div>
    <!--portals-->
    <script type="module" src="/main.js"></script>
  </body>
</html>
```

## `installDom(url)` — and the `DomHandle` it returns

Installs a fresh DOM on `globalThis` for one render, seeded at the request URL — which is also how
[the router](/routing/server) learns which page it is on. It answers a handle with `close()`, and
that is deliberately all it answers: two DOM implementations do not agree on what a window is, and
a caller reaching past this into `dom.window.close()` is what broke every dynamic render once
already.

**It uses linkedom rather than jsdom**, for two reasons that are measured rather than preferred.
linkedom needs no Node built-in, which is what lets the same render run on an edge runtime. And it
is faster where the cost is paid — on every request:

| | linkedom | jsdom |
| --- | --- | --- |
| building a document | 0.018 ms | 4.814 ms |
| a 30-row page, per request | 0.662 ms | 8.530 ms |
| end to end, a live dynamic route | 2.97 ms | 9.49 ms |

linkedom has nothing to close, and that is the point of it: the document is plain objects with no
timers and no event loop, so dropping the reference is the whole cleanup. `close()` exists so that
a DOM which *does* own one is a change to this package alone.

### Requests that arrive together

Each page has a `document` and an address of its own, and while one waits for its data the others go on.
`renderPage` takes the DOM that was installed last, so call the two together, with nothing awaited in between:

```tsx
import { renderPage } from "@ramonda/core";
import { installDom } from "@ramonda/server";

async function answer(url: string, findUser: () => Promise<{ name: string }>) {
  const user = await findUser(); // first
  installDom(url); // then these two, together
  return renderPage(<App user={user.name} />);
}
```

An `await` between the two lets another request install its own DOM first, and this one would render that
request's address. Do not read `location` between the two either: use the `url` you have.

### `document` and `location` inside a page

They are the page's own in `render`, in `@created`, and in `@mounted` before its first `await`. After an `await`
another page may be running, and nothing says which one the code belongs to. So on the server they are nobody's
there: an empty document at the address `/`. Reading `location` or `history` is logged, setting `document.title` throws, and nothing written to them is kept.
A name of your own, `window.user = …`, is a global variable on a server, and every visitor shares it.
Read what you need first, as with [`requestContext()`](/ssr/request):

```tsx
class Visits extends Component {
  @state count = 0;

  @mounted async load() {
    const path = requestContext().url.pathname; // before the first await
    const response = await fetch(`https://api.example.com/visits?path=${path}`);
    this.count = await response.json();
  }

  render() {
    return <p>{this.count} visits</p>;
  }
}
```

The same goes for a query's `fetch`: its first try runs inside the page and a retry does not, so put what it needs
in the `key`. [Navigating](/routing/server) after an `await` works: a guard that waited for its check still redirects.

For a title that comes with the data, use [`Head`](/ssr/head) with a `@state` field: it follows the page.

Give each fetch a time limit, `AbortSignal.timeout(5_000)`, so that a visitor does not wait for an API that does
not answer.

Two renders on **one** document still take turns, because they write into one `<head>`. That is a static build that
walks a site on a single DOM. A page that renders for 30 seconds there makes the ones behind it fail with an error.

### `installWindow(url, source, options?)`

The globals half on its own, for a DOM you brought yourself — a jsdom, to see whether a fault
reproduces under both, or a single document a static build walks a whole site on.

`navigation` says whose `location` and `history` the render sees. The default, `"request"`, builds
both from `url`: linkedom has neither, and each render is one request at one URL. `"dom"` takes the
DOM's own pair, for a DOM that has a working one — jsdom's `pushState` moves its location, which is
how a sequential prerender changes page without building a document per page.

That choice is an argument rather than something detected, **because detecting it does not work**.
linkedom's window falls through to `globalThis` for anything it does not define, so once a
`location` has been installed for one render, the next window reports that same object as its own —
including to `hasOwnProperty`. A "use the DOM's if it has one" rule therefore reads as true from the
second request onward and pins every later render to the first request's URL.

## `fillDocument(document)` — the `Document` it takes

Puts the render into the shell and answers the finished page.

**Every substitution is a function**, and that is not a style choice. `String.prototype.replace`
reads `$&`, `` $` ``, `$'`, `$$` and `$1` *in the replacement* as patterns, so a page rendering the
text "Save $$ today" put the marker back into its own output. The page still answered 200, with a
corrupted body. A function replacement is exempt from that reading entirely.

**The title is escaped and the head is not.** `head` is `outerHTML` serialised from real nodes, so
it is already markup; `title` is raw text read back from `document.title`. A page that takes its
title from a product name or a search term decides what lands in the document, and
`</title><script>` is a short string.

**A missing `<!--ssr-->` or `<!--head-->` is returned as it is.** It is a mistake, but a server that
throws answers 500 on every route, and a page with no app in it is the more diagnosable of the two.

**A missing `<!--portals-->` throws**, and it is the one exception. A shell with nowhere to put a
portal produces a page that looks entirely correct and then builds the modal a *second* time on
hydration, because the client found no container to adopt. Silence there ships the fault.

An empty `title` is a report that nothing set one — `renderPage` answers `""` when no
[`Head`](/ssr/head) in the tree spoke — so it is left alone rather than written. Written, it emptied
the shell's own `<title>`.

**`lang` and `dir` go on the shell's `<html>`**, replacing what it says or adding what it lacks.
They come from a [`Head`](/ssr/head#the-pages-language-lang-and-dir) in the page, so a bilingual
app's pages are not all served as the language its one shell names. A page that set neither leaves
the shell exactly as it was. Leave them out of the call and the server sends the shell's language;
the client corrects it after hydration, which a screen reader and a crawler may not wait for.

**`data` goes there too**, one `data-*` attribute per key, by the same rule — a theme a
[`Head`](/ssr/head#a-theme-on-html-data) chose is in the first paint rather than a flash later.

### `escapeHtml(value)` and `PORTAL_TARGET_ATTR`

`escapeHtml` escapes `&`, `<` and `>`. It takes `unknown` because its commonest caller is an error
page, and what a `catch` receives is not always a string.

`PORTAL_TARGET_ATTR` is the attribute a named [portal](/composition/portal) target's container
carries. The server writes it and the client resolves target names against it; the two must agree
or hydration builds a second copy.

## `parseCookies(header)` and `mimeFor(path)`

```ts
const cookies = parseCookies(req.headers.cookie);
const type = mimeFor("/assets/client.js?v=2"); // "text/javascript"
```

`parseCookies` splits on the **first** `=` only — base64 pads with `=`, so splitting on each one
truncates exactly the cookies that tend to matter. A value that is not valid percent-encoding is
kept raw rather than thrown over: `decodeURIComponent("100%")` throws, and one visitor with a
malformed cookie must not take their request down.

`mimeFor` knows the types a built client actually emits and answers `application/octet-stream` for
everything else — a wrong `Content-Type` is worse than none, because a browser acts on it. It reads
the extension itself rather than importing `node:path`, which would take back the edge-runtime
argument for three lines of code. It also strips a query and a fragment first, so `client.js?v=2`
is JavaScript; `node:path`'s `extname` gets that one wrong.

## What is not here

Routing, the ISR cache and the route plan are [`@ramonda/router/server`](/routing/server). This
package knows nothing about routes.

## Why it is a package

Every SSR app had grown its own copy of these — a DOM installer, a shell filler, a cookie parser —
and the copies drifted. Two faults were found and fixed in **one copy each**: an unescaped
`<title>`, and the `$` sequence above. The scaffolded template still shipped both. A fix that has to
be applied by hand to every app reaches one of them.

## Next

- [Rendering on the server](/ssr/render) — what calls this plumbing, and what it produces.
- [The router on the server](/routing/server) — the other half of a request, if yours has routes.
