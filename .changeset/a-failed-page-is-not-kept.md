---
"@ramonda/core": minor
"@ramonda/query": minor
"@ramonda/router": minor
"create-ramonda": minor
---

**Breaking:** a page whose data did not arrive is no longer kept.

With the API down, an ISR page that said "could not load" was stored over the good copy and served until the next successful rebake, and a build wrote such a page to the site. Now the good copy stays, a visitor with no copy to get is sent the page and it is not stored, and `npm run build` stops and names the page.

- `renderStatic` and `renderPage` return `failed`, an `Error`, beside the page. A `Query` with no data, an `AsyncLoad` and an `ErrorBoundary` that shows its fallback report theirs, and a `@mounted` of your own reports one by rejecting. A component that catches its error and shows it says so with the new `reportServerFailure`.
- The `render` of `createIsrCache` may return `{ html, failed }`. `IsrMode` has a fourth value, `isr-failed`.
- A page that failed is tried again after ten seconds, or after `revalidate` if that is shorter, and not on the next visit.

Upgrade `@ramonda/core` together with `@ramonda/query`: this version of `query` does not start with an older `core`.

A new project has this. In one made earlier, change two files.

In `server.mjs`, `bakeShared` takes `failed` from `prerender(path)` and returns `{ html: fillDocument({ … }), failed }` in place of the document.

In `scripts/prerender.mjs`, take `failed` from `prerender(path)` and add this after the check of `blockedBy`. Do the same for the page written as `404.html`:

```js
if (failed !== undefined) {
  console.error(`  ✗ ${path} — its data did not arrive:`, failed);
  blocked++;
  continue;
}
```

`blocked` is what makes the script exit with 1, so the build stops. Without it, the site is published with the page missing.

When a page is fine without some of its data, catch the error in the query's `fetch` and return an answer such as `null`. Do the same for a 404: a `fetch` that throws on a removed item keeps the item's old page in the cache.
