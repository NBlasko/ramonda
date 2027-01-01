import type { Findings } from "../rules";
import type { ModuleBoundaries } from "../modules";
import type { ModuleWeight } from "../moduleWeight";
import type { ComponentGraph, Where } from "../graph";
import ts from "typescript";

/**
 * What a run answers, and the shapes its passes share.
 */

export interface ContextIssue {
  /** The context's label, or the consumer binding's name when it has none. */
  context: string;
  /** The component doing the consuming. */
  consumer: string;
  file: string;
  line: number;
  column: number;
  /** Root → … → consumer: the path that has no provider on it. */
  path: string[];
}

/**
 * A place where the source names a component this cannot follow.
 *
 * An ERROR, not a note. The whole value of this tool is that a report is a real broken path rather
 * than a maybe, and that only holds while the map has no unmarked blanks: a walk that goes quiet at
 * a component it could not resolve reports nothing about anything below it, and a build passes over
 * a page that is broken.
 *
 * **The constraint is not this tool's to impose.** A bundler can only split what it can see
 * statically; whatever this cannot resolve, a bundler could not have split either, so the shape was
 * already trouble for another reason.
 */
export interface UnresolvedIssue {
  /** How the component was named — a tag, a route, a loader, `this.use`, a root. */
  what: string;
  /** What could not be followed, said in terms of the source. */
  why: string;
  /** What to write instead: code, not advice. */
  fix: string;
  file: string;
  line: number;
  column: number;
}

/**
 * A `ramonda-check-ignore` on a line where nothing is reported, so it silences nothing.
 *
 * An ignore is for a fault being fixed, and it has to go when the fault does: left behind, it silences
 * whatever is written on that line next, and the run never listed it — `annotated` holds only the
 * ignores that matched a report.
 */
export interface StaleIgnore {
  /** The words written after it. */
  reason: string;
  file: string;
  line: number;
  column: number;
}

/**
 * A site whose author has recorded, in the source, why it cannot be resolved.
 *
 * LINE-SCOPED, never file-scoped, and the reason is mandatory. A file-scoped suppression blinds a
 * whole file with one line, which is exactly what somebody in a hurry reaches for. Every annotated
 * site is listed on every run, so the count cannot grow unnoticed — the escape hatch is a record,
 * not a silence.
 */
export interface AnnotatedSite {
  what: string;
  /** The author's own words. A directive without them is refused. */
  reason: string;
  file: string;
  line: number;
  column: number;
}

/**
 * A component, hook or helper no root can reach.
 *
 * The first rule computed from the graph rather than from the source, and it needs nothing new: the
 * walk already visits everything a root mounts, so what it never arrived at is what nothing mounts.
 *
 * **Only what it can prove.** An EXPORTED one is left alone — an app is entered through what it
 * publishes, and an SSR entry is called by the server rather than by this program, so `renderOne`
 * and `prerender` would be false positives. A class nothing outside its file can even name, that no
 * root reaches, is dead with no room for argument.
 *
 * A library is not judged at all: with no root, nothing in it is reachable by definition.
 */
export interface UnreachableIssue {
  /** The class or function name. */
  name: string;
  kind: "component" | "hook" | "helper";
  file: string;
  line: number;
  column: number;
}

/**
 * A route table whose views can never appear.
 *
 * Two ways to get there, and they read differently to whoever has to fix it: nothing in this run
 * hands the table to a `<RouteOutlet>` at all, or an outlet does but no root reaches that outlet.
 * Either way every page in the table is unreachable — a whole section of a site that renders
 * nothing, which nothing else reports because each page on its own looks perfectly well formed.
 *
 * Read from the graph, like the unreachable declarations: the walk already knows which outlets it
 * arrived at.
 */
export interface UnreachableRouteIssue {
  /** How many views the table declares, which is the size of what cannot appear. */
  views: number;
  /** `unmounted` — no outlet names it; `stranded` — an outlet does, and nothing reaches the outlet. */
  why: "unmounted" | "stranded";
  file: string;
  line: number;
  column: number;
}

/**
 * A link to a route that exists only under a condition, from code that is not under it — see the
 * router's `DESIGN-module-routes.md`, section 3.
 *
 * `createRoutes(cond ? debugRoutes : undefined, …)` keeps the part's routes only where `cond` holds.
 * The compiler reads one program, where `cond` is a `boolean`, so the route is in the type in every
 * build, and a link to it type-checks where it lands on the catch-all.
 */
export interface LinkToConditionalRouteIssue {
  /** The component or hook the link is written in. */
  component: string;
  /** The link as written: a path, a filled pattern (`/admin/${…}`), or the pattern `route()` was given. */
  href: string;
  /** The route it reaches. */
  route: string;
  /**
   * Every condition the route needs, as one expression — `import.meta.env.DEV`, `!features.beta`, or
   * `features.admin && import.meta.env.DEV` for a part inside a part, which needs both.
   */
  condition: string;
  file: string;
  line: number;
  column: number;
}

/**
 * A key named at a `params()` read with no pattern, that the routing does not supply.
 *
 * The other door. `params(pattern)` is checked by the runtime and by `ParamsOffRouteIssue`; the
 * argument-less one is not checked at all, and the router's own message sends people to it — "drop
 * the argument and use `params<T>()` if it is rendered by routes that do not agree on their params".
 *
 * What makes a report fair here is that the pattern argument was never an assertion about which
 * route you are on. Measured: `ParamPath<C>` is any table path carrying a `:param`, and
 * `assertPattern` checks only that the NAMES exist in what matched — so a component under
 * `/users/:id/edit` and `/admin/users/:id` may name either and is right on both. The argument names
 * keys; it does not claim a route. Both doors therefore deserve the same verdict, and the
 * inconsistency was ours.
 *
 * **And the failure is quieter than the other one.** `Router.tsx` runs `assertPattern` only
 * `if (pattern !== undefined)`, so this read does not throw: it hands back a params object without
 * the key, and a type that promised `string` delivers `undefined`. Nothing says a word.
 */
export interface UnsuppliedKeyIssue {
  /** The component or hook that reads. */
  component: string;
  /** The member holding the navigator — `nav` in `this.nav.params()`. */
  member: string;
  /**
   * How the keys were named, because the fix differs.
   *
   * `type` — `params<{ teamId: string }>()`; `destructured` — `const { teamId } = params()`;
   * `property` — `params().teamId`. All three name a key AT the call, which is what makes them a
   * claim rather than a question.
   */
  how: "type" | "destructured" | "property";
  /** The keys claimed as always present. An optional member or a default is not one of them. */
  keys: string[];
  /** Same split as the pattern door, and it reads the same way to whoever fixes it. */
  why: "no-outlet" | "wrong-route";
  /** For `wrong-route`: the route that really mounts it. */
  route?: string;
  /** For `wrong-route`: the claimed keys that route does not supply. */
  missing?: string[];
  /** How the walk got here from a root — carried for the same reason the pattern door carries it. */
  path: string[];
  file: string;
  line: number;
  column: number;
}

/**
 * `nav.params("/users/:id")` read where no route matched.
 *
 * The router throws on this in every build — `assertPattern` in `@ramonda/router`, and the message
 * names both the pattern asked for and the route the component is actually on. This is the same
 * fault said before anything renders, on every arrangement the source can produce, including the
 * branch nobody clicked.
 *
 * ## Why nothing else could see it
 *
 * The params context is declared `optional`, and deliberately so: `{}` is a REAL answer for a nav
 * bar, a header or a footer beside the outlet, and `Navigator` holds that consumer for everyone —
 * so reporting the missing provider would accuse the exact arrangement the router documents. The
 * fault is which METHOD is called, not which context is consumed, and no rule about contexts can
 * draw that line.
 *
 * The types cannot either. `params<Pat extends ParamPath<C>>` constrains the pattern to one the
 * TABLE declares, never to the route this component is standing on — measured on
 * `apps/playground-ssr`, where a page mounted at `/users/:id` reading `params("/guide/:slug")`
 * compiled without complaint.
 *
 * ## What it will not claim
 *
 * A component reported here is one that **no arrangement** puts under an outlet. One rendered both
 * beside the outlet and inside a routed page is silent: it is right on a path it is mounted on, and
 * the walk remembers that rather than judging each arrival alone. `params()` with no argument is
 * never judged at all — it names no pattern and claims no route, which is the door for a component
 * written against no one route.
 *
 * Like every negative claim here, it needs a root: a library has no arrangement to judge. And an
 * outlet that spreads props this cannot read silences it wholesale, because such an outlet may be
 * handing over any table in the program.
 */
export interface ParamsOffRouteIssue {
  /** The component that reads, which is what has to move or stop reading. */
  component: string;
  /** The member holding the navigator — `nav` in `this.nav.params(…)`. */
  member: string;
  /** The pattern named at the call, which is what the runtime message would quote. */
  pattern: string;
  /**
   * Which of the two faults this is, because they read differently to whoever has to fix it.
   *
   * `no-outlet` — nothing routes to this component, so there are no params at all; the read belongs
   * in the routed page, or it wanted `pathname`. `wrong-route` — it IS routed, and the pattern it
   * names is a different route from the one that mounts it.
   */
  why: "no-outlet" | "wrong-route";
  /** For `wrong-route`: the route that really mounts it. */
  route?: string;
  /** For `wrong-route`: the `:name`s asked for that this route does not supply. */
  missing?: string[];
  /**
   * How the walk got here from a root — `App > Page > Widget`.
   *
   * Carried for the same reason `ContextIssue` carries one, and here it is not a nicety. A
   * component that reads params may come from ANOTHER package, and then the read's own file is a
   * line the reader cannot edit: measured on a plant, `@acme/widgets`' component reported at its own
   * source while the thing to change was the app's `<Widget />` under the wrong route. The path is
   * what makes such a report actionable.
   */
  path: string[];
  file: string;
  line: number;
  column: number;
}

/**
 * A second provider for a context whose author declared that two conflict.
 *
 * Nesting is ordinary and the nearest Provider wins — a theme override inside a panel, a form
 * inside a form. `createContext(…, { single: true })` is how an author says this one is different:
 * the router's, where both Routers listen to `popstate` and both write history, so the second is a
 * conflict rather than a narrower scope.
 *
 * The runtime throws when it happens. This says the same thing before anything renders, on every
 * path the source can produce — including the branch nobody clicked, which is the whole reason to
 * read the source at all.
 */
export interface SecondProviderIssue {
  /** The context's label, which is what a message calls it. */
  context: string;
  /** The component mounting the second one. */
  provider: string;
  /** Root → … → that component. */
  path: string[];
  file: string;
  line: number;
  column: number;
}

/**
 * A ring of mounts that nothing on it can skip.
 *
 * A cycle by itself is not a fault — a tree renders itself for each child and stops when the data
 * runs out, which is how a recursive structure is drawn. Measured across this repository: the one
 * cycle in it is a markdown renderer and a code block calling each other, and it is correct.
 *
 * What cannot be correct is a ring where every step runs on EVERY render: no branch, no callback,
 * no loop anywhere on it. Nothing can stop, so the first render recurses until the stack gives out —
 * before a page appears, in every build.
 */
export interface RenderCycleIssue {
  /** The ring, in order, ending where it began. */
  path: string[];
  file: string;
  line: number;
  column: number;
}

/**
 * A component CLASS written among JSX children, where an element was meant.
 *
 * `{Named}` instead of `<Named />`. Measured in core: it renders NOTHING and no diagnostic is
 * emitted — a class is a function rather than an object, so `RMD037` (an object among children that
 * is not markup) never fires, and the page simply comes up without it.
 *
 * There is no arrangement in which this is what somebody meant: the value renders nothing wherever
 * it lands. Handing a component OVER is an attribute — `<Slot view={Named} />` — and that is a
 * binding, not a child.
 */
export interface ClassAsChildIssue {
  /** The component named where an element was meant. */
  name: string;
  file: string;
  line: number;
  column: number;
}

export interface AnalyzeResult {
  issues: ContextIssue[];
  /**
   * What each rule found, keyed by its id — `findings["arrow-fields"]`, `findings["browser-url"]`.
   *
   * This was one named field per rule, and the field was the right shape at five of them. It is not
   * at the number this package is heading for: each rule cost a line in this interface, a line in
   * the CLI's destructure, a report block written by hand, and a clause in the sentence that says
   * everything is fine. Now a rule costs a file.
   *
   * Nothing is lost by the change but the spelling. Each list is still typed as that rule's own
   * issue — `Findings` is derived from the rule registry, so the key and the element type are read
   * off the rule rather than declared a second time here.
   */
  findings: Findings;
  /** Places that name a component this cannot follow — see `UnresolvedIssue`. */
  unresolved: UnresolvedIssue[];
  /** Places where the author has written down why one cannot be followed — see `AnnotatedSite`. */
  annotated: AnnotatedSite[];
  /** Ignores on a line where nothing is reported — see `StaleIgnore`. */
  staleIgnores: StaleIgnore[];
  /** Imports of another module's private file — see `DESIGN-module-boundaries.md`. */
  privateFileImports: ModuleBoundaries["privateFileImports"];
  /** Modules importing a file of the app. */
  modulesImportingTheApp: ModuleBoundaries["modulesImportingTheApp"];
  /** Modules importing each other, named in full. */
  moduleCycles: ModuleBoundaries["moduleCycles"];
  /** Files directly in `src/modules/`, in no module's folder. */
  looseModuleFiles: ModuleBoundaries["looseModuleFiles"];
  /** Each module's weight, heaviest first — only when the run was asked to weigh. */
  modules?: ModuleWeight[];
  /** Declarations no root reaches — see `UnreachableIssue`. */
  unreachable: UnreachableIssue[];
  /** Route tables whose views can never appear — see `UnreachableRouteIssue`. */
  unreachableRoutes: UnreachableRouteIssue[];
  /** Second providers for a context declared single — see `SecondProviderIssue`. */
  secondProviders: SecondProviderIssue[];
  /** `params(pattern)` read where no route matched — see `ParamsOffRouteIssue`. */
  paramsOffRoute: ParamsOffRouteIssue[];
  /** A key named at an argument-less `params()` that no route supplies — see `UnsuppliedKeyIssue`. */
  keysOffRoute: UnsuppliedKeyIssue[];
  /** A link to a route that exists only under a condition, not under it — see `LinkToConditionalRouteIssue`. */
  linksToConditionalRoutes: LinkToConditionalRouteIssue[];
  /** Rings of mounts nothing on them can skip — see `RenderCycleIssue`. */
  renderCycles: RenderCycleIssue[];
  /** Component classes written among children, where an element was meant — see `ClassAsChildIssue`. */
  classesAsChildren: ClassAsChildIssue[];
  counts: { components: number; contexts: number; roots: number };
  /**
   * What can mount what — see `ComponentGraph`.
   *
   * The issues above are one reading of it. It carries the facts they are computed from, including
   * the edges that could not be resolved, so a rule added later needs no second walk of the source.
   */
  graph: ComponentGraph;
  /** What the analyzer could not resolve, so a reader knows where it stayed silent. */
  notes: string[];
}

export interface ContextFact {
  id: string;
  /** The node id this context has in the graph — `src/theme.ts#ThemeProvider`. */
  graphId: string;
  at: Where;
  provider?: string;
  consumer?: string;
  label: string;
  /**
   * `createContext(…, { optional: true })` — the author declared the default a real answer, so
   * no provider above is a legitimate arrangement. The runtime says nothing about it either
   * (RMD003), and the two must agree: a build that fails on what the app is documented to do
   * is worse than no check at all.
   */
  optional: boolean;
  /**
   * `createContext(…, { single: true })` — a second one on the same path is a fault rather than an
   * override. Nesting is ordinary and the nearest Provider wins; this is for the context where two
   * conflict, which the router's route context is.
   */
  single: boolean;
}

/** A place where something names a component, and what it resolved to — `undefined` is a hole. */
export interface Reference {
  target: ComponentNode | undefined;
  site: ts.Node;
  /** For a route table's view: the pattern it is keyed by, when that key is a literal. */
  route?: string;
}

/** One view in a route table, and the pattern keying it — `undefined` when the key is computed. */
export interface RouteView {
  node: ts.Node;
  route?: string;
}

/** What a package's fragment contributed, looked up by the name an app imports. */
export interface SplicedPackage {
  /** Exported components and hooks, by name — the only ones an app can mount. */
  components: Map<string, ComponentNode>;
  /** The class each of its constants is, by the constant's name: see `GraphNode.givenAs`. */
  givenOut: Map<string, ComponentNode>;
  /**
   * The ones an app CANNOT import, by name — a kit's members, handed back through a factory rather
   * than the entry. Kept apart from `components` on purpose: nothing may mount these by writing the
   * name, and only a factory's destructured key may reach them.
   */
  internals: Map<string, ComponentNode>;
  /** Exported context bindings, by the name of either half of the pair. */
  contexts: Map<string, { fact: ContextFact; half: "provides" | "consumes" }>;
}

/** One place that mounts a component, and what that place hands to the component's slots. */
export interface MountSite {
  target: ComponentNode;
  /** Whether this site runs on every render — see `GraphEdge.always`. */
  always: boolean;
  /** Slot path → the components handed to it at THIS site; a ternary hands over both arms. */
  binds: Map<string, ComponentNode[]>;
  /**
   * The route pattern this view sits under, when the mount is an outlet's and the key is readable.
   *
   * `undefined` on every other mount, and on a route whose key is not a literal — a table built in a
   * loop names its paths at runtime, and what cannot be read cannot be judged.
   */
  route?: string;
}

export interface ComponentNode {
  /**
   * The DECLARATION SITE, which is what a component is identified by.
   *
   * It was the class name, and a name is not an identity: this repository's own documentation app
   * declares `class Page` seventy-five times, one per page, and a name-keyed map made them one node
   * sharing one set of providers, consumers and children. Measured: 146 component and hook classes
   * reported as 72.
   *
   * Everything that names a component — a JSX tag, `__h(X, …)`, a route table, a `lazy` loader,
   * `bootstrap` — is resolved to its symbol and looked up here, so a tag also has to be in scope to
   * match, which a name lookup never checked.
   */
  id: string;
  /**
   * Which of the two base classes the chain reaches, or `helper` for a function that returns JSX.
   *
   * A helper is not a component — nothing mounts it, it has no props and no context of its own —
   * but the tags in its body are edges, and they belong somewhere. They belong to it, and every
   * component that CALLS it reaches them.
   */
  kind: "component" | "hook" | "helper";
  name: string;
  file: string;
  line: number;
  column: number;
  provides: Set<string>;
  /** context id → where it is consumed. */
  consumes: Map<string, { line: number; column: number }>;
  /**
   * One entry per SITE that mounts something, with whatever that site binds to a slot.
   *
   * One entry per site and not a set of targets, because a binding belongs to a call and not to a
   * class: `<Slot view={Reader} />` in one place and `<Slot view={Writer} />` in another are two
   * different arrangements, and collapsing them onto `Slot` would make each reachable from the
   * other — the merge a name-keyed map used to make.
   */
  mounts: MountSite[];
  /**
   * A tag naming a prop — `<this.props.view />` — which nothing can resolve from the class alone.
   * The caller decides, so it is filled from the bindings the walk arrives with.
   */
  slotHoles: { slot: string }[];
  /** Prop paths this component's own type declares as taking a component. */
  slots: string[];
  /**
   * The props its class declares a value with `@StableProps` — carried in a package's graph, because
   * a `.d.ts` carries no decorators and an app cannot see the declaration any other way.
   */
  stableProps?: string[];
  /**
   * Whether the class carries an `export` modifier — what a library's surface is.
   *
   * The modifier and not the package's entry point: a class re-exported by a barrel with
   * `export { X } from "./x"` reads as internal here, which understates the surface rather than
   * overstating it. Understating costs a report an app could have had; overstating would invite one
   * to mount something the package never published.
   */
  exported: boolean;
  /** Hooks (or components) this one mounts with `this.use(...)`. */
  uses: Set<ComponentNode>;
  /** Where each of {@link uses} is written, for a report about what the hook needs. */
  usedAt?: Map<ComponentNode, { line: number; column: number }>;
  /**
   * Set when the class does something the analyzer cannot follow (a provider chosen at runtime).
   * Everything below such a node is left alone — it might be providing anything.
   */
  opaque: boolean;
  /**
   * Set when this may publish a context nothing here can name: a base class that
   * cannot be read, a hook from a package with no graph, children handed to a tag nothing resolves. Weaker than {@link opaque}: it
   * silences only what is read THROUGH a hook, see {@link throughHooks}.
   */
  unread?: boolean;
  /** The class it extends, when that is one of ours or an installed one. What it publishes and reads, this does. */
  base?: ComponentNode;
  /**
   * The contexts its hooks read, which the runtime looks for above it as it does its own. Judged only where
   * everything above was read whole: a provider is usually a hook too, and one that could not be read may be it.
   */
  throughHooks?: Map<string, { line: number; column: number }>;
  /** Whether the class ever mentions `children`, which decides if JSX handed to it can mount. */
  usesChildren: boolean;
}
