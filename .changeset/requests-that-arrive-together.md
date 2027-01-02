---
"@ramonda/core": minor
"@ramonda/server": minor
"@ramonda/router": patch
"create-ramonda": patch
---

Requests that arrive together each get their own page, and none waits for another's data. A server installs each request's DOM as the request arrives, and a page that waited for its turn or for its data went on with the address of the last request to arrive: on a server with pages that wait for data, a visitor could be sent another visitor's page. Every version before this one that renders on a server is affected.

Each page now has its own `document`, address, head, portals and queue, in place while a piece of its work runs. With an API that answers in 100 ms, the last of thirty visitors waited three seconds, and now waits a tenth of one. Upgrade `@ramonda/core`, `@ramonda/server` and `@ramonda/router` together. Core and server need each other, and an older router sends a visitor to the wrong page when a guard navigates to a relative address after an `await`. Also, with an older `@ramonda/server` a page that renders beside another is stopped with an error. Call `renderPage` right after `installDom`, with no `await` in between.

In a project made earlier, the development server awaits between the two. In `server.mjs`, in `renderDev`, call `installDom` once more on the line before `render()`, and hand `render` the address: ``render({ url: new URL(`http://localhost:${PORT}${url}`) })``. Between `installDom` and `renderPage`, `location` may not be read. In `renderProd`, write the address as ``new URL(`${origin}${url}`)``: `new URL(url, origin)` reads a path such as `//evil.com/x` as another host's.

**Breaking:** after an `await` in a component, the global `document` and `location` on the server are nobody's page: an empty document at the address `/`. The first use of `location`, `history` or `document.title` there is logged, and nothing written to them is kept. The same holds once the page is done: take the title and the head from what `renderPage` returns. Read them before the first `await`, as `requestContext()` is read, and set a title with `Head`. `requestContext().url` follows the same rule in a page that is baked, where it could be read later.

**Breaking:** two renders on one `document`, as in a build that walks a site on a single DOM, take turns, `renderStatic` among them. Once a page there has rendered for 30 seconds, the ones behind it are refused with an error.

A component that throws while it renders again on the server, after its data came, fails its page: `renderPage` rejects with the error. It used to be an uncaught exception, which ends the process.
