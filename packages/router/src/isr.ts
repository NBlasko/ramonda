import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { matchParams } from "./match";
import { normalizePathname } from "./urlUtils";
import type { RoutePlan } from "./server";

/**
 * The ISR cache — the piece that makes `revalidate: 60` mean the same thing on the second
 * server as on the first.
 *
 * ## Why this is not a `Map` in your server file
 *
 * It was, and for one process a `Map` is correct. It stops being correct the moment there are
 * two: each instance caches independently, so a visitor bounces between a copy baked ten
 * seconds ago and one baked ten minutes ago depending on which one answers — with no way to
 * tell from the outside which they got. A restart empties it, so every ISR route renders cold
 * again, and a rolling deploy makes that happen repeatedly.
 *
 * So the CACHE is a store you provide (`memoryStore`, `fileStore`, or your own over Redis or
 * whatever you already run), and the POLICY — fresh / stale-while-revalidate / cold — lives
 * here, once, instead of being re-typed in every app's server file.
 *
 * ## What is cached, and what can never be
 *
 * An ISR page is SHARED: one bake is served to everyone until it is rebaked. So it is rendered
 * with the request context poisoned, exactly like a static build — a route that reads a cookie
 * or a header cannot be an ISR route, and the render throws rather than baking one visitor's
 * data into a page served to the next. That guard is in the renderer (`renderStatic`), not
 * here; this module only ever stores what the renderer agreed to hand it.
 *
 * ## Why the package now has Node types
 *
 * `fileStore` reads and writes files, so `@types/node` is in the router's tsconfig. It types the
 * whole package, so it is not what keeps Node out of the client — that is the bundle boundary,
 * unchanged: a client bundler resolves `@ramonda/router/server` to `server.browser.ts`, which
 * throws, and `index.ts` imports nothing from here.
 */

/** One baked page. Plain data, because a store may write it to disk or to another machine. */
export interface IsrEntry {
  /** The rendered HTML. */
  html: string;
  /** When it was baked, as `Date.now()` on the machine that baked it. */
  at: number;
}

/**
 * Where baked pages live. Three methods, all async so a network store fits without pretending to be
 * synchronous — `delete` joined them when a `:param` route became cacheable, because one route is then
 * as many pages as there are items and the cache has to be able to give one back.
 *
 * A store may lose an entry at any time — expiry, eviction, a cleared directory. That is not an
 * error: a missing entry is a cold render, which is always correct, only slower.
 */
export interface IsrStore {
  get(key: string): Promise<IsrEntry | undefined>;
  set(key: string, entry: IsrEntry): Promise<void>;
  /**
   * Drops one entry. Required, and it exists because a `:param` route has no fixed number of pages:
   * `/products/:id` is one route and as many pages as there are products, so the cache has to be able
   * to give one back.
   *
   * Deleting a key that is not there is not an error — a store may have lost it already, and a missing
   * entry is a cold render, which is always correct and only slower.
   */
  delete(key: string): Promise<void>;
}

/** Which of the four answers a request got. Sent as `X-Ramonda-Mode`, and useful in a log. */
export type IsrMode = "isr-hit" | "isr-stale" | "isr-cold" | "isr-failed";

/** A page whose data did not arrive: shown to whoever waits for it, and not kept. */
export interface FailedPage {
  html: string;
  /** `failed`, as `renderStatic` returns it. A page without one is kept. */
  failed?: unknown;
}

export interface IsrPage {
  html: string;
  mode: IsrMode;
}

export interface IsrCacheOptions {
  /** From `routePlan(server)` — the ISR paths and their revalidate windows. */
  plan: Pick<RoutePlan, "isr">;
  /** Where baked pages are kept. `memoryStore()` for one process, `fileStore()` for more. */
  store: IsrStore;
  /**
   * Bakes one path. This must be the SHARED render (request context poisoned) — the same call
   * the static build uses — never a per-request one.
   *
   * Hand on the `failed` that `renderStatic` returns, and a page whose data did not arrive is not
   * stored: a stale copy stays, and with none the visitor gets the page as it is, and so does whoever comes in the next ten seconds.
   */
  render(path: string): Promise<string | FailedPage>;
  /**
   * Called when BACKGROUND WORK for a page fails — a rebake, or an eviction — and when a page's data
   * did not arrive, which the visitor sees as the page's own message. None has another way
   * to be seen: the visitor already has an answer by then, and no failure is theirs to receive.
   *
   * It said "a background rebake" and only a rebake reached it, until eviction did. The `path` is the
   * page the work was ABOUT, not the one being served — an eviction of `/products/1` while serving
   * `/products/2` reports `/products/1`, because that is the page an operator has to go and look at.
   *
   * Default: log to stderr.
   */
  onError?(path: string, error: unknown): void;
  /**
   * How many pages this cache may hold before it starts giving one back. **Required when any ISR
   * route takes a `:param`**, and refused otherwise as a number with nothing to bound.
   *
   * A route without params has one page, so the old cache could not grow: the count was the number of
   * routes. `/products/:id` is one route and as many pages as there are products, and a crawler
   * walking `/products/1`…`/products/100000` would otherwise fill a disk with pages nobody asked for.
   *
   * ## Least RECENTLY used, not least often
   *
   * Evicting the fewest hits is the intuitive rule and it does the opposite of what it looks like.
   * Counts accumulate, so a product that was popular last week keeps its ten thousand and a page that
   * went viral an hour ago has three — and a brand new entry always has the fewest, so it is always
   * the first one thrown out. Fixing that needs the counters to decay, which needs a clock, which
   * needs a test that depends on one.
   *
   * Recency needs none of it and adapts by itself: whatever is being asked for keeps moving to the
   * back of the queue. A JavaScript `Map` iterates in insertion order, so the whole policy is a
   * delete-and-set on a hit and one `keys().next()` on an eviction.
   *
   * And the TTL is why the policy matters less than the CAP: every entry dies after `revalidate`
   * seconds anyway, so this is never choosing between a fresh page and an ancient one — it is choosing
   * among pages that are all at most one window old. The bound is protection from BREADTH in a single
   * window, and against breadth any eviction works.
   *
   * ## What it does not promise
   *
   * The count is per PROCESS. Two instances over one `fileStore` directory each bound their own view,
   * so what is on disk can be up to twice this. That is honest rather than fixed: making it exact means
   * the store owning the bound and enumerating itself, which is a different design and not one this
   * needed yet.
   */
  maxPages?: number;
  /** Test seam. */
  now?(): number;
}

export interface IsrCache {
  /**
   * The page for `path`, or `undefined` when it is not an ISR route — so a server can write
   * `const page = await isr.serve(path); if (page) …` and fall through to its own dynamic path.
   *
   * Fresh → the cached copy. Stale → the cached copy NOW, with a rebake started behind it.
   * Nothing cached → renders inline and waits, because there is nothing else to send. When its data
   * did not arrive, the page is sent and not kept.
   */
  serve(path: string): Promise<IsrPage | undefined>;
}

/**
 * A plain log line, and this package has no diagnostic prefix of its own for the reason: a rebake
 * that fails is an operational event — a slow origin, a 500, a timeout — not a mistake in the
 * caller's code, so there is no fix to write beside it. It belongs in a server log next to the
 * request it failed, which is where it goes.
 */
function defaultOnError(path: string, error: unknown): void {
  /**
   * `%s`, not an interpolated path, because `console.error` treats its FIRST argument as a format
   * string. A path containing `%s` would consume the `error` argument into the message, and the
   * reason the rebake failed — the only thing this callback exists to deliver — would vanish:
   *
   *   of /about%s failed:  →  "of /aboutupstream down failed:"   (no error printed)
   *
   * A route key comes from the app's own table, so nothing hostile reaches here. It costs nothing
   * to be right anyway, and the placeholder form is what Node's own logging expects.
   */
  // "background work", not "rebake": an eviction reaches this too, and naming the wrong operation sends
  // an operator to look at the wrong thing. The error itself says which.
  console.error("[ramonda:isr] background work for %s failed:", path, error);
}

/** How long a page that failed is left alone, unless its own window is shorter. */
const RETRY_AFTER = 10_000;

interface Baked {
  html: string;
  failed?: unknown;
}

export function createIsrCache(options: IsrCacheOptions): IsrCache {
  const { plan, store, render, onError = defaultOnError, maxPages, now = Date.now } = options;

  /**
   * A route with no params is one page, so its window is found by its own name.
   *
   * Asked FIRST, and not only for speed: a literal route and a pattern can both match one path —
   * `/products/new` and `/products/:id` — and the literal one is the page somebody wrote.
   */
  const exact = new Map(
    plan.isr.filter((route) => !route.path.includes(":")).map((route) => [route.path, route.revalidate * 1000]),
  );

  /**
   * A route WITH params, in table order, because that is the order the router itself matches in.
   *
   * This is the half that was missing: `plan.isr` carried `/products/:id` and the window map was keyed
   * by that string, so a request for `/products/7` looked up `/products/7`, found nothing, and the
   * caller fell through to its dynamic branch — rendering per request with the real request context,
   * which is the opposite of what `revalidate` asks for. Measured, and silent.
   */
  const patterned = plan.isr
    .filter((route) => route.path.includes(":"))
    .map((route) => ({ pattern: route.path, ttl: route.revalidate * 1000 }));

  if (patterned.length > 0 && (maxPages === undefined || maxPages < 1)) {
    throw new Error(
      `[Ramonda] ${patterned.map((route) => `\`${route.pattern}\``).join(", ")} ${
        patterned.length === 1 ? "is an ISR route that takes" : "are ISR routes that take"
      } a \`:param\`, so the number of pages is the number of items — pass \`maxPages\` to ` +
        `createIsrCache to say how many may be held at once. Without it one crawler walking the ids ` +
        `fills the store with pages nobody asked for.`,
    );
  }
  if (patterned.length === 0 && maxPages !== undefined) {
    throw new Error(
      "[Ramonda] `maxPages` was given but no ISR route takes a `:param`, so the number of pages is " +
        "already the number of routes and there is nothing to bound. Remove it.",
    );
  }

  const ttlFor = (path: string): number | undefined => {
    const literal = exact.get(path);
    if (literal !== undefined) return literal;
    for (const route of patterned) if (matchParams(path, route.pattern) !== null) return route.ttl;
    return undefined;
  };

  /**
   * What this process holds, in the order it was last WANTED — the whole of the LRU.
   *
   * A `Set` iterates in insertion order, so `delete` then `add` on a hit moves a key to the back and
   * the first key not in `leaving` is the one nobody has asked for longest.
   */
  const held = new Set<string>();

  /**
   * Keys whose `store.delete` has been issued and whose reply has not landed.
   *
   * The key stays in `held` — a write in that window has to be able to find it — and this set is what
   * every question about that window is answered from. Three of them, and one membership test each:
   *
   * - **Not counted.** A page whose deletion is already committed is not a page the cache holds, so
   *   counting it makes a CONCURRENT pass evict one live page too many. Measured with `maxPages: 1`
   *   over a store whose `delete` pays a round trip: a hit arriving in the window trimmed again,
   *   picked the page baked one request earlier, and the cache allowed one page held **zero**.
   * - **Not picked.** So a pass evicts the page it meant to rather than one already condemned. This
   *   one is a cost, not a fault: removing the test costs a second `store.delete` for a key the first
   *   pass is already deleting, and a moment over the cap. Measured — the pages that survive are the
   *   same either way, and no test in this file fails without it.
   * - **Was anything WRITTEN here?** `recordWrite` removes the key, so a key still in this set when
   *   the reply lands had only READS in the window and is forgotten; a key already gone from it was
   *   rebuilt, and forgetting it would orphan the entry `bake` just stored. Since `bake` waits for the
   *   delete of its own key (see `deleting`), a write no longer lands inside the window, and this is
   *   the second guard rather than the only one: it still holds if a write ever does.
   */
  const leaving = new Set<string>();

  /**
   * Each in-flight `store.delete`, by key, settled either way — so a write can wait for it.
   *
   * A rebake that lands while its own key is being evicted used to WRITE FIRST, and the delete already
   * in flight then removed the new bake: an entry lost, and a key left in the count with nothing behind
   * it, so the next insert took a live page too (bug list #29). Compare-and-set in `IsrStore` was the
   * fix on offer, and most stores cannot give it. It is not needed: this process issued both calls, so
   * it orders them. `bake` waits for the delete of its own key, and the store receives "delete, then
   * set" — the order every store applies correctly. Across processes nothing is promised here, as for
   * the count itself.
   *
   * The cost: a COLD request for a page whose eviction is travelling waits that delete's round trip
   * before its page is stored and sent. Only that page, only in that window.
   */
  const deleting = new Map<string, Promise<void>>();

  /** A read: recency only. Nothing was stored, so a condemned key stays condemned. */
  const touch = (path: string): void => {
    held.delete(path);
    held.add(path);
  };

  /**
   * A write: recency, AND the key is no longer condemned — `bake` has just stored a new entry under
   * it, so the delete that may still be in flight is about a page that no longer exists.
   */
  const recordWrite = (path: string): void => {
    touch(path);
    leaving.delete(path);
  };

  /**
   * Runs the eviction without letting it fail the answer.
   *
   * `fileStore.delete` swallows everything for this reason, but `IsrStore` is an interface an app
   * implements and its contract only promises that a MISSING key is not an error. A store over Redis
   * that is down would otherwise turn a page that rendered and stored fine into a rejected `serve` —
   * measured: `delete` throwing made `serve("/products/2")` reject while `/products/2` sat in the
   * store. An eviction that cannot happen is a cache one entry too large, which the next request
   * tries again; a 500 is a page the visitor does not get.
   */
  const guarded = async (path: string, work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      onError(path, error);
    }
  };

  /** Names the operation, since `onError` receives failures from two of them now. */
  const evicting = (key: string, error: unknown): Error =>
    new Error(`evicting the least recently asked-for page, \`${key}\``, { cause: error });

  /**
   * The least recently asked-for key that is not already on its way out.
   *
   * A scan rather than `keys().next()`, and it is bounded by `leaving.size` — the number of deletes
   * this process has in flight, which is its request concurrency, not the size of the cache.
   */
  const oldestNotLeaving = (): string | undefined => {
    for (const key of held.keys()) if (!leaving.has(key)) return key;
    return undefined;
  };

  /**
   * Brings the cache back under the cap, and it runs after EVERY answer rather than only after a bake.
   *
   * Only-after-a-bake was wrong in a way that showed up one restart later: a `fileStore` directory
   * holds pages this process never wrote, so `held` starts empty, nothing is ever over the cap from
   * this process's point of view, and the store is never trimmed. Measured before the fix — a store
   * seeded with five entries and `maxPages: 2` served five hits and dropped nothing. `held` grew one
   * key per distinct path with no bound at all, which is the exact crawler shape the cap exists to
   * stop.
   */
  const trim = async (): Promise<void> => {
    if (maxPages === undefined) return;
    // `leaving` is discounted: those pages are on their way out, so another pass must not evict for them.
    while (held.size - leaving.size > maxPages) {
      const key = oldestNotLeaving();
      /**
       * Cannot happen, and is here rather than as an assertion because the reason is two lines apart.
       *
       * `leaving` only ever holds keys taken from `held`, and the condition above says
       * `held.size - leaving.size > maxPages >= 0` — so the difference is non-empty and there is
       * always a key to pick.
       */
      if (key === undefined) return;
      leaving.add(key);

      // A store may have lost it already; `delete` is documented not to mind.
      // In a promise, so a store that THROWS rather than rejecting is caught below like one that rejects —
      // `IsrStore` promises a promise, and an app's store can still throw first (found by review).
      const deleted = new Promise<void>((resolve) => resolve(store.delete(key)));
      const settled = deleted.then(
        () => {},
        () => {},
      );
      deleting.set(key, settled);
      try {
        await deleted;
      } catch (error) {
        settle(key, settled);
        leaving.delete(key);
        // Reported against the page that could not be dropped, which is the one to go and look at.
        onError(key, evicting(key, error));
        /**
         * Moved to the BACK and kept, then this pass stops.
         *
         * Kept because the store still has it, and dropping the key here would orphan that entry for
         * good. Moved because the same key would otherwise stay the oldest, so every later trim would
         * pick it, fail on it and evict nothing — measured, a single un-deletable key let a store grow
         * to thirty entries under a cap of two. Now the next request's trim picks a different one.
         *
         * And this pass STOPS rather than continuing to the next key: if every delete fails, a loop
         * that carried on would move keys to the back for ever without the size ever dropping.
         */
        touch(key);
        return;
      }

      /**
       * Forgotten only if nothing was WRITTEN under this key while the delete was in flight.
       *
       * Still condemned means every request in that window was a READ: the store entry is gone, so the
       * key goes with it. Already uncondemned means `recordWrite` ran — the miss it answered was caused
       * by this very delete — and forgetting the key would leave that entry with nothing in the count
       * pointing at it, which no later trim could reach.
       */
      settle(key, settled);
      if (leaving.delete(key)) held.delete(key);
    }
  };

  /** Clears `deleting` once a delete settles, unless a newer one for the key has taken its place. */
  const settle = (key: string, settled: Promise<void>): void => {
    if (deleting.get(key) === settled) deleting.delete(key);
  };

  /**
   * Rebakes in progress, so a stale page under load starts ONE render rather than one per
   * request. Without it a slow page plus real traffic is a self-inflicted stampede: every
   * request that arrives during the rebake sees the same stale entry and starts its own.
   *
   * Per process, which is all an in-process map can promise. Across instances the stored `at`
   * bounds the damage — each instance rebakes at most once per window — but two instances can
   * still bake the same page at the same moment. That is wasted work, never a wrong answer:
   * both renders produce the same shared page, and the later write wins.
   */
  const inFlight = new Map<string, Promise<Baked>>();

  /**
   * Pages that failed a moment ago, left alone for a while: the next visit would start the render again, and
   * pages render one at a time, so with the API down every other page would wait behind one that cannot succeed.
   *
   * `html` is the page as it came out, for a visitor to a page with no stored copy. In memory only, served no
   * longer than the wait, and no more of them than `maxPages`.
   */
  const failures = new Map<string, { at: number; html?: string }>();

  const noteFailure = (path: string, error: unknown, html?: string): void => {
    const at = now();
    for (const [key, failure] of failures) if (at - failure.at >= RETRY_AFTER) failures.delete(key);
    failures.delete(path);
    failures.set(path, { at, html });
    // A map iterates in insertion order, so the first is the oldest.
    if (maxPages !== undefined && failures.size > maxPages) failures.delete(failures.keys().next().value as string);
    onError(path, error);
  };

  const failedLately = (path: string, ttl: number): { html?: string } | undefined => {
    const failure = failures.get(path);
    return failure !== undefined && now() - failure.at < Math.min(ttl, RETRY_AFTER) ? failure : undefined;
  };

  function bake(path: string): Promise<Baked> {
    const running = inFlight.get(path);
    if (running) return running;

    const work = render(path)
      .then(async (page) => {
        const { html, failed } = typeof page === "string" ? { html: page, failed: undefined } : page;
        if (failed !== undefined) return { html, failed };
        // After any delete of this key that is still in flight — see `deleting`. Awaited only when there
        // is one: an `await` of nothing still yields a turn, and that reordered every bake's write. A
        // loop, because a delete that failed keeps its key, and a later trim may pick it again while this
        // waits; nothing can start one between the last check and the `set`, which is the same turn.
        for (let pending = deleting.get(path); pending !== undefined; pending = deleting.get(path)) await pending;
        await store.set(path, { html, at: now() });
        /**
         * Recorded HERE, beside the write, and that is the fix for an orphan.
         *
         * The stale path trims before starting the rebake, so an entry could be evicted — gone from
         * `held` and from the store — while its rebake was in flight, and the landing rebake then
         * wrote it back into a store `held` no longer knew about. Measured with `maxPages: 1`: two
         * entries in a store allowed one, and still two after five more requests, because no trim
         * could see the one nobody had recorded.
         *
         * A write is what puts a page in the store, so a write is what the count has to follow.
         */
        recordWrite(path);
        failures.delete(path);
        await guarded(path, trim);
        return { html };
      })
      .finally(() => {
        inFlight.delete(path);
      });

    inFlight.set(path, work);
    return work;
  }

  /** A rebake behind the visitor. Those who arrive while it runs start none, so it is reported once. */
  async function rebake(path: string): Promise<void> {
    if (inFlight.has(path)) return;
    try {
      const { failed } = await bake(path);
      if (failed !== undefined) noteFailure(path, failed);
    } catch (error) {
      noteFailure(path, error);
    }
  }

  return {
    async serve(requested: string): Promise<IsrPage | undefined> {
      // One page for `/about` and `/about/`, as the Router and `matchCompiled` have it: matched and
      // cached under the one path (round 4 of fix/router-lock-and-shapes).
      const path = normalizePathname(requested);
      const ttl = ttlFor(path);
      if (ttl === undefined) return undefined;

      const cached = await store.get(path);

      /**
       * Recency is recorded only for a page the store actually HOLDS, and that is the fix for a
       * phantom.
       *
       * It used to be recorded before the read, for every request. A cold render that REJECTED then
       * left a key in `held` with nothing behind it, and the cap counted it — measured with
       * `maxPages: 2`, one failed render made the next successful one drop BOTH live pages, leaving
       * one page in a cache allowed two. Every failure cost a live slot.
       */
      if (cached !== undefined && now() - cached.at < ttl) {
        touch(path);
        await guarded(path, trim);
        return { html: cached.html, mode: "isr-hit" };
      }

      if (cached !== undefined) {
        touch(path);
        await guarded(path, trim);
        // Stale-while-revalidate: the visitor waits for nothing. `catch` rather than `await`
        // — a failed rebake must not turn a servable stale page into a 500.
        if (failedLately(path, ttl) === undefined) void rebake(path);
        return { html: cached.html, mode: "isr-stale" };
      }

      // Cold: there is no previous copy, so this one request pays for the render. It throws on
      // failure, and should — there is nothing to send instead. Nothing is recorded until the write
      // inside `bake` has happened, which is also where the trim is, so there is one place for both.
      const lately = failedLately(path, ttl)?.html;
      if (lately !== undefined) return { html: lately, mode: "isr-failed" };
      const started = !inFlight.has(path);
      const { html, failed } = await bake(path);
      if (failed === undefined) return { html, mode: "isr-cold" };
      // Once for the render, and not for each visitor who waited for it.
      if (started) noteFailure(path, failed, html);
      return { html, mode: "isr-failed" };
    },
  };
}

/**
 * Keeps baked pages in this process.
 *
 * Right for a single instance, and for development. Not right for more than one: two processes
 * hold two independent caches, so which copy a visitor gets depends on which one answered, and
 * a restart starts over.
 *
 * It used to say it "cannot grow on its own", because it was bounded by the number of ISR routes. That
 * stopped being true when a `:param` route became cacheable — one route, as many pages as there are
 * items — so the bound moved to `maxPages` on the cache, which is required for exactly those routes.
 */
export function memoryStore(): IsrStore {
  const entries = new Map<string, IsrEntry>();
  return {
    async get(key) {
      return entries.get(key);
    },
    async set(key, entry) {
      entries.set(key, entry);
    },
    async delete(key) {
      entries.delete(key);
    },
  };
}

export interface FileStoreOptions {
  /** Directory to keep baked pages in. Created on first write. */
  dir: string;
}

/**
 * Keeps baked pages in a directory.
 *
 * Survives a restart, and is shared by every instance that mounts the same directory — a
 * shared volume, or simply several processes on one machine. For instances that share nothing,
 * write an `IsrStore` over whatever they DO share (Redis, Memcached, a database table); the
 * interface is three small methods on purpose.
 *
 * Writes are atomic: the page goes to a temporary file and is renamed into place, so a reader
 * never sees half of one. A read that fails for any reason — missing, truncated, not JSON —
 * answers `undefined`, which is a cold render rather than a broken page.
 */
export function fileStore(options: FileStoreOptions): IsrStore {
  const { dir } = options;

  // One flat directory: a path is a filename, with the slashes encoded. `/` becomes `%2F`,
  // which is why no nested directories have to be created or cleaned up.
  const fileFor = (key: string) => join(dir, `${encodeURIComponent(key)}.json`);

  return {
    async get(key) {
      try {
        const raw = await readFile(fileFor(key), "utf8");
        const parsed: unknown = JSON.parse(raw);
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          typeof (parsed as IsrEntry).html !== "string" ||
          typeof (parsed as IsrEntry).at !== "number"
        ) {
          return undefined;
        }
        return parsed as IsrEntry;
      } catch {
        return undefined;
      }
    },

    async set(key, entry) {
      await mkdir(dir, { recursive: true });
      const file = fileFor(key);
      // The suffix has to be unique: two instances writing the same page at the same moment
      // would otherwise share one temporary file and rename a half-written one into place.
      const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(entry), "utf8");
        await rename(temp, file);
      } catch (error) {
        await unlink(temp).catch(() => {});
        throw error;
      }
    },

    async delete(key) {
      // A missing file is the state this asks for, so `ENOENT` is success. Anything else — a
      // permission, a read-only mount — is swallowed too, deliberately: an eviction that cannot happen
      // must not turn a served page into a 500, and the entry it failed to drop expires on its own.
      await unlink(fileFor(key)).catch(() => {});
    },
  };
}
