---
"@ramonda/core": patch
"@ramonda/server": patch
"create-ramonda": patch
---

Two requests that arrive together each get their own page. A server installs each request's DOM and then asks for the render, and renders take turns, so one that waited was made from the address of the last request to arrive. On a server with pages that wait for data, a visitor could be sent another visitor's page. Every version before this one that renders on a server is affected.

`renderPage` and `renderStatic` now keep the DOM installed when they are called, through the wait and through every `await`. Upgrade `@ramonda/core` and `@ramonda/server` together: the fix needs both. Call `renderPage` right after `installDom`, with no `await` in between. `renderStatic` takes its turn as `renderPage` does, so a page baked for the cache and a live one do not meet. A render that takes more than ten seconds lets the next one start beside it, so one that waits for an answer that never comes no longer stops every page.

In a project made earlier, the development server awaits between the two. In `server.mjs`, in `renderDev`, call `installDom` once more on the line before `render()`.
