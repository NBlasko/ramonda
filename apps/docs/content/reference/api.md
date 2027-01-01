---
title: API
description: Every export in every package, with what it is for.
section: Reference
order: 112
---

# API

**Casing tells you where a decorator goes.** `PascalCase` is a class decorator —
`@StableProps`. `camelCase` goes on a member — `@state`, `@compute`, `@mounted`,
`@watchProp`. Nothing else distinguishes them at a glance, and the two groups are used in
different places, so the convention carries its weight.

Everything every package exports. Each entry links to the page that explains it.

## The packages

| Package | What it is for | Added by `create-ramonda` |
|---|---|---|
| `@ramonda/core` | Components, decorators, the JSX runtime. [Core concepts](/concepts) | always |
| `@ramonda/build` | The bundler settings, as a Vite plugin and esbuild options. [Configuring your build](/reference/build) | always |
| `@ramonda/check` | Static checks before the page runs: `ramonda-check` and `ramonda-check-bundle`. [Checking your app](/reference/check) | always |
| `@ramonda/css` | Style blocks — real CSS beside the markup, compiled to classes. [Style blocks](/style-blocks) | `css`, on by default |
| `@ramonda/router` | Routes, links and navigation. [Routing](/routing) | `router`; always with SSR |
| `@ramonda/query` | Cached, race-free async data. [Async data](/query) | `query` |
| `@ramonda/form` | Typed fields and schema validation. [Forms](/forms) | `form` |
| `@ramonda/lens` | Immutable updates by path. [Immutable updates](/lens) | `lens` |
| `@ramonda/server` | A DOM for a server render, and the document it goes into. [Server rendering](/ssr/server) | always with SSR |
| `@ramonda/testing-library` | Rendering and querying components in tests. [Testing](/testing) | `testing` |
| `@ramonda/devtools` | The development panel. [Devtools](/devtools) | `devtools`, on by default |
| `@ramonda/mcp` | An MCP server: a coding agent checks its code with your checks and reads these docs. [The MCP server](/reference/mcp) | `mcp` |
| `create-ramonda` | The scaffolder that starts a project. [create-ramonda](/reference/create-ramonda) | — you run it |

Where the last column has a word, it is the one [`--add`](/reference/create-ramonda) takes. A
package not added at the start is installed like any other, later.

---

## `@ramonda/core`

### Classes

| | |
|---|---|
| `Component<P>` | The base class. Extend it and implement [`render()`](/concepts/components). |
| `Hook<O>` | State and lifecycle with [no element](/hooks). |
| `createRef<T>()` | Makes a ref, typed `Ref<T>`, that holds a real DOM node. [Refs](/concepts/refs) |
| `merge(previous, next, identity?)` | Keeps the previous value where the new one equals it, so a refetch is not a change. With `identity`, a row that moved is shared too. [Lists](/lists#refetched-data-and-objects-that-are-re-created) |
| `list<T>(each, render)` | Renders a list, one row per item. `render` is a function taking one item and returning one element with a `key` computed from the item. [Lists](/lists) |
| [`@StableProps(...names)`](/reference/decorators/StableProps) | Declares which props are values, so a caller writes the plain literal. On a hook and on a component alike. [Writing a hook](/hooks/writing#when-a-value-in-the-bag-should-keep-its-identity) · [A prop that is a value](/concepts/props#a-prop-that-is-a-value) |
| `Head` | Per-page `<title>` and `<meta>`. [Head and metadata](/ssr/head) |
| `Timeout` / `Interval` | A scheduled call the app starts and the framework clears: `this.use(Timeout, () => ({ run }))`, then `start(ms)` and `stop()`. One instance is one timer; `start` returns whether it started, and teardown clears it. [Timers](/concepts/timers#a-timer-that-starts-when-you-say-timeout-and-interval) |
| `Active` | Which row is the active one: `this.use(Active, () => ({ value: this.selectedId }))`, then `this.selection.is(item.id)` in the row; the key's type is the value's. A change builds again only the rows whose answer changed. [The selected row](/lists#the-selected-row) |
| `Listener` | A DOM listener the app arms and the framework removes: `this.use(Listener, () => ({ on: "document", type: "keydown", run }))`, then `listen()` and `stop()`. The target is named — `"window"`, `"document"` or a function — so a server render has nothing to evaluate. One instance is one listener, and teardown removes it. |
| `EventOn<T, E>` | The type to annotate a handler with when it reads a field off its OWN element: `onChange(e: EventOn<HTMLInputElement>)`, passed as `onchange={this.onChange}`. `currentTarget` is the element the listener is attached to; `target` is deliberately left as `EventTarget \| null`, because for anything that bubbles it is a descendant. |
| `Portal` | Renders a subtree into a DOM target elsewhere — e.g. `document.head`. [Portal](/composition/portal) |
| `portalTarget(name)` | Names a portal target outside the app's root, so it exists on the server too. `PORTAL_TARGET_ATTR` marks the container a shell emits. [Portal](/composition/portal) |
| `Select` | A `<select>`, whose value is which of its children is chosen. The plain tag is refused: `selected` on an option means whatever the render order made it mean. `<option>` is untouched. [Fields](/forms/fields#a-choice-lives-on-select) |
| `forwarded(this, consumed)` | Every prop a component does not consume itself, to spread onto the one element it wraps — `{...this.props}` spreads nothing, because props are read key by key. `Select` and the router's `Link` are built with it. |
| `TextArea` | A `<textarea>`, whose value is the element's TEXT rather than an attribute. The plain tag is refused: nothing written as an attribute can carry the value, so a served page showed an empty field. [Fields](/forms/fields#textarea-a-textarea-keeps-its-value-inside-the-element) |
| `AsyncLoad` | Loads a module the first time it is rendered. [Lazy loading](/composition/lazy) |
| `ErrorBoundary` | Catches what a subtree throws while rendering. [Error boundaries](/composition/error-boundaries) |
| `createContext(default, options?)` | Returns `[Provider, Consumer]`. Options: `label` names the pair in devtools; `optional: true` says the default is a real answer, so a consumer with no provider above it is not reported. [Context](/composition/context) |

### Entry points

| | |
|---|---|
| `bootstrap(vnode, element)` | Mounts an app. |
| `unmount(element)` | Tears down everything `bootstrap` mounted, running `@destroyed` throughout. Removing the element is **not** a substitute. |
| `__h(tag, props, ...children)` | The vnode factory, for a tag that is a value or children you have to spread. Compiled JSX does **not** call it — that goes through the `@ramonda/core/jsx-runtime` import the compiler writes. [JSX](/concepts/jsx) |

### Server rendering

| | |
|---|---|
| `renderPage(vnode, opts?)` | An app → `{ body, title, head, lang, dir, data, portals }`, awaiting async lifecycle. `opts.request` makes it a per-request render so `requestContext()` returns real values. [Details](/ssr/render) |
| `renderStatic(vnode, url)` | A build-time render with the request context poisoned — returns `{ html }` to bake or `{ blockedBy }` if the route read per-request data. With `failed` beside `html`, the page's data did not arrive. |
| `renderDocument(page, options?)` | Wraps a rendered page in a complete document. [Static builds](/ssr/static) |
| `hydrateRoot(vnode, element)` | Adopts the server's DOM instead of rebuilding it. |
| `ServerRedirect` | Thrown by `renderPage` when a render asks to redirect; catch it and answer with a 302. [Guards](/routing/server) |
| `captureServerRedirect()` | Low-level hook to record a server redirect for the current render. [Guards](/routing/server) |
| `reportServerFailure(ask)` | In `@mounted`: says that this component may show a failure in place of its data, so the page is not kept. [Details](/ssr/modes) |
| `requestContext()` | Per-request data — `url`, `cookies`, `headers`, `get(key)`. Read it **synchronously**: on the server the scope is cleared before the render's first `await` ([RMD053](/reference/diagnostics/rmd053)). Per-request reads throw during a static build (that guards prerendering). |
| `requestKey<T>(label)` | Declares a typed per-request slot for `requestContext().get`. |
| `seedRequest(key, value)` | Server-only: fills a slot for the render already under way. Values known beforehand go to `renderPage` as `request.values`, keyed by the key itself. [Details](/ssr/request) |
| `RequestReadDuringBuild` | Thrown when per-request data is read during a static build — the route cannot be prerendered. |

`ServerRequestInit.values` takes pairs of KEY and value — an array literal is the natural spelling,
since `new Map([…])` cannot infer a heterogeneous one. A label is never written twice.

The types beside them: `RenderPageOptions` and `ServerRequestInit` are what `renderPage` takes,
`StaticRender` is what `renderStatic` returns (`{ html }` or `{ blockedBy }`), and the per-request family
is `RequestContext` with `RequestCookies`, `RequestMode`, plus `RequestKey<T>` and `RequestKeyOptions`
for a declared slot.

### Decorators — state

| | |
|---|---|
| [`@state`](/reference/decorators/state) | Turns a field into a signal. [State](/concepts/state) |
| [`@compute`](/reference/decorators/compute) | Caches a derived value; method or getter. [Derived values](/concepts/compute) |
| [`@persist`](/reference/decorators/persist) | Marks a non-reactive field as part of the hydration payload. [env](/ssr/env) |
| [`@memoized`](/reference/decorators/memoized) | Caches a function by its arguments, per instance. |

### Decorators — lifecycle

| | |
|---|---|
| [`@created(options?)`](/reference/decorators/created) | Runs while building; no DOM yet. [Lifecycle](/concepts/lifecycle) |
| [`@mounted(options?)`](/reference/decorators/mounted) | Runs once the element is in the document. Returning a promise makes a server render wait. [Async on the server](/ssr/async) |
| [`@updated`](/reference/decorators/updated) | Runs after every commit **after** the first, with the new DOM in place. No deps, no previous values, no cleanup. [Lifecycle](/concepts/lifecycle) |
| [`@destroyed`](/reference/decorators/destroyed) | Runs on teardown, while state is still readable. |
| `createSubscriptionDecorator(name, connect)` | Your own subscription decorator: connect after the commit, and what it returns is the cleanup. [Subscriptions](/concepts/subscriptions) |

`@created`, `@mounted` and `@destroyed` take `{ env: "client" | "server" | "shared" }`, and `shared` is
the default. [Which to use](/ssr/env) — `@updated` has no `env`, because a server render commits
once and so never produces the update it reacts to.

That options bag is `LifecycleOptions`, and the side itself is `RenderEnv` — the argument a lifecycle
method receives, so a shared method can branch without a `typeof window` check, which is unreliable
anyway under a server DOM shim.

**Which decorator runs where, works on what, and may repeat:
[the decorator table](/reference/decorators).**

### Decorators — reacting

| | |
|---|---|
| [`@watchProp(selector)`](/reference/decorators/watchProp) | Runs when one prop changes, **before** the render. [Props](/concepts/props) |
| [`@deferHydration`](/reference/decorators/deferHydration) | Keeps the server's markup while a promise settles. [Async on the server](/ssr/async) |
| [`@catchError`](/reference/decorators/catchError) | Declares the method that handles an error thrown anywhere below this component. Return `false` to decline it and let the next one above take over. Components only; one per class ([RMD032](/reference/diagnostics/rmd032)). |

### Decorators — the DOM

| | |
|---|---|
| [`@onWindow(type, options?)`](/reference/decorators/onWindow) / [`@onDocument(...)`](/reference/decorators/onDocument) | Listeners on `window` / `document`. Work on a Hook too. |
| [`@interval(ms)`](/reference/decorators/interval) / [`@timeout(ms)`](/reference/decorators/timeout) | Timers cleared on unmount. Client only; work on a Hook. [Timers](/concepts/timers) |

### Building your own

| | |
|---|---|
| `createSubscriptionDecorator(name, connect, validate?)` | Turns "subscribe, and unsubscribe on unmount" into a decorator. [Your own decorators](/hooks/own-decorators) |

### Development switches

| | |
|---|---|
| `configureDev({ strictRender })` | Turns off the double render behind [RMD020](/reference/diagnostics/rmd020). A no-op in production. |
| `INSPECT` | A symbol. Define `[INSPECT]()` on a component or hook and the devtools panel shows what it returns, under **Holds**. [Devtools](/devtools#what-an-instance-holds) |

### Types

All 42, grouped by what they belong to. The server and per-request ones are explained under
[Server rendering](#server-rendering); the rest are the shape of whatever they are named for.

**Markup** — `VNode` · `RamondaNode` · `ComponentChild` · `ComponentClassKind` · `EventOn`

**Hooks and options** — `HookMeta` · `HeadOptions` · `MetaTag` · `LinkTag` · `PortalProps` · `PortalTarget` · `Each` · `ItemRender` · `ItemComponent` · `Identity` ·
`AsyncLoadProps` · `AsyncLoadFailure` · `Lazy` · `ContextOptions` · `ErrorBoundaryFallbackProps` · `SelectProps` · `TextAreaProps` ·
`ListenerProps` · `ScheduledProps` · `ActiveProps`

**Refs and subscriptions** — `RefCallback` · `RefTarget` · `SubscriptionOwner` · `Disconnect`

**Lifecycle** — `LifecycleOptions` · `RenderEnv`

**Server rendering** — `RenderedPage` · `DocumentOptions` · `RenderPageOptions` ·
`ServerRequestInit` · `StaticRender` · `RequestContext` · `RequestCookies` · `RequestKey` ·
`RequestKeyOptions` · `RequestMode`

**Development** — `DevFlags`

`HookMeta` is the third argument to `this.use()` — what a `use()` says **about** a hook rather than
what it passes into one. One field today, `label`, which devtools adds to the hook's class name:
`Form (Sign Up)`. Development-only, and the hook never sees it. See
[naming a hook](/hooks#naming-one-for-devtools-hookmeta).

---

## `@ramonda/router`

| | |
|---|---|
| `Router` | A **hook** on the app root; owns the store, adds no element. Also exposes the `Navigator` surface (minus `params()`). [Setup](/routing) |
| `RouteOutlet` | Renders the matched route. |
| `HashLevel` | `<HashLevel of="nav">`: what is written to the hash inside it belongs to `nav`, and a change to `nav` clears it. [A hash in levels](/routing/params#a-hash-in-levels) |
| `Navigator` | `pathname` · `params<T>()` · `searchParams` · `hashParams` · `push` · `replace` · `updateSearchParams` · `updateHashParams` · `back` · `forward`. [Reading the URL](/routing/params) |
| `Link` | A real `<a href>` that intercepts a plain left click. [Links](/routing/links) |
| `createRoutes(map)` | Compiles a route table once, capturing its paths in the type. Call it at module scope. |
| `interface Routes` | Where an app registers its table once, under `app` — `declare module "@ramonda/router" { interface Routes { app: typeof routes } }` — so `Link`, `Navigator` and `route` are type-checked against it. [Setup](/routing) |
| `route(pattern, params)` | Builds a `:param` href — the only way to make one; params are typed. [Links](/routing/links) |
| `routePaths(config, extra?)` | `{ paths, needsData }` for a static build. [Static builds](/ssr/static) |
| `matchCompiled` | The route a pathname is, in a table — for a server's status. |
| `sanitizeHref` | An href built from data, refused unless it is a destination. |

Types: `Routes` · `RoutePart` · `RouteConfig` · `PathOf` · `Href` · `BuiltHref` · `TypedLinkProps` · `TypedNavigator` ·
`RouteParams` · `RoutePaths` · `RouterState` · `RouterNavigator` · `NavigateOptions` ·
`PartialNavigateOptions` · `SearchParamsUpdater` · `HashParamsUpdater` · `StateUpdater` ·
`RouteOutletProps` · `HashLevelProps` · `LinkProps`

### `@ramonda/router/server`

Server-only — never imported from client code. See [rendering modes](/ssr/modes).

| | |
|---|---|
| `defineServer(routes, config, opts?)` | Per-route render modes, keyed exhaustively by path. `config` — `{ prerender?, revalidate? }` per route; `opts.defaultMode`. |
| `routePlan(server, paths?)` | Partitions the routes into `{ static, isr, server, needsData }` for the build. `static` holds paths, never patterns: a route with a `:param` marked `prerender` needs its concrete paths in `paths`, and throws without them. [Rendering modes](/ssr/modes#a-route-with-a-param-the-build-has-to-be-told-which-pages-exist) |
| `createIsrCache({ plan, store, render, maxPages?, onError?, now? })` | The ISR cache. `serve(path)` gives `{ html, mode }` — fresh, stale-while-revalidate, or a cold render — and `undefined` for a path that is not an ISR route. A route with a `:param` caches each page separately and needs `maxPages`, which drops the page nobody has asked for longest. [Where ISR pages are kept](/ssr/modes#where-isr-pages-are-kept) |
| `memoryStore()` | Keeps baked pages in this process. One instance, or development. |
| `fileStore({ dir })` | Keeps baked pages in a directory: survives a restart, shared by instances that mount it. Writes atomically. |

Types: `ServerRoute` · `ServerConfig` · `ServerOptions` · `ServerRoutes` · `RoutePlan` ·
`IsrCache` · `IsrCacheOptions` · `IsrStore` · `IsrEntry` · `FailedPage` · `IsrPage` · `IsrMode` · `FileStoreOptions`

---

## `@ramonda/query`

Cached, deduplicated, race-free async state. [Async data](/query)

| | |
|---|---|
| `QueryClientProvider` | A **hook** on the app root; owns the cache and publishes it, adds no element. Takes `{ client?, defaults? }`. [Setup](/query) |
| `Query` | Reads one query. Write `Query<TData>` to type its callbacks — see [typing](/query#typing-the-callbacks). `status` · `data` · `error` · `isPending` · `isFetching` · `isSuccess` · `isError` · `failureCount` · `updatedAt` · `isRestored` · `result` · `refetch()`. [Queries](/query/queries) |
| `InfiniteQuery` | Reads one paginated query, pages under one key. `pages` · `pageParams` · `fetchNextPage()` · `fetchPreviousPage()` · `hasNextPage` · `hasPreviousPage` · `isFetchingNextPage` · `isFetchingPreviousPage` · `maxPages`, plus everything `Query` has. [Infinite queries](/query/infinite) |
| `Mutation` | Writes. `mutate(vars)` · `mutateAsync(vars)` · `reset()` · `cancel()` · `isIdle` · `isPending` · `isSuccess` · `isError` · `data` · `error`. [Mutations](/query/mutations) |
| `QueryClientAccess` | A hook that hands you the client, for imperative work. [Reaching the cache](/query/queries) |
| `QueryClient` | The cache itself: `fetch` · `prefetch` · `setData` · `peek` · `getEntry` · `all` · `isStale` · `invalidate` · `cancel` · `remove` · `sweep` · `subscribe` · `dehydrate` · `hydrate` |
| `ServerQueryError` | What a failure from a server render arrives as. A real `Error`. [On the server](/query/server) |
| `hashKey(key)` · `keyStartsWith(key, prefix)` | Key hashing and prefix matching, for tooling. |

Types: `QueryKey` · `QueryStatus` · `FetchStatus` · `FetchContext` · `QueryFetcher` ·
`QueryProps` · `QueryResult` · `QuerySnapshot` · `QueryEntry` · `QueryBehaviour` ·
`ObserverBehaviour` · `QueryDefaults` · `RefetchOnMount` · `RetryPolicy` ·
`RetryDelayPolicy` · `QueryEvent` · `QueryObserver` · `QueryClientOptions` ·
`QueryClientProviderProps` · `MutationProps` · `MutationContext` · `MutationStatus` ·
`InfiniteQueryProps` · `InfiniteData` · `PageContext` ·
`Rollback` · `DehydratedQuery` · `DehydratedState` · `SerializedError`

---

## `@ramonda/form`

Typed field paths, Standard Schema validation, and array rows that keep their identity.
[Forms](/forms)

| | |
|---|---|
| `Form` | A **hook** — `this.use(Form<typeof schema>, () => ({ schema, defaultValues, onSubmit }))`. Adds no element; the `<form>` stays your JSX. `fields` · `values` · `formErrors` · `isValid` · `isDirty` · `isSubmitting` · `submitCount` · `submit(event?)` · `reset(values?)` · `setError(path, message)`. [Your first form](/forms) |

`defaultValues` may move after the form exists — an untouched field takes the new value, an edited one
keeps what was typed. [Editing a record you had to fetch](/forms#editing-a-record-you-had-to-fetch)

Every field is reached by property access and its API sits behind `$`:
`f.address.street.$.value`. [Fields](/forms/fields)

| | |
|---|---|
| `FieldApi` | What every field has: `value` · `error` · `errors` · `issues` · `touched` · `dirty` · `path` · `name` · `set(next)` · `reset()` · `at(key)`. |
| `FieldIssue` | One of `issues`: the `message`, and whatever else the schema put on it — bguard's `code`, which is what a translation maps. [Translating messages](/forms/validation#translating-the-messages) |
| `LeafApi` | A field holding a single value. Adds `inputValue`, `invalid`, `oninput` and `onblur`. [Writing a control](/forms/fields#writing-a-control) |
| `ArrayApi` | A field holding a list. Adds `length` · `rows` · `append(item)` · `insert(at, item)` · `remove(at)` · `move(from, to)`. [Array fields](/forms/arrays) |
| `Row` | One member of `rows`: `id` · `index` · `field`. The `id` is what keeps a row stable as it moves. |
| `Field` | A **hook**, for a component that watches ONE field — `this.use(Field<string>, () => ({ of: this.props.of }))`. Answers everything `FieldApi` and `LeafApi` do, plus the list members. **Required** for a field in its own component: without it the component renders again on every change in the form, or, for a row of a `Field`, never. [A field in its own component](/forms/fields#a-field-in-its-own-component) |
| `FormState` | A **hook**, for a component that watches the FORM rather than a field — `this.use(FormState)`, no props. `isValid` · `isDirty` · `isSubmitting` · `submitCount` · `formErrors` · `submit(event?)` · `reset()`. Wakes only when a fact it reads actually MOVED, so a save button sleeps through typing that does not change the answer. The form publishes itself on the context, so it works at any depth. [A button that watches the form](/forms/fields#a-button-that-watches-the-form) |

Types: `FieldNode` · `FieldTarget` · `LeafNode` · `ObjectNode` · `ArrayNode` · `FormProps` · `ValidateOn` ·
`InputValue` · `DateTimeValue` · `FormNumber` · `FormDay` · `FormDayTime` · `FormText` · `Collision` ·
`InferIn` · `InferOut` · `StandardSchemaV1` · `StandardResult` · `StandardIssue`

`StandardSchemaV1` is the [Standard Schema](https://standardschema.dev) interface, vendored so
the package depends on no validator. Anything implementing it works unchanged — bguard, zod,
valibot, arktype. [Validation](/forms/validation)

`FormNumber`, `FormDay` and `FormText` are what `inputValue` shows for a number, a date and text, and
`FormDayTime` what `dateTimeValue` shows for a date with its time — a `number` and three `string`s to
TypeScript, marked, so `ramonda-check` tells them from any other and reports one in a control that
hands back another kind. [Writing a control](/forms/fields#writing-a-control)

---

## `@ramonda/form/bguard`

What Standard Schema cannot express. bguard is an optional peer dependency, and the main entry never
reaches this module. [The bguard submodule](/forms/bguard)

| | |
|---|---|
| `htmlConstraints(schema)` | Returns a lookup by field path giving `required` · `minlength` · `maxlength` · `pattern` · `min` · `max` · `type`, derived from the schema. Answers are cached, so the same path is the same object every render. [HTML attributes](/forms/bguard#html-attributes-from-the-schema-htmlconstraints) |
| `unknownRefPaths(schema, values)` | Every `ctx.ref` path that names no field — the typo that otherwise passes silently for ever. Belongs in a test. [Cross-field rules](/forms/bguard#cross-field-rules-that-point-at-nothing-unknownrefpaths) |

Types: `HtmlConstraints` · `UnknownRef`

---

## `@ramonda/lens`

Immutable updates by path. Zero dependencies, usable on its own. [Immutable updates](/lens)

| | |
|---|---|
| `focusOn(root)` | Starts a path into `root`. Nothing runs until a terminal operation does. |

**Walking** — [details](/lens/paths)

| | |
|---|---|
| `.get(key)` | Descends into a property. `__proto__`, `constructor` and `prototype` are refused. |
| `.at(index)` | Descends into one element. Negative counts from the end. |
| `.where(pred)` | Descends into **every** element the predicate accepts. Narrow explicitly: `where<T>(…)`. |

**Writing** — each returns the new root. [Details](/lens/updating)

| | |
|---|---|
| `.set(value, opts?)` | Replaces the focused value. An equal value copies nothing. Creates an absent key. `opts.keepSymbols` carries hidden symbols off the old value — `true`, or exactly the ones listed. |
| `.update(fn)` | Replaces it with `fn(current)`. |
| `.merge(partial)` | Copies the focused object and assigns over it. Does not create a missing object. |
| `.remove()` | Drops the property or element from its container. |
| `.push(...items)` | Appends to the focused array. A missing or `null` array counts as an empty one. |
| `.insert(i, ...items)` | Inserts at a position. `i === length` appends; negative counts from the end. |
| `.and(...branches)` | Forks the path: several edits, one walk of the shared prefix. |

**Reading**

| | |
|---|---|
| `.value()` | The first focused value, or `undefined`. |
| `.values()` | Every focused value. |

Types: `Focus` · `FocusCommon` · `FocusArray` · `ElementOf` · `KeepSymbols`

---

## `@ramonda/css`

Style blocks: `@@( … )` in a `className`, compiled to classes before the build. The page loads
only the compiled values; the compiler, the config and the tools are separate entry points.
[Style blocks](/style-blocks)

**In your code**

| | |
|---|---|
| `mergeClassNames(...names)` | Joins a block with a class of your own, or with another block. [Writing](/style-blocks/writing) |
| `toStyle(settings)` | Builds a `style` object that sets registered properties and tokens from code, checking each value against its declared kind. [Dynamic values](/style-blocks/dynamic) |
| `read(token, element)` | The value a token has on an element right now. [Tokens](/style-blocks/tokens) |

**Types**, for code that makes or passes a value outside a block

| | |
|---|---|
| `Token` | A declared token — `$color.primary.main` outside a block. A plain string is not one. [Tokens](/style-blocks/tokens) |
| `CssVar` | What `@@property( … )` binds, carrying the kind its `syntax` declared. [Dynamic values](/style-blocks/dynamic) |
| `Kind` | The kinds a variable may be declared as — `color`, `length`, `angle`, and the rest. |
| `ValueByKind` | The TypeScript type each `Kind` takes, which is how `toStyle` refuses a length for a colour. |
| `Fixed` | A token declared without a `range`: it never changes, and `toStyle` refuses to set it. |
| `SetByTheApp` | A token a package lists in `needs`: the app that uses the package sets it, so the package reads it and `toStyle` refuses to set it. |
| `Setting` | One `[token, value]` pair `toStyle` takes. |
| `StyleValue` | What a block compiles to, and what `className` accepts. Never written by hand. |
| `CssDimension` | A number with a unit, such as `CssDimension<"px">`. |
| `CssUnit` | Every unit CSS has. `CssLengthUnit`, `CssAngleUnit`, `CssTimeUnit`, `CssFrequencyUnit` and `CssResolutionUnit` are one family each. |
| `CssColor` | A colour value. `CssColorKeyword` is its named colours. |

**Called by compiled code** — from `@ramonda/css/compiled`. The build writes these calls, and nothing else needs them

| | |
|---|---|
| `shorthands` | Registers what a shorthand in a block clears when blocks are merged. |
| `pick` | Chooses a `match` arm at run time. |
| `conditionsOf` | Reads the conditions a class stands for, for a development warning. |
| `namesOf` | Reads the names a class stands for, for a development warning. |
| `withoutSourceMarks` | Strips development source marks from a spread. |

**Entry points**

| | |
|---|---|
| `@ramonda/css/config` | `defineConfig` and `kind`, for `ramonda.css.ts`. [Config](/style-blocks/config) |
| `@ramonda/css/vite` | `ramondaCss()`, the Vite plugin. [Setup](/style-blocks/setup) |
| `@ramonda/css/esbuild` | `ramondaCss()`, the esbuild plugin. [Setup](/style-blocks/setup) |
| `@ramonda/css/plugin` | The TypeScript plugin that gives an editor completions and errors inside a block. [Setup](/style-blocks/setup) |
| `@ramonda/css/prettier` | The Prettier plugin that formats a file with blocks. [Tooling](/style-blocks/tooling) |
| `@ramonda/css/compiler` | The compiler the plugins run — for a build tool of your own. |
| `@ramonda/css/check` | `cssReport(tsconfig, options?)`: the check `ramonda-css` runs, as the object `--json` prints — `files` checks code not saved yet, and `only` type-checks just the files it names. `CheckOptions`, `CssJsonReport` and `JsonFinding` are its shapes. The [MCP server](/reference/mcp) calls it. |
| `@ramonda/css/properties` | `CssBlock` and the property types, for a prop that takes a block. [A block as a prop](/style-blocks/prop) |

**The command, `ramonda-css`** — [Tooling](/style-blocks/tooling)

| | |
|---|---|
| `ramonda-css [tsconfig.json]` | Type-checks the project the way `tsc --noEmit` does, reading style blocks too. A generated project's `typecheck` script. |
| `ramonda-css lint <paths…>` | Lints through the project's own oxlint or biome, with blocks read. |
| `ramonda-css format <paths…>` | Formats through the project's own biome. `--check` reports instead of writing. |
| `ramonda-css codegen` | Writes the tokens `ramonda.css.ts` declares, and their types, into `css-system`. |
| `ramonda-css explain <property>` | What the config does to one property, and which line decided it. |

## `@ramonda/server`

The plumbing a server render needs, so an app does not write its own. Knows nothing about routes —
those are `@ramonda/router/server`. [Server rendering](/ssr/server)

| | |
|---|---|
| `installDom(url)` | Installs a DOM and the globals a render reads, and hands back a `DomHandle`. [The whole loop](/ssr/server#installdom-url-and-the-domhandle-it-returns) |
| `installWindow(dom, options?)` | The globals only, for a DOM you brought yourself — a jsdom, or one document reused across a prerender. `navigation: "dom"` takes that DOM's own `location` and `history` instead of building them from `url`. |
| `DomHandle` | What `installDom` hands back: a `close()` that shuts the render down without the caller knowing what built it. |
| `fillDocument(document)` | Puts the rendered html, title, head, `lang`/`dir`/`data` and portal targets into the shell. [Filling the shell](/ssr/server#filldocument-document-the-document-it-takes) |
| `Document` | The shape `fillDocument` takes — the shell with `<!--ssr-->` where the app goes, and optionally `<!--head-->` and `<!--portals-->`. |
| `escapeHtml(value)` | Escapes a value for markup. What keeps an app's own title out of the parser. |
| `PORTAL_TARGET_ATTR` | The attribute a shell puts on a portal container, so a target exists on the server too. [Portal](/composition/portal) |
| `parseCookies(header)` | A `Cookie` header as a `Map`. [Requests](/ssr/server#parsecookies-header-and-mimefor-path) |
| `mimeFor(path)` | The content type for a static file's path. |

---

## `@ramonda/build`

The three bundler settings an app needs, so the app names none of them. [Configuring your
build](/reference/build)

| | |
|---|---|
| `RAMONDA_TRANSFORM` | The three settings themselves — `jsx`, `jsxImportSource`, `target` — for a bundler with no adapter here. |
| `lowersDecorators(target)` | Whether a target compiles the decorators away. A list lowers if even one entry is something other than `esnext`. |
| `PUBLIC_ENV_PREFIX` | `"RAMONDA_PUBLIC_"` — the prefix that marks an environment variable safe to ship to the browser. |
| `publicEnv(env)` | The variables in `env` that may travel, and nothing else. |

### `@ramonda/build/vite`

| | |
|---|---|
| `ramonda()` | The Vite plugin. Fills in what the config left unsaid, and refuses what disagrees. |

### `@ramonda/build/esbuild`

| | |
|---|---|
| `ramondaOptions` | The settings, ready to spread into a build you call yourself. |
| `ramondaDefine(own?)` | The `define` entries that make `import.meta.env.RAMONDA_PUBLIC_*` work, merged with your own. Call it — a plain `define` after the spread would drop them. |
| `ramonda()` | The same settings as a plugin, for a build assembled somewhere you cannot reach. |

---

## `@ramonda/check`

The analyzer behind `ramonda-check`, as an import. [Checking your app](/reference/check)

| | |
|---|---|
| `analyzeProject(tsconfig, options?)` | Reads a project and answers with everything below — the context issues, every rule's findings, and the graph they are computed from. `files` checks code that is not saved yet. |
| `analyzeProgram(program, notes?)` | The same analysis over a `ts.Program` you already have. The program is the cost of a run — the rules themselves are close to free — so a tool holding its own programs pays once rather than twice. |
| `reportOf(result)` | A run as the object `ramonda-check --json` prints. |
| `docsPage(page?)` | A page of the docs this version was released with, or the index — what `ramonda-check docs` prints. |
| `explainPage(code)` | A diagnostic code's or a rule's page — what `ramonda-check explain` prints. |
| `ruleCatalogue()` | Every rule as four strings: its `id`, its severity, when it reports, and the runtime diagnostic that reports the same fault. The rule tables on the check page are built from this. |
| `splitOf(graph)` | What loads before anything, what each split point brings, and what they share. |
| `diffGraphs(before, after)` | What moved between two graphs — nodes, edges, and the size of the first payload. |
| `refuseToDiff(before, after)` | Why two graphs cannot be compared, or `undefined` when they can. |

`typescript` is a peer dependency: the analyzer uses **your** compiler, so it reads your syntax and
your config rather than guessing at them.

### The types

| | |
|---|---|
| `AnalyzeResult` | Everything one run found. |
| `AnalyzeOptions` | What `analyzeProject` takes besides the tsconfig. |
| `JsonReport`, `JsonFinding` | What `reportOf` answers. |
| `DocsAnswer` | What `docsPage` and `explainPage` answer: the page, or why there is none. |
| `Findings` | What each rule found, keyed by the rule's id and typed as that rule's own issue. |
| `RuleSummary` | One rule as `ruleCatalogue()` describes it. |
| `ContextIssue` | A consumer with no provider above it — the check this package was written for. |
| `ComponentGraph`, `GraphNode`, `GraphEdge`, `Where` | What can mount what, and where each fact was written. |
| `Split`, `SplitPoint` | What `splitOf` answers. |
| `GraphDiff` | What `diffGraphs` answers. |

[issues:start]: # "generated by scripts/build-rule-tables.mjs — edit the rule, not this"

Every rule publishes its own issue shape, named for the rule: `AccessKeyIssue`,
`AriaHiddenAroundSomethingFocusableIssue`, `AriaHiddenOnFocusableIssue`,
`AriaStateTheRoleDoesNotHaveIssue`, `AriaStateWithNoRoleIssue`, `AriaThatContradictsTheTagIssue`,
`AriaValueIssue`, `AriaWithNoSubjectIssue`, `ArrowFieldIssue`, `AsyncRenderIssue`,
`AttributeThatDoesNothingIssue`, `AutocompleteThatFillsNothingIssue`,
`BrowserReadInTheFirstRenderIssue`, `BrowserUrlIssue`, `CachedReadOfAPlainFieldIssue`,
`ClassInsteadOfClassNameIssue`, `ClickWithNoKeyboardPathIssue`, `ClientOnlyRequestReadIssue`,
`ClockReadWhileRenderingIssue`, `ComponentWithoutANameIssue`, `ComputeTakesNoArgumentsIssue`,
`ContextConsumedAboveItsProviderIssue`, `ControlWithNoLabelIssue`, `DecoratorThatAddsNothingIssue`,
`DevGuardAsAnExpressionIssue`, `DomWriteIssue`, `DuplicateDecoratorIssue`, `DuplicateIdIssue`,
`DuplicateKeyAmongSiblingsIssue`, `DynamicShapeInHookPropsIssue`, `ElementHtmlRemovedIssue`,
`EmptyHeadingOrLinkIssue`, `FalseOnABooleanAttributeIssue`, `FieldReadBeforeItIsDeclaredIssue`,
`FieldSetByAnEventIssue`, `FieldTheUserCannotChangeIssue`, `FormFieldWithoutWhatTheFormNeedsIssue`,
`FormValueInTheWrongControlIssue`, `FragmentLinkToNowhereIssue`, `FreshArrayToListIssue`,
`FreshObjectInHookPropsIssue`, `FreshObjectInPropsIssue`, `FreshValueFromAWatchSelectorIssue`,
`FunctionBuiltInHookPropsIssue`, `FunctionBuiltInTheMarkupIssue`, `FunctionUsedAsATagIssue`,
`HalfBuiltKeyboardPathIssue`, `HeadTagsCollideIssue`, `HeadingSkipsALevelIssue`,
`HookUsedOutsideAFieldIssue`, `IndexAsKeyIssue`, `InstalledComponentReadsTheBrowserIssue`,
`InstanceCopiedIssue`, `InteractiveInsideInteractiveIssue`, `IntervalWithNoCleanupIssue`,
`LabelThatNamesNothingIssue`, `LandmarksThatCannotBeToldApartIssue`, `LateRequestReadIssue`,
`LazyImportsThatCollideIssue`, `LensPathThroughAGapIssue`, `LinkWithoutADestinationIssue`,
`ListenerAddedByHandIssue`, `LiveRegionThatContradictsItsRoleIssue`, `MarkupHelperInRenderIssue`,
`MediaWithNoCaptionsIssue`, `MethodWrittenOverIssue`, `MisspelledElementPropertyIssue`,
`MoreThanOneMainIssue`, `NamedOnlyByAPlaceholderIssue`, `ObjectAmongTheChildrenIssue`,
`OneProviderPerComponentIssue`, `OptionThatCannotChooseIssue`, `ParentWithAForeignChildIssue`,
`PersistOfALossyValueIssue`, `PositiveTabIndexIssue`, `PresentationRoleOnFocusableIssue`,
`PropsReadAsAWholeIssue`, `PropsWrittenByTheReceiverIssue`, `RefBuiltWhereItCannotBeKeptIssue`,
`ReferenceToAnIdThatIsNotThereIssue`, `RegionWithNoNameIssue`, `ResetTheModelDoesNotHearIssue`,
`RoleMissingRequiredAriaIssue`, `RoleTakesNoNameIssue`, `RoleThatFightsTheTagIssue`,
`RowComparesASharedValueIssue`, `RowReadsAPlainFieldIssue`, `RowWithoutAKeyIssue`,
`ServerEnvInSharedCodeIssue`, `StateFieldTheBuildCannotWriteIssue`, `StateHiddenByASubclassIssue`,
`StateMutatedInPlaceIssue`, `StateWrittenWhileRenderingIssue`, `TableWithNoHeadersIssue`,
`TagNeedsItsParentIssue`, `UnexposedEnvReadIssue`, `UnguardedAsyncLifecycleIssue`,
`UnkeyableMemoizedArgumentIssue`, `UnknownAriaAttributeIssue`, `UnknownHookOptionIssue`,
`UnknownRoleIssue`, `UnnamedFrameIssue`, `UnnamedImageIssue`, `UnserializableStateIssue`,
`UnsplittableImportIssue`, `UnwatchedFieldIssue`, `WatchOfAPropThatIsNotThereIssue`.

[issues:end]: #

The rules themselves are **not** exported, and that is a decision. A rule carries functions over its
own issue type and a `read` that takes a compiler node, so publishing one would make this package's
internals somebody's dependency and every change to a rule's shape a breaking change.
`ruleCatalogue()` is what a caller actually wants from them.


---

## `@ramonda/mcp`

The server behind `ramonda-mcp`, as an import. [The MCP server](/reference/mcp)

| | |
|---|---|
| `createServer(options?)` | The server with its four tools, not yet connected — for a host that serves it some other way than stdio. `ramonda-mcp` serves it over stdio. |

| | |
|---|---|
| `ServerOptions` | `cwd`, the app's folder (default: where it was started), and `version`, what the client is told. |

---

## `@ramonda/devtools`

The development panel, and the surface a package uses to add a tab to it. Importing this package
registers `<ramonda-devtools>` — it has that effect on purpose, so a build that includes it has the
panel. [Devtools](/devtools)

| | |
|---|---|
| `panelRegistry()` | Where live panels are found. `register(plugin)` adds one and returns the function that removes it; registered from an instance's lifecycle, so the list is exactly the live sources. [Writing a panel](/devtools/panels) |
| `installDiagnostics(collector)` | Sends every diagnostic record to a collector of your own, and returns the function that stops it. [Capturing diagnostics](/devtools#collecting-them-yourself) |

**Writing a panel** — the shapes a plugin is made of. [Panels](/devtools/panels)

| | |
|---|---|
| `PanelPlugin` | One tab: a `version`, an `id`, a `label`, a `snapshot()` read only while the tab is open, and an optional `run(rowId, actionId)`. |
| `PanelRegistry` | What `panelRegistry()` returns — `register`, `list` and `subscribe`. |
| `PanelSnapshot` | What one poll produces: `groups`, and an `empty` sentence for when there are none. |
| `RowGroup` | An optional heading above a run of rows. |
| `PanelRow` | One row — `id`, `title`, and optionally a `status`, `fields`, an `error`, a `value` and `actions`. |
| `RowStatus` | What a row's dot means: `"ok"`, `"busy"`, `"error"` or `"idle"`. The panel owns the colours. |
| `RowField` | One line of a row's metadata — `text`, `badge`, or `live`, whose text the panel rewrites in place so a clock does not destroy hover and selection. |
| `RowValue` | A value the panel renders with its own tree and edits with its own editor, plus a `preview` for when the value was too large to copy. |
| `RowAction` | A button on a row — `id`, `label`, and a `title` shown on hover. |

---

## `@ramonda/testing-library`

| | |
|---|---|
| `render(ui, options?)` | Mounts and returns the DOM plus bound queries. [Rendering](/testing/rendering) |
| `renderHook(hook, options?)` | Mounts a hook on a throwaway host. [Testing hooks](/testing/hooks) |
| `act(callback?)` | Commits everything the callback caused. [act](/testing/act) |
| `fireEvent` | The DOM library's, wrapped so the render is committed. |
| `cleanup()` | Unmounts everything. Registered automatically. |
| `allowDiagnostics(...codes)` | Lets this test cause these development diagnostics; any other one still fails it. [A diagnostic fails the test](/testing#a-diagnostic-fails-the-test) |
| `RenderResult` | What `render` hands back: the container, the bound queries, and `unmount`. |
| `RenderOptions` | `render`'s second argument — where to mount, and a `wrapper` to put around the tree. |
| `WrapperComponent` | The shape of that wrapper: a component taking `children`, for a provider a test needs above the subject. |
| `RenderHookResult` | What `renderHook` hands back: the hook's `result`, and `unmount`. |
| `RenderHookProps` | `renderHook`'s options — the same `wrapper`, and the props the hook is mounted with. |

Everything from `@testing-library/dom` is re-exported — `screen`, `waitFor`, `within`,
`prettyDOM`, every query.

Two entries are imported for what they do, and export nothing: `/dont-cleanup-after-each` and
`/dont-fail-on-diagnostics`.

---

## `@ramonda/core/testing`

A separate entry point, for building a test harness rather than for apps.

| | |
|---|---|
| `flushSync()` | Runs every pending update and mount now. |
| `rerenderRoot(vnode, container)` | Diffs new JSX into an already-rendered container. |
| `getComponentInstance(node)` | The component a DOM node belongs to. |

It exists so the main entry does not have to be widened for a test utility: a separate,
narrow door that a harness reaches for and an app never sees.

## Next

- [Every decorator, at a glance](/reference/decorators) — the table for the half of this page that
  is decorators.
- [Core concepts](/concepts) — if what you actually wanted was the idea behind the name.
- [Reference](/reference) — everything else you come back to rather than read once.
