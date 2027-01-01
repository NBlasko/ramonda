import type { ComponentNode, ContextFact, SplicedPackage, Reference } from "./types";
import type { GraphNode, Where, GraphEdge } from "../graph";
import ts from "typescript";
import { CORE_ROOTS, openingOf, unwrapAs, ALIAS_HOPS, jsxTagName } from "./shapes";
import { positionOf, isThisUse, hookNamed } from "../syntax";
import { baseExpression } from "./classes";

/**
 * What each class provides, consumes and renders.
 */
export function bodyReader({
  pathOf,
  whereOf,
  componentAt,
  edge,
  resolve,
  helpers,
  unresolvedEdge,
  whyUnresolved,
  namesAnElement,
  mount,
  initializerBehind,
  registryComponents,
  outletSites,
  components,
  providerSymbols,
  consumerSymbols,
  splicedFor,
  splicedComponent,
  slotFromParameter,
  collectCall,
  collectParamsRead,
  collectRouteLink,
  routeViewsOf,
  mountedTables,
  readElsewhere,
  namedWhereAnElementWasMeant,
  helperAt,
  bindingsIn,
  slotPathOf,
  edges,
  readDirective,
  lazyTargets,
  whyLazyUnresolved,
  splicedNodes,
  notes,
}: {
  pathOf: (file: string) => string;
  whereOf: (node: ts.Node) => Where;
  componentAt: (node: ts.Node, hops?: number) => ComponentNode | undefined;
  edge: (
    from: string,
    to: string,
    kind: GraphEdge["kind"],
    via: GraphEdge["via"],
    site: ts.Node,
    binds?: Map<string, ComponentNode[]>,
  ) => void;
  resolve: (id: ts.Node) => ts.Symbol | undefined;
  helpers: Map<ts.Symbol, ComponentNode>;
  unresolvedEdge: (from: string, via: GraphEdge["via"], site: ts.Node, why: string, named?: ts.Node) => void;
  whyUnresolved: (node: ts.Node | undefined, what: string) => string;
  namesAnElement: (expression: ts.Expression, seen?: Set<ts.Node>) => boolean;
  mount: (
    owner: ComponentNode,
    target: ComponentNode,
    via: GraphEdge["via"],
    site: ts.Node,
    binds?: Map<string, ComponentNode[]>,
    kind?: GraphEdge["kind"],
    route?: string,
  ) => void;
  initializerBehind: (expression: ts.Expression) => ts.Expression | undefined;
  registryComponents: (expression: ts.Expression) => ComponentNode[] | undefined;
  outletSites: Map<string, ComponentNode>;
  components: Map<ts.Symbol, ComponentNode>;
  providerSymbols: Map<ts.Symbol, ContextFact>;
  consumerSymbols: Map<ts.Symbol, ContextFact>;
  splicedFor: (symbol: ts.Symbol) => SplicedPackage | undefined;
  splicedComponent: (symbol: ts.Symbol) => ComponentNode | undefined;
  slotFromParameter: (node: ts.Node | undefined) => string | undefined;
  collectCall: (node: ts.Node, self: ComponentNode) => void;
  collectParamsRead: (node: ts.Node, cls: ts.ClassDeclaration, self: ComponentNode) => void;
  collectRouteLink: (node: ts.Node, cls: ts.ClassDeclaration, self: ComponentNode) => void;
  routeViewsOf: (opening: ts.JsxSelfClosingElement | ts.JsxOpeningElement) => { table?: ts.Symbol; views: Reference[] };
  mountedTables: Map<ts.Symbol, ComponentNode[]>;
  readElsewhere: (node: ts.Node) => boolean;
  namedWhereAnElementWasMeant: (child: ts.Node) => void;
  helperAt: (node: ts.Node) => ComponentNode | undefined;
  bindingsIn: (opening: ts.JsxOpeningLikeElement) => Map<string, ComponentNode[]>;
  slotPathOf: (tagName: ts.Node) => string | undefined;
  edges: GraphEdge[];
  readDirective: (site: ts.Node, what: string) => void;
  lazyTargets: (opening: ts.JsxOpeningLikeElement) => Reference[] | undefined;
  whyLazyUnresolved: (site: ts.Node) => string;
  splicedNodes: ComponentNode[];
  notes: string[];
}) {
  const roots = new Set<ComponentNode>();

  /**
   * The same nodes as a set, for the descent to ask "is this an outlet" in constant time.
   *
   * Identity rather than the `#RouteOutlet@n` in the id: an id is a string an app could produce by
   * naming a file that way, and a check that can be spoofed by a filename is not one to hang a
   * build-failing report on.
   */
  const outletSiteNodes = new Set<ComponentNode>();

  const outletsPerFile = new Map<string, number>();

  /** One per `bootstrap`/`hydrateRoot` call, which is where a tree starts. */
  const rootNodes: GraphNode[] = [];

  /** Where each root's tree starts, for the walk. */
  const rootMounts: { id: string; target: ComponentNode }[] = [];

  const rootsPerFile = new Map<string, number>();

  /** `bootstrap(<App />, el)` / `renderPage(<App />)` — where a tree starts. */
  function collectRoot(node: ts.Node): void {
    if (!ts.isCallExpression(node)) return;
    /**
     * A BARE identifier, so a method of the same name is not a root.
     *
     * `calleeName` reads the property off a property access, which is right for `this.use(X)` and
     * wrong here: two apps in this repository have a component method called `renderPage`
     * (`apps/docs/src/App.tsx:41`, `apps/playground-ssr/src/ProductsPage.tsx:267`), and each
     * `this.renderPage(page)` would otherwise be a root whose first argument is a row of data.
     * An entry is imported and called by its own name; nothing here is written through an object.
     */
    if (!ts.isIdentifier(node.expression)) return;
    const name = node.expression.text;
    if (!CORE_ROOTS.has(name)) return;
    const pos = positionOf(node);
    // Numbered within its file rather than by line, for the same reason a component's id carries no
    // line: moving a call down a file would otherwise rename the node and a graph diff would report
    // a root that did not change.
    const file = pathOf(pos.file);
    const ordinal = (rootsPerFile.get(file) ?? 0) + 1;
    rootsPerFile.set(file, ordinal);
    const id = `${file}#${name}${ordinal > 1 ? `$${ordinal}` : ""}`;
    rootNodes.push({ id, kind: "root", at: whereOf(node) });

    const opening = node.arguments[0] ? openingOf(node.arguments[0]) : undefined;
    const target = opening && componentAt(opening.tagName);
    if (target) {
      roots.add(target);
      // A root has no props, so it hands nothing to a slot.
      rootMounts.push({ id, target });
      edge(id, target.id, "renders", "bootstrap", node);
      return;
    }
    /**
     * `bootstrap(shell())`, `bootstrap(wrap(ui))` — a call to a helper. A helper is a node of the
     * graph and a component calling one gets a `calls` edge to it; the root gets the same, and
     * nothing is followed. Without it the root was a hole, everything below went unjudged, and the
     * testing library's `render` carried an ignore for a design that is right.
     */
    const argument = node.arguments[0] ? unwrapAs(node.arguments[0]) : undefined;
    const callee =
      argument &&
      ts.isCallExpression(argument) &&
      (ts.isIdentifier(argument.expression) || ts.isPropertyAccessExpression(argument.expression))
        ? resolve(argument.expression)
        : undefined;
    const helper = callee ? helpers.get(callee) : undefined;
    if (helper) {
      roots.add(helper);
      rootMounts.push({ id, target: helper });
      edge(id, helper.id, "calls", "bootstrap", node);
    } else {
      /**
       * The reason is read from what was WRITTEN, which is the argument itself when it is not JSX.
       *
       * Reading `opening?.tagName` alone gave `undefined` for every non-JSX argument and the
       * generic "…'s first argument is not a component element" — so a slot edge said it was
       * waiting on `vnode` while its own reason said there was nothing to wait on. Measured on
       * core's `renderPage`, which is exactly that shape.
       */
      const written = node.arguments[0] ? unwrapAs(node.arguments[0]) : undefined;
      unresolvedEdge(
        id,
        "bootstrap",
        node,
        whyUnresolved(opening?.tagName ?? written, `${name}'s first argument`),
        written,
      );
    }
  }

  /**
   * `__h(Thing, …)` — the factory JSX compiles to, called by hand.
   *
   * A tag is not the only way to mount a component, and this repository's documentation site uses
   * the other one throughout: `__h(component, null)` with the component taken from a registry, and
   * `__h(ExamplesIndex, {})` with it named outright. Neither is a JSX element, so the walk saw
   * nothing — measured, it reached 10 of 153 nodes there and still said every consumer had a
   * provider above it.
   *
   * A string tag is an intrinsic element and owns nothing. Anything else names a component, and if
   * it cannot be followed it is a hole like any other.
   */
  function collectFactory(node: ts.Node, self: ComponentNode): void {
    if (!ts.isCallExpression(node) || !/^_*h$/.test(node.expression.getText())) return;
    const named = node.arguments[0];
    if (!named || ts.isStringLiteralLike(named)) return;
    // `__h(tag, …)` where every value `tag` can hold is a string is an intrinsic element, and owns
    // nothing. Read from the syntax, one hop: `const tag = typeof pre === "string" ? "pre" : pre.t`
    // is the shape the documentation site writes, and reporting it would be reporting a `<pre>`.
    if (namesAnElement(unwrapAs(named))) return;

    const direct = componentAt(unwrapAs(named));
    if (direct) {
      mount(self, direct, "factory", node);
      return;
    }
    // One hop through a local const, which is how a registry lookup is written in practice:
    // `const component = demos[name]; __h(component, null)`.
    const behind = initializerBehind(unwrapAs(named));
    const union = registryComponents(unwrapAs(named)) ?? (behind ? registryComponents(unwrapAs(behind)) : undefined);
    if (union === undefined && behind) {
      const hopped = componentAt(unwrapAs(behind));
      if (hopped) {
        mount(self, hopped, "factory", node);
        return;
      }
    }
    if (union === undefined) {
      unresolvedEdge(
        self.id,
        "factory",
        node,
        whyUnresolved(unwrapAs(named), "the factory's first argument"),
        unwrapAs(named),
      );
      if (node.arguments.length > 1) self.unread = true;
      return;
    }
    for (const target of union) mount(self, target, "factory", node);
  }

  /**
   * One node per `<RouteOutlet routes={…}>` SITE, mounted by the component that writes the tag.
   *
   * The views used to hang off the shared `RouteOutlet` class, so two outlets in one app put every
   * view on one node and made each reachable from the other — the merge avoided for `AsyncLoad`
   * and missed here. A site of its own keeps them apart, and it `uses` the outlet class so the
   * matched params the outlet publishes still reach the views: they have to be below that provider,
   * which is the whole reason the views were attributed to the outlet in the first place.
   */
  function outletSite(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, self: ComponentNode): ComponentNode {
    const pos = positionOf(node);
    const file = pathOf(pos.file);
    const key = `${file}:${pos.line}:${pos.column}`;
    const already = outletSites.get(key);
    if (already) return already;

    const ordinal = (outletsPerFile.get(file) ?? 0) + 1;
    outletsPerFile.set(file, ordinal);
    const outletClass = componentAt(node.tagName);
    const made: ComponentNode = {
      id: `${file}#RouteOutlet@${ordinal}`,
      kind: "component",
      name: outletClass?.name ?? "RouteOutlet",
      file: pos.file,
      line: pos.line,
      column: pos.column,
      provides: new Set(),
      consumes: new Map(),
      mounts: [],
      slotHoles: [],
      slots: [],
      exported: false,
      uses: outletClass ? new Set([outletClass]) : new Set(),
      opaque: false,
      usesChildren: false,
    };
    outletSites.set(key, made);
    outletSiteNodes.add(made);
    mount(self, made, "route", node);
    return made;
  }

  function readClassBody(cls: ts.ClassDeclaration, self: ComponentNode): void {
    const base = baseExpression(cls);
    if (base !== undefined && !/^(?:\w+\.)?(?:Component|Hook)$/.test(base.getText())) {
      const symbol = ts.isIdentifier(base) ? resolve(base) : undefined;
      self.base = symbol && (components.get(symbol) ?? splicedComponent(symbol));
      if (self.base === undefined) self.unread = true;
    }
    ts.forEachChild(cls, function visit(node) {
      // this.use(X), and `this.use(X<T>)` — see `hookNamed`.
      if (ts.isCallExpression(node) && isThisUse(node)) {
        const arg = node.arguments[0];
        const named = arg === undefined ? undefined : hookNamed(arg);
        let symbol = named !== undefined && ts.isIdentifier(named) ? resolve(named) : undefined;
        /**
         * `const Named = Counter` and then `this.use(Named)` — the same one hop a TAG gets, and through
         * a cast too: `Counter as unknown as typeof Counter` is the class with a narrower type, which
         * is how `@ramonda/router` exports `Navigator`. Only a variable whose initializer NAMES
         * something is followed; a call or anything else stays what it was.
         */
        for (let hops = 0; symbol !== undefined && hops < ALIAS_HOPS; hops++) {
          if (components.has(symbol) || providerSymbols.has(symbol) || consumerSymbols.has(symbol)) break;
          const declaration = symbol.declarations?.[0];
          if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) break;
          const inner = unwrapAs(declaration.initializer);
          if (!ts.isIdentifier(inner)) break;
          const next = resolve(inner);
          if (next === undefined || next === symbol) break;
          symbol = next;
        }
        if (!symbol) {
          // A hook picked at runtime: it might be any provider, so nothing below can be judged.
          if (arg) {
            self.opaque = true;
            unresolvedEdge(self.id, "use", node, whyUnresolved(named, "the hook"), named);
          }
        } else {
          const provided = providerSymbols.get(symbol);
          if (provided) {
            self.provides.add(provided.id);
            edge(self.id, provided.graphId, "provides", "use", node);
          }
          const consumed = consumerSymbols.get(symbol);
          if (consumed) edge(self.id, consumed.graphId, "consumes", "use", node);
          // The WALK skips an optional context — its default is a real answer — but the graph
          // records the fact either way. A rule that wants to say "nobody provides this at all"
          // reads the edge; the provider check reads `consumes`.
          if (consumed && !consumed.optional && !self.consumes.has(consumed.id)) {
            self.consumes.set(consumed.id, positionOf(node));
          }
          // A hook can carry a context for its owner — `this.use(Router)` is how the router
          // publishes its own. Whatever that hook provides or consumes, the owner does too.
          const usedClass = components.get(symbol);
          if (usedClass && !provided && !consumed) {
            self.uses.add(usedClass);
            noteUse(self, usedClass, node);
            edge(self.id, usedClass.id, "uses", "use", node);
          }
          /**
           * The name resolved to a DECLARATION but not to anything this run knows — which is what
           * a hook imported from a package installed rather than compiled looks like. It was
           * silent: no edge, no hole, and a context that hook publishes invisible.
           *
           * `apps/playground-core` is the live case. It has no `paths` entry for `@ramonda/form`,
           * so `this.use(Form<typeof schema>)` reaches `packages/form/dist/index.d.ts` and the
           * package's whole composition drops out. This is the edge a manifest exists to close.
           */
          if (!usedClass && !provided && !consumed && named) {
            // The package may ship a fragment, in which case its hooks and contexts are known
            // after all — this is exactly the boundary a fragment exists to cross.
            const across = splicedFor(symbol);
            const context = across?.contexts.get(symbol.name);
            const hook = splicedComponent(symbol);
            if (context) {
              if (context.half === "provides") self.provides.add(context.fact.id);
              else if (!context.fact.optional && !self.consumes.has(context.fact.id)) {
                self.consumes.set(context.fact.id, positionOf(node));
              }
              edge(self.id, context.fact.graphId, context.half, "use", node);
            } else if (hook) {
              self.uses.add(hook);
              noteUse(self, hook, node);
              edge(self.id, hook.id, "uses", "use", node);
            } else {
              /**
               * A hook that is a PARAMETER blinds the walk below it; one merely declared elsewhere
               * does not.
               *
               * The distinction is not cosmetic and the fixtures pin both halves. `this.use(hook)`
               * with a bare parameter resolves to a symbol — the parameter's — so it lands here
               * rather than in the `!symbol` branch that marks opacity, and it used to end in a
               * reported hole, which is why the omission never showed. It showed the moment the
               * hole went silent: a consumer below was reported against a component that may well
               * have been providing for it.
               *
               * Widening this to everything that reaches here is the OTHER fault, and `pinned-hook`
               * catches it: `this.use(Form<typeof schema>)` arrives here too, and marking that
               * opaque leaves every consumer under a form or a query unjudged — which is what it
               * used to do.
               */
              if (slotFromParameter(named) !== undefined) self.opaque = true;
              self.unread = true;
              unresolvedEdge(self.id, "use", node, whyUnresolved(named, "the hook"), named);
            }
          }
        }
      }

      collectCall(node, self);
      collectFactory(node, self);
      collectParamsRead(node, cls, self);
      collectRouteLink(node, cls, self);

      // <RouteOutlet routes={routes} /> — the views mount under the OUTLET, not under the
      // component that renders it. The distinction matters: the outlet is what publishes the
      // matched params, so hanging the views off this component would step over that provider.
      if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
        const { table, views } = routeViewsOf(node);
        if (views.length > 0) {
          const outlet = outletSite(node, self);
          if (table) mountedTables.set(table, [...(mountedTables.get(table) ?? []), outlet]);
          for (const { target, site, route } of views) {
            if (target) {
              mount(outlet, target, "route", site, undefined, undefined, route);
            } else {
              unresolvedEdge(outlet.id, "route", site, whyUnresolved(site, "the route's view"));
            }
          }
        }
      }

      ts.forEachChild(node, visit);
    });

    // JSX ownership needs its own walk, because children of a COMPONENT element belong to that
    // component, not to the class whose render() wrote them.
    ts.forEachChild(cls, (n) => walkJsx(n, self, self));
  }

  /**
   * Attributes and children of `<C>` belong to C (it decides where and whether to render them);
   * everything else belongs to the enclosing component.
   */
  function walkJsx(node: ts.Node, owner: ComponentNode, self: ComponentNode): void {
    if (readElsewhere(node)) return;
    // Checked here rather than beside a component tag's children: `{Named}` almost always sits
    // inside a plain `<div>`, and an intrinsic element is never walked as a tag at all. The PARENT
    // is what separates a child from an attribute's value, which is a binding and not this.
    if (ts.isJsxExpression(node) && node.parent && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      namedWhereAnElementWasMeant(node);
    }
    /**
     * A function declared inside this one is a helper of its own, and its tags are ITS edges.
     *
     * Walking a helper's body whole gave the inner function's tag two owners — `inner -> Other`
     * and `outer -> Other`, from the same line, with `outer` never writing it. Define the inner
     * one and never call it and the outer still claimed to render it.
     */
    const nested = helperAt(node);
    if (nested && nested !== self) return;
    // `withProviders(<Page />)` from a package: what it puts around the page is in a body that is not here.
    if (ts.isCallExpression(node) && node.arguments.some(isMarkup) && !isReadHere(node.expression)) self.unread = true;
    if (jsxTagName(node)) {
      const element = ts.isJsxElement(node) ? node : undefined;
      const opening = element ? element.openingElement : (node as ts.JsxSelfClosingElement);
      const child = componentAt(opening.tagName);
      // The tag is written in `self`'s body; when the OWNER is somebody else, it is written as
      // that component's children, which is a different fact and a different message.
      const via = owner === self ? "tag" : "children";
      if (child) {
        mount(owner, child, via, opening, bindingsIn(opening));
      } else {
        /**
         * A tag naming a PROP — `<this.props.view />`. Nothing in this class can say what it is,
         * and that is not a defect: the caller decides. It is recorded against the class whose
         * props it is, and the walk fills it from the bindings it arrives with.
         *
         * The hole belongs to `self` even when the tag sits inside another component's children,
         * which reads the mount point one level higher than it is. Nothing in this repository
         * writes that shape; when something does, the fix is to carry the owner on the hole.
         */
        const slot = slotPathOf(opening.tagName);
        const isElement = slot === undefined && ts.isIdentifier(opening.tagName) && namesAnElement(opening.tagName);
        // Whatever it is handed stands below it, and it may publish anything there. The class and not the tags
        // inside, since a child may be a call to a method that writes them: `<Kit>{this.page()}</Kit>`.
        if (!isElement && (element !== undefined || opening.attributes.properties.some(isHandedOver))) {
          self.unread = true;
        }
        if (slot) {
          self.slotHoles.push({ slot });
          edges.push({
            from: self.id,
            kind: "unresolved",
            via: "slot",
            at: whereOf(opening),
            slot,
            why: `\`${opening.tagName.getText()}\` is a prop, so only a caller can say what it mounts`,
          });
          readDirective(opening, "slot");
        } else if (!isElement) {
          // `<Heading>` with `Heading` a string — chosen between `"h1"` and `"h2"` — is an element,
          // the same answer the factory gives `__h(tag, …)`.
          unresolvedEdge(owner.id, via, opening, whyUnresolved(opening.tagName, "the tag"), opening.tagName);
        }
      }

      /**
       * `<AsyncLoad lazy={…} />` — the loaded component mounts under the OWNER, not under
       * `AsyncLoad`.
       *
       * `AsyncLoad` is one shared class, so hanging its targets off it would put every lazily
       * loaded component in the app on one node and make each reachable from every other — the
       * same merge the name-keyed map used to make. It is safe to attribute them to the owner
       * because `AsyncLoad` neither provides nor consumes a context, so nothing sits between the
       * two that a walk would step over. `RouteOutlet` is the opposite case and keeps its views:
       * it publishes the matched params, and its views have to be below that provider.
       */
      for (const { target, site } of lazyTargets(opening) ?? []) {
        if (target) {
          mount(owner, target, "lazy", site);
        } else {
          unresolvedEdge(owner.id, "lazy", site, whyLazyUnresolved(site));
        }
      }

      const nested = child ?? owner;
      // Only descend into a component's children if it can actually mount them.
      const inner = child && !child.usesChildren ? owner : nested;
      if (element) for (const c of element.children) walkJsx(c, inner, self);
      for (const attr of opening.attributes.properties) walkJsx(attr, nested, self);
      return;
    }
    ts.forEachChild(node, (n) => walkJsx(n, owner, self));
  }

  /** Whether the function a call names has a body in this program. */
  function isReadHere(callee: ts.Expression): boolean {
    const named = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    if (/^_*h$/.test(callee.getText())) return true;
    const declared = ts.isIdentifier(named) ? resolve(named)?.declarations : undefined;
    return declared?.some((one) => !one.getSourceFile().isDeclarationFile && hasABody(one)) ?? false;
  }

  function noteUse(self: ComponentNode, hook: ComponentNode, at: ts.Node): void {
    self.usedAt ??= new Map();
    if (!self.usedAt.has(hook)) self.usedAt.set(hook, positionOf(at));
  }

  /**
   * A hook's contexts are its owner's. `this.use(Router)` provides Route because Router itself
   * uses the provider; `this.use(Navigator)` consumes Route for the same reason one level down.
   * Run to a fixpoint so a hook built out of hooks resolves too.
   */
  function resolveHookContexts(): void {
    /**
     * Every node that can hold a `uses` edge, not just the ones read from THIS project's source.
     *
     * A component spliced in from a package's fragment carries hooks like any other, and a hook is
     * how a component publishes a context for its own subtree. Iterating `components` alone left
     * those unpropagated: the package's own run judged `DataGrid` clean, and an app that installed
     * it reported the consumer under it as having no provider — the same code, two verdicts, and
     * the wrong one is the one that fails a build.
     */
    const carriers = [...components.values(), ...splicedNodes, ...helpers.values(), ...outletSites.values()];
    for (let pass = 0; pass < 10; pass++) {
      let changed = false;
      for (const node of carriers) {
        for (const used of node.base ? [...node.uses, node.base] : node.uses) {
          if (used.opaque && !node.opaque) {
            node.opaque = true;
            changed = true;
          }
          for (const id of used.provides) {
            if (!node.provides.has(id)) {
              node.provides.add(id);
              changed = true;
            }
          }
          if (used.unread && !node.unread) {
            node.unread = true;
            changed = true;
          }
          // What it reads, its owner reads: the consumer looks for its provider above the owner, and the
          // runtime reports a missing one the moment the hook is used, whatever the owner then asks of it.
          // Neither map holds an optional context, so a hook that merely CAN read one accuses nobody.
          for (const id of [...used.consumes.keys(), ...(used.throughHooks?.keys() ?? [])]) {
            if (node.consumes.has(id) || node.throughHooks?.has(id)) continue;
            node.throughHooks ??= new Map();
            node.throughHooks.set(id, node.usedAt?.get(used) ?? { line: node.line, column: node.column });
            changed = true;
          }
        }
      }
      if (!changed) return;
    }
    // Ten passes and still moving. Whatever is left unpropagated can only cause a report against
    // code that is in fact covered, so it is said out loud rather than left to look like a verdict.
    notes.push(
      "a hook chain is deeper than this resolves in ten passes, so a context carried through it may be reported as missing",
    );
  }

  return {
    readClassBody,
    collectRoot,
    walkJsx,
    collectFactory,
    resolveHookContexts,
    roots,
    rootMounts,
    outletSiteNodes,
    rootNodes,
  };
}

/** An attribute that may hold what the tag shows: anything but a written-out string. */
function isHandedOver(attribute: ts.JsxAttributeLike): boolean {
  return (
    !ts.isJsxAttribute(attribute) || (attribute.initializer !== undefined && ts.isJsxExpression(attribute.initializer))
  );
}

function isMarkup(argument: ts.Expression): boolean {
  const written = unwrapAs(argument);
  return ts.isJsxElement(written) || ts.isJsxSelfClosingElement(written) || ts.isJsxFragment(written);
}

function hasABody(declared: ts.Declaration): boolean {
  if (ts.isVariableDeclaration(declared) || ts.isPropertyDeclaration(declared)) {
    const value = declared.initializer && unwrapAs(declared.initializer);
    return value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
  }
  return (ts.isFunctionDeclaration(declared) || ts.isMethodDeclaration(declared)) && declared.body !== undefined;
}
