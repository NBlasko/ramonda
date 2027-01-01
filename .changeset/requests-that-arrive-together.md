---
"@ramonda/core": minor
"@ramonda/server": minor
"create-ramonda": patch
---

Two requests that arrive together each get their own page. A server installs each request's DOM as the request arrives, and pages render one at a time, so a page that waited for its turn or for its data went on with the address of the last request to arrive. On a server with pages that wait for data, a visitor could be sent another visitor's page. Every version before this one that renders on a server is affected.

`installDom` now prepares the DOM for its page, and `renderPage` and `renderStatic` put it in place when the page's turn comes and keep it there until the page is done. Upgrade `@ramonda/core` and `@ramonda/server` together: the fix needs both. Call `renderPage` right after `installDom`, with no `await` in between.

In a project made earlier, the development server awaits between the two. In `server.mjs`, in `renderDev`, call `installDom` once more on the line before `render()`, and hand `render` the address: ``render({ url: new URL(`http://localhost:${PORT}${url}`) })``. Between `installDom` and `renderPage`, `location` may still be another page's. In `renderProd`, write the address as ``new URL(`${origin}${url}`)``: `new URL(url, origin)` reads a path such as `//evil.com/x` as another host's.

**Breaking:** `renderStatic` takes its turn as `renderPage` does, and keeps it while it waits for data. Give a slow fetch a time limit: `AbortSignal.timeout(5_000)`. Once a page has rendered for 30 seconds, the ones behind it are refused with an error; they used to wait for good.

**Breaking:** a page asked for with `renderStatic` from inside the render of another one waits for that one to end, and is refused after those 30 seconds. Render it before the page, or after the page is sent.
