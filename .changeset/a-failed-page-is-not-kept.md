---
"@ramonda/core": minor
"@ramonda/query": minor
"@ramonda/router": minor
"create-ramonda": minor
---

**Breaking:** a page whose data did not arrive is no longer kept.

With the API down, an ISR page that said "could not load" was stored over the good copy and served until the next successful rebake, and a build wrote such a page to the site. Now the good copy stays, a visitor with no copy to get is sent the page and it is not stored, and `npm run build` stops and names the page.

- `renderStatic` returns `failed`, the first error, beside `html`. A `Query` and an `AsyncLoad` report theirs. A `@mounted` of your own reports one by rejecting, or by returning the error it caught.
- The `render` of `createIsrCache` may return `{ html, failed }`. `IsrMode` has a fourth value, `isr-failed`.
- A rebake that failed is tried again after ten seconds, or after `revalidate` if that is shorter, and not on the next visit.

A new project has this. In one made earlier, change two files. In `server.mjs`, `bakeShared` takes `failed` from `prerender(path)` and returns `{ html: fillDocument({ … }), failed }` in place of the document. In `scripts/prerender.mjs`, take `failed` from `prerender(path)` in the same way, and do not write the page when it is set.

When a page is fine without some of its data, catch the error in the query's `fetch` and return an answer such as `null`.
