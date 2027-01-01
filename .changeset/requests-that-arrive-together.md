---
"@ramonda/core": patch
"@ramonda/server": patch
"create-ramonda": patch
---

Two requests that arrive together each get their own page. A server installs each request's DOM and then asks for the render, and renders take turns, so one that waited was made from the address of the last request to arrive. On a server with pages that wait for data, a visitor could be sent another visitor's page. Every version before this one that renders on a server is affected.

`renderPage` and `renderStatic` now keep the DOM installed when they are called, through the wait and through every `await`. Upgrade `@ramonda/core` and `@ramonda/server` together: the fix needs both. Call `renderPage` right after `installDom`, with no `await` in between. `renderStatic` takes its turn as `renderPage` does, so a page baked for the cache and a live one do not meet. The bake now holds its turn while it waits for data, so give a slow fetch a time limit. A page asked for from inside the render of another one is refused with a message, awaited or not, since the two could wait for each other for good. Render it before the page, or after the page is sent. The refusal needs `AsyncLocalStorage`, as the rest of this does.

In a project made earlier, the development server awaits between the two. In `server.mjs`, in `renderDev`, call `installDom` once more on the line before `render()`.
