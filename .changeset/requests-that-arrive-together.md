---
"@ramonda/core": minor
"@ramonda/server": minor
"create-ramonda": patch
---

Two requests that arrive together each get their own page. A server installs each request's DOM and then asks for the render, and renders take turns, so one that waited was made from the address of the last request to arrive. On a server with pages that wait for data, a visitor could be sent another visitor's page. Every version before this one that renders on a server is affected.

`renderPage` and `renderStatic` now keep the DOM installed when they are called, through the wait and through every `await`. Upgrade `@ramonda/core` and `@ramonda/server` together: the fix needs both, and `AsyncLocalStorage`. Call `renderPage` right after `installDom`, with no `await` in between.

In a project made earlier, the development server awaits between the two. In `server.mjs`, in `renderDev`, call `installDom` once more on the line before `render()`.

**Breaking:** `renderStatic` takes its turn as `renderPage` does, and keeps it while it waits for data. A bake whose fetch never answers holds up every page after it, so give the fetch a time limit: `AbortSignal.timeout(5_000)`. A page that fetches a cached page of its own server while it renders now waits for itself, as it did for one rendered per request: call the function that reads the data instead.

**Breaking:** a page asked for from inside the render of another one is refused with a message, awaited or not, since the two could wait for each other for good. Render it before the page, or after the page is sent.
