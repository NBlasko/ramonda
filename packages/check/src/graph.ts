/**
 * The composition graph: which components exist, and which one can mount which.
 *
 * **Facts, not conclusions.** Nodes and edges, including the edges that could NOT be resolved, each
 * with the reason and the place. No issues and no paths — the graph is small, the set of paths
 * through it is not, and a rule that computes paths needs no change to this format when the next
 * rule arrives.
 *
 * A format rather than an API, so it is versioned and not documented for anyone else to write
 * against yet. `analyzeProject` returns it and `ramonda-check --graph <file>` writes it; nothing
 * else reads it.
 */

/** A place, relative to the directory holding the tsconfig — `src/App.tsx:12:3`. */
export type Where = string;

export interface GraphNode {
  /**
   * `<file>#<Name>`, the file relative to the project root — `src/pages/settings.tsx#Page`.
   *
   * The file and not the name alone: this repository's documentation app declares `class Page`
   * seventy-five times. The line is deliberately NOT part of it, so moving a class down a file
   * leaves the graph's identities alone and a diff between two commits says what actually moved.
   * A name declared twice in one file takes a `$2` suffix.
   */
  id: string;
  /**
   * `helper` is a function that returns JSX, written outside any component class.
   *
   * Not a component — nothing mounts it and it has no context of its own — but the tags in its
   * body are edges and they belong somewhere. Whoever CALLS it reaches them.
   */
  kind: "component" | "hook" | "context" | "root" | "helper";
  /** The class or binding name. A root has none — it is a call, not a declaration. */
  name?: string;
  at: Where;
  /** A context's label, which is what a message calls it. */
  label?: string;
  /** The binding names of the pair, so a message can say which one to mount. */
  provider?: string;
  consumer?: string;
  /** `createContext(…, { optional: true })` — no provider above it is a legitimate arrangement. */
  optional?: boolean;
  /**
   * `createContext(…, { single: true })` — two of these on one path is a fault, not an override.
   *
   * Carried in a fragment: a package that declares its context single must stay single in every app
   * that mounts it, and the app cannot see the declaration any other way.
   */
  single?: boolean;
  /**
   * Whether an app can name this — only an exported class can be mounted from outside.
   *
   * Carried in a library's fragment, where it is the difference between the surface and the
   * internals. The internals are in the fragment too, and deliberately: a report that names the
   * real path THROUGH a package — `App > DataGrid > PagedBody` — is worth more than one that says
   * `DataGrid requires Query`.
   */
  exported?: boolean;
  /**
   * The package refused to judge below this one — it does something its own run could not follow.
   *
   * Carried so an app splicing the fragment stops where the package stopped. Without it every
   * spliced node read as transparent, and the app reported consumers under a component whose hook
   * may well have been providing for them.
   */
  opaque?: boolean;
  /**
   * The edges here are every context it publishes. Absent from a node that may publish more, and from a graph an
   * older version wrote: then what is read through a hook below it is not judged.
   */
  whole?: boolean;
  /**
   * Prop paths this component's type declares as taking a component — `view`,
   * `spec.columns[].cell`.
   *
   * A path and not a name, because a slot can sit at any depth in a prop, and depth 1 and depth 5
   * are then the same mechanism with a longer string. Read from the type as SYNTAX: a mapped type
   * and a function returning a component are the two shapes this cannot answer, and both are out
   * of scope rather than approximated.
   */
  slots?: string[];
  /**
   * Props the class declares a value with `@StableProps`. Carried in a library's fragment: a `.d.ts`
   * has no decorators, so an app reading a package's hook or component cannot see the declaration —
   * and two rules either stayed silent on it or reported the very prop it declared.
   */
  stableProps?: string[];
  /**
   * What this component's first render surely does, for an app that renders on a server.
   *
   * In a library's fragment only, and on every component and hook in it, `{}` where there is nothing to
   * say: a node without it is of a graph written before this was here, and an app is told so rather than
   * told the component is safe.
   */
  firstRender?: NodeFirstRender;
  /**
   * The props it calls while it renders, on any branch: `row` for `{this.props.row(id)}`. What an app hands it there
   * runs in a render. In a library's fragment only, and absent where there is none, or in a graph written before this
   * was here: then nothing is said.
   */
  calls?: string[];
  /**
   * What its markup is to the markup around it, for the rules on what may stand in what. In a library's fragment
   * only, and absent where nothing is known.
   */
  markup?: NodeMarkup;
  /** The constants of its package that are this class under another type: `const Link = LinkImpl as …`. */
  givenAs?: string[];
}

/** See `rules/markup.ts`, which reads it from source. */
export interface NodeMarkup {
  /** The outermost tags it surely gives. */
  outermost?: string[];
  /** It gives those or nothing at all. */
  mayBeNothing?: boolean;
  /** The tags anywhere in it that may not stand in one of their own kind: a link, a button, a form, a label. */
  inside?: string[];
  /** The tags its children stand in, outermost first, and `[]` where it puts nothing around them. */
  around?: string[];
  /** What it gives in some of its uses only, each with what has to hold of its props. */
  sometimes?: SometimesGiven[];
  /**
   * The places its children may stand in, where there is more than one or it does not always show them. An empty list
   * beside `around`: they stand there, and on what it rests that they show was not read.
   */
  shows?: SometimesShown[];
}

/** One test of a component's props. A tag settles it by what it writes: `<Action href="/x" />`. */
export interface PropTest {
  prop: string;
  /** Whether it is truthy. */
  set?: boolean;
  /** It is a list the rows come from. One whose length is not known is taken to have some. */
  rows?: boolean;
  /** What it is equal to, `null` for a prop that is not given. */
  is?: string | number | boolean | null;
  /** Everything but that. */
  not?: boolean;
}

/** Without `when`, it may show whatever the app writes: it waits for data of the component's own. */
export interface SometimesGiven {
  tag: string;
  /** Deeper in the markup, and not outermost. Said only of a link, a button, a form and a label. */
  inside?: boolean;
  when?: PropTest[];
}

export interface SometimesShown {
  tags: string[];
  when?: PropTest[];
}

/**
 * A component that reads the browser is no fault in a package: a chart may be made for the browser alone.
 * Whether it is one is the app's to say, which knows where it stands and whether a server renders it.
 */
export interface NodeFirstRender {
  /** What it reads that only a browser knows: thrown at there, or shown differently by the two sides. */
  reads?: SureRead[];
  /** The ids of the components and hooks it builds on no branch, in this package or another. */
  builds?: string[];
  /** Whether it puts its children on the page, on no branch. */
  showsChildren?: true;
  /**
   * The props it calls, on no branch and in no `try`: what is handed there runs on the server too. What becomes of a
   * promise one answers is not said.
   */
  calls?: string[];
  /** The props it calls whose answer it puts on the page. */
  showsAnswerOf?: string[];
  /** The ones it puts on the page as they are answered, so markup in them is built: not where it only asks of them. */
  placesAnswerOf?: string[];
  /** The packages it has bundled in something of that says nothing of its own first render. */
  unjudged?: string[];
}

export interface SureRead {
  /** What was read, as written: `window.innerWidth`, `localStorage`. */
  read: string;
  /** Whether a server has no such thing, rather than an answer of its own. */
  absent: boolean;
  at: Where;
}

/**
 * Whether a node was declared in ANOTHER package than the one the graph is of.
 *
 * Every id starts with the package it is in — `turniri/src/App.tsx#App`, `@ramonda/core/src/base/
 * Portal.ts#Portal`. A package's fragment brings ALL its declarations into an app's graph, used or
 * not, so the second trial's `--graph-html` showed 13 "that nothing points at" and every one of them
 * was the framework's: `Portal`, `TextArea`, `Interval`. That reads exactly like dead code in the app.
 *
 * A graph whose ids carry no package at all — one built by hand — has nothing foreign in it.
 */
export function fromAnotherPackage(graph: ComponentGraph, id: string): boolean {
  const own = `${graph.package.name}/`;
  if (id.startsWith(own)) return false;
  return graph.nodes.some((node) => node.id.startsWith(own));
}

/**
 * `kind` is what a walk reads; `via` is how it was written, which only a message needs.
 *
 * Splitting them is what keeps the format still when a new way of naming a component arrives: it
 * adds a `via` value, and every reader that switches on `kind` is unaffected.
 */
export interface GraphEdge {
  from: string;
  /** Absent on an `unresolved` edge, which is the whole point of that kind. */
  to?: string;
  kind: "renders" | "provides" | "consumes" | "uses" | "calls" | "unresolved";
  via: "tag" | "children" | "route" | "lazy" | "slot" | "parameter" | "factory" | "bootstrap" | "use" | "call";
  at: Where;
  /** Why nothing could be named, on an `unresolved` edge. */
  why?: string;
  /**
   * This site runs on EVERY render of the component that writes it — no branch, no callback, no
   * loop between the class body and the tag.
   *
   * The difference between `may reach` and `will reach`, which the walk does not need and one rule
   * does: a ring of these cannot stop, so the first render recurses until the stack gives out. The
   * flag is absent when nothing proved it, so a missing one can never invent a fault.
   */
  always?: boolean;
  /**
   * What THIS site hands to the mounted component's slots.
   *
   * On the edge and not on the node, because a binding belongs to a call: `<Slot view={Reader} />`
   * in one place and `<Slot view={Writer} />` in another are two arrangements, and a walk that
   * merged them would make each reachable from the other.
   */
  binds?: { slot: string; to: string }[];
  /**
   * What the edge is waiting on, and **which `via` it carries decides what may fill it.**
   *
   * `via: "slot"` is a PROP — `<this.props.view />` — and a walk arriving with a binding for that
   * path fills it, because a prop is what a JSX call site hands over.
   *
   * `via: "parameter"` is a parameter — `__h(type, …)`, `options.wrapper`, `this.use(hook)`. It
   * reads the same and must never be filled from a binding: the two live in different namespaces,
   * and a prop that happens to share a parameter's name would otherwise invent a mount nobody
   * wrote. It is also why this is a second `via` rather than a flag — a reader that switches on
   * `kind` is unaffected, which is what the split between `kind` and `via` is for.
   *
   * Neither belongs in a node's `slots`: those are the prop paths a component's own type declares,
   * and the `from` of a parameter edge can be a ROOT (`renderPage(vnode)`) or a free function,
   * which have no props at all.
   */
  slot?: string;
}

export interface ComponentGraph {
  schema: 1;
  /**
   * An app has roots and can be judged whole. A library has none — "unreachable" and "no provider
   * above" cannot be decided without knowing what mounts it — so its graph is a fragment.
   */
  scope: "app" | "library";
  package: { name: string; version: string };
  /**
   * Over the sources this graph was read from, so a graph older than the code it describes can be
   * refused rather than trusted. A map with unmarked blanks is worse than no map.
   */
  hash: string;
  /**
   * The declaration file an app actually imports, and its hash — a library's fragment only.
   *
   * The source hash above cannot be checked by a consumer, which has `dist` and nothing else. So
   * the fragment also fingerprints what the consumer CAN see: rebuild the package without
   * regenerating its graph and the app refuses the fragment instead of trusting a map of code that
   * is gone.
   */
  describes?: { file: string; hash: string };
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/**
 * How an app finds a package's fragment: the `ramonda.graph` field of its `package.json`.
 *
 * A field rather than a fixed path in `dist`, because an `exports` map already differs from
 * package to package — one place both a tool and a person read. Nothing here is a convention a
 * reader has to know: a package built to any other path keeps working, because the path is
 * declared rather than guessed.
 *
 * ```json
 * { "name": "@acme/ui", "ramonda": { "graph": "./dist/ramonda-graph.json" } }
 * ```
 *
 * **The name carries the framework's, and the reason is where the file ends up.** `dist` belongs to
 * whatever tool wrote it last, and this one is PUBLISHED — it sits in a stranger's `node_modules`,
 * where `graph.json` says neither whose it is nor what it is for. Same argument as the two
 * binaries being `ramonda-check` and `ramonda-check-bundle` rather than `check` and `check-bundle`.
 * An app writing its own graph has no such problem and needs no prefix: it chooses the path, the
 * file goes nowhere, and nobody else reads it.
 */
export interface PackageGraphField {
  ramonda?: { graph?: string };
}
