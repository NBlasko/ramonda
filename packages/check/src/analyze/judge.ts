import type {
  SecondProviderIssue,
  ComponentNode,
  RenderCycleIssue,
  UnreachableRouteIssue,
  ParamsOffRouteIssue,
  LinkToConditionalRouteIssue,
  UnsuppliedKeyIssue,
  UnreachableIssue,
  ContextIssue,
  RouteView,
  ContextFact,
} from "./types";
import { positionOf } from "../syntax";
import ts from "typescript";

/**
 * How long a path the walk will follow before it stops.
 *
 * The cycle guard keys on a node and its bindings, so a component that mounts itself with a
 * different binding each turn is not a cycle by that key. This is what makes it terminate anyway.
 */
const PATH_LIMIT = 200;

/**
 * How many arrangements the context walk has visited, over the life of the module — its work as a
 * COUNT, read as a difference by a test. Timed, the ladder test failed under a loaded gate: a time
 * measures the machine as much as the walk.
 */
let arrangementsVisited = 0;
export function arrangementsVisitedSoFar(): number {
  return arrangementsVisited;
}

/**
 * Goes down from every root, and says what no arrangement supplies.
 */
export function arrangementJudge({
  components,
  helpers,
  unreadOutlet,
  routeTables,
  tablesTakenAsParts,
  mountedTables,
  paramReads,
  conditionalRoutes,
  routeLinks,
  keyedReads,
  owner,
  projectRoot,
  rootMounts,
  contexts,
  outletSiteNodes,
}: {
  components: Map<ts.Symbol, ComponentNode>;
  helpers: Map<ts.Symbol, ComponentNode>;
  unreadOutlet: { found: boolean };
  routeTables: Map<ts.Symbol, RouteView[]>;
  tablesTakenAsParts: Set<ts.Symbol>;
  mountedTables: Map<ts.Symbol, ComponentNode[]>;
  paramReads: (Omit<ParamsOffRouteIssue, "why" | "route" | "missing" | "path"> & { owner: ComponentNode })[];
  conditionalRoutes: Map<string, { condition: string; negated: boolean }[]>;
  routeLinks: {
    owner: ComponentNode;
    href: string;
    sample?: string;
    pattern?: string;
    guards: { condition: string; negated: boolean }[];
    node: ts.Node;
  }[];
  keyedReads: (Omit<UnsuppliedKeyIssue, "why" | "route" | "missing" | "path"> & { owner: ComponentNode })[];
  owner: (from: string) => { name: string; root: string } | undefined;
  projectRoot: string;
  rootMounts: { id: string; target: ComponentNode }[];
  contexts: Map<string, ContextFact>;
  outletSiteNodes: Set<ComponentNode>;
}) {
  const secondProviders: SecondProviderIssue[] = [];

  const reached = new Set<ComponentNode>();

  /**
   * Which routes each node was reached under — `null` for "under an outlet whose key is not
   * readable", which is a different answer from "under no outlet at all" and must not be confused
   * with it.
   */
  const routesAbove = new Map<ComponentNode, Set<string | null | undefined>>();

  /** How the walk first reached each node, for a report that has to name a mount rather than a read. */
  const pathTo = new Map<ComponentNode, string[]>();

  /**
   * A ring of mounts that nothing on it can skip.
   *
   * Only the sites that run on EVERY render are followed, so a tree that renders itself once per
   * item — a callback, a branch, a loop — is not one of these. What is left cannot stop.
   *
   * Reported once per ring rather than once per member, at the class the ring is entered by: it is
   * one fault, and naming each component on it would be the same sentence three times.
   */
  function endlessRings(): RenderCycleIssue[] {
    const found: RenderCycleIssue[] = [];
    const state = new Map<ComponentNode, "open" | "done">();
    const stack: ComponentNode[] = [];
    const reported = new Set<string>();

    const walkFrom = (node: ComponentNode): void => {
      state.set(node, "open");
      stack.push(node);
      for (const site of node.mounts) {
        if (!site.always) continue;
        const next = site.target;
        if (state.get(next) === "open") {
          const ring = stack.slice(stack.indexOf(next));
          // One ring, one report: whichever member is met first names it, and the same ring found
          // from another entry point is the same fault.
          const key = [...ring]
            .map((n) => n.id)
            .sort()
            .join("|");
          if (!reported.has(key)) {
            reported.add(key);
            found.push({
              path: [...ring.map((n) => n.name), next.name],
              file: next.file,
              line: next.line,
              column: next.column,
            });
          }
        } else if (!state.has(next)) walkFrom(next);
      }
      stack.pop();
      state.set(node, "done");
    };

    for (const node of [...components.values(), ...helpers.values()]) if (!state.has(node)) walkFrom(node);
    return found;
  }

  /**
   * A route table whose views can never appear.
   *
   * Two ways to get there, and a reader fixes them differently. Nothing hands the table to a
   * `<RouteOutlet>` this run can see — it was written and then never mounted, and the JSX walk skips
   * a bound table on the grounds that `collectRouteTable` read it, so without this nobody reads it
   * at all. Or an outlet does name it and no root reaches that outlet, which strands every page
   * under it.
   *
   * Each page in such a table looks perfectly well formed on its own, which is why nothing else
   * reports it.
   */
  function strandedRoutes(): UnreachableRouteIssue[] {
    // No root, no verdict — the same reason a library is not judged for dead declarations.
    if (!hasOwnRoot()) return [];
    /**
     * An outlet spreading props this cannot read could be handing over ANY of these tables, and
     * both verdicts here are about a table nothing named. Neither survives that, so neither is
     * given — the whole check goes quiet rather than half of it, because "an outlet does name it,
     * and no root reaches that outlet" needs the same list of outlets the other verdict needs.
     */
    if (unreadOutlet.found) return [];
    const found: UnreachableRouteIssue[] = [];
    for (const [symbol, views] of routeTables) {
      if (views.length === 0 || tablesTakenAsParts.has(symbol)) continue;
      const outlets = mountedTables.get(symbol) ?? [];
      const why =
        outlets.length === 0 ? "unmounted" : outlets.some((outlet) => reached.has(outlet)) ? undefined : "stranded";
      if (why === undefined) continue;
      found.push({ views: views.length, why, ...positionOf(views[0].node) });
    }
    return found.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
  }

  /** The `:name`s in a pattern — the same scan the router's own `assertPattern` does. */
  function paramNamesOf(pattern: string): string[] {
    return (pattern.match(/:\w+/g) ?? []).map((name) => name.slice(1));
  }

  /**
   * The `params(pattern)` reads the routing cannot answer — see `ParamsOffRouteIssue`.
   *
   * Two faults, one finding, because they are the same mistake seen from two distances: a read with
   * NO outlet above it, and a read whose pattern names a `:param` the route above does not supply.
   * The router throws on both, in `assertPattern`, and with two different messages — so this says
   * which one it is rather than making a reader work it out.
   *
   * ## What "the route above" means when there are several
   *
   * A component may be reached under more than one route, and the runtime throws on whichever path
   * is actually taken. So a read is reported when ANY reaching route fails it — that arrival is a
   * real arrangement and it really throws. A component rendered by both `/users/:id` and
   * `/people/:id` naming either one is silent, because what it asked for is satisfied on both: the
   * claim is about the params, not about the spelling, exactly as the router documents.
   *
   * ## Three silences, and each is why this can fail a build
   *
   * - **No root.** A library has no arrangement to judge, exactly as in `deadOnes`.
   * - **An outlet that spreads props this cannot read.** It may be handing over any table in the
   *   program, so nothing about routing can be claimed anywhere. The same sentence the declaration
   *   rules live by: what cannot tell a missing thing from an invisible one may not report either.
   * - **A component no root reaches at all.** That is `deadOnes`\' finding and not this one\'s, and
   *   reporting it here would say the wrong thing — the fix is to mount it, not to move the read.
   *
   * And the fourth, narrower than the others: a route reached under a key that is not a LITERAL is
   * `null` rather than a pattern. Such an arrival proves there is an outlet above, so the first
   * fault is answered, and says nothing about the names, so the second is not asked. A table built
   * in a loop puts every one of its views in that state.
   */
  function readsOffTheRoute(): ParamsOffRouteIssue[] {
    if (!hasOwnRoot() || unreadOutlet.found) return [];

    const found: ParamsOffRouteIssue[] = [];
    for (const read of paramReads) {
      if (!reached.has(read.owner)) continue;
      const { owner: _owner, ...rest } = read;
      const issue = { ...rest, path: pathTo.get(read.owner) ?? [read.component] };

      const routes = routesAbove.get(read.owner);
      /**
       * One arrangement with NO outlet above is enough, even where others have one. The read throws
       * there, and reporting only the never-routed case is the asymmetry this used to carry.
       */
      if (routes === undefined || routes.has(undefined)) {
        found.push({ ...issue, why: "no-outlet" });
        continue;
      }

      const wanted = paramNamesOf(read.pattern);
      for (const route of routes) {
        // `null` is an outlet whose key could not be read; `undefined` was answered above.
        if (route === null || route === undefined) continue;
        const supplied = new Set(paramNamesOf(route));
        const missing = wanted.filter((name) => !supplied.has(name));
        if (missing.length === 0) continue;
        found.push({ ...issue, why: "wrong-route", route, missing });
        break;
      }
    }
    return found;
  }

  /**
   * Each link to a route under a condition, judged: silent when the link sits under the same
   * condition, the same way round, or when every route its component is rendered by is under it too
   * — a debug page linking to another debug page. See `LinkToConditionalRouteIssue`.
   */
  function linksOffTheirCondition(): LinkToConditionalRouteIssue[] {
    if (conditionalRoutes.size === 0) return [];
    type Guard = { condition: string; negated: boolean };
    const patterns = [...conditionalRoutes.keys()].map((route) => ({
      route,
      regex: new RegExp(`^${route.replace(/:\w+/g, "[\\w-]+")}$`),
    }));
    const same = (one: Guard, other: Guard) => one.condition === other.condition && one.negated === other.negated;

    const found: LinkToConditionalRouteIssue[] = [];
    for (const link of routeLinks) {
      const route =
        link.pattern !== undefined
          ? conditionalRoutes.has(link.pattern)
            ? link.pattern
            : undefined
          : // A query and a fragment do not change which route a link reaches — found by review.
            patterns.find((one) => one.regex.test((link.sample ?? link.href).replace(/[?#].*$/, "")))?.route;
      if (route === undefined) continue;
      const needed = conditionalRoutes.get(route) as Guard[];
      const covered = (have: readonly Guard[]) => needed.every((need) => have.some((one) => same(one, need)));
      if (covered(link.guards)) continue;
      const above = [...(routesAbove.get(link.owner) ?? [])];
      const onlyThere = above.every((one) => {
        const guards = typeof one === "string" ? conditionalRoutes.get(one) : undefined;
        return guards !== undefined && covered(guards);
      });
      if (above.length > 0 && onlyThere) continue;
      found.push({
        component: link.owner.name,
        href: link.href,
        route,
        condition: needed
          .map((one) => `${one.negated ? "!" : ""}${one.condition}`)
          .sort()
          .join(" && "),
        ...positionOf(link.node),
      });
    }
    return found.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
  }

  /**
   * The same question for the argument-less door — see `UnsuppliedKeyIssue` for why it is fair.
   *
   * Every silence the pattern door keeps is kept here, for the same reasons and by the same tests:
   * no root is a library, an outlet spreading props nobody can read makes routing unknowable
   * everywhere, a node the walk never reached belongs to the dead-declaration finding, and a route
   * key that is not a literal says nothing about names.
   *
   * `wanted` is the CLAIMED keys rather than a pattern's `:names`, and that is the only difference.
   */
  function keysOffTheRoute(): UnsuppliedKeyIssue[] {
    if (!hasOwnRoot() || unreadOutlet.found) return [];

    const found: UnsuppliedKeyIssue[] = [];
    for (const read of keyedReads) {
      if (!reached.has(read.owner)) continue;
      const { owner: _owner, ...rest } = read;
      const issue = { ...rest, path: pathTo.get(read.owner) ?? [read.component] };

      const routes = routesAbove.get(read.owner);
      // No outlet above on some arrangement: there are no params there at all, so every claimed key
      // is absent. Unlike the pattern door this does not throw — it hands back an object without
      // them, which is the whole reason a reader needs telling.
      if (routes === undefined || routes.has(undefined)) {
        found.push({ ...issue, why: "no-outlet" });
        continue;
      }

      for (const route of routes) {
        if (route === null || route === undefined) continue;
        const supplied = new Set(paramNamesOf(route));
        const missing = read.keys.filter((name) => !supplied.has(name));
        if (missing.length === 0) continue;
        found.push({ ...issue, why: "wrong-route", route, missing });
        break;
      }
    }
    return found;
  }

  /**
   * A hook is an extension of the component that uses it, and this is where that becomes true for
   * every question at once.
   *
   * The walk follows what MOUNTS, and a hook mounts nothing: `this.use(Counter)` is a `uses` edge.
   * So the walk leaves a hook out of all three answers — it is not `reached`, no arrival is recorded
   * for it, and no path names it. Two rules used to patch that locally, each closing `reached` over
   * `uses` for its own question, and the patch was worse than the hole: `deadOnes` widened the
   * SHARED set for its own purposes and `readsOffTheRoute`, which runs after it, then read a hook as
   * reached while `routesAbove` still knew nothing about it. Measured — a hook reading
   * `params("/teams/:teamId")`, used by a component mounted at exactly `/teams/:teamId`, was reported
   * `why: "no-outlet"`. Correct code, failing the build, because every rule is an error.
   *
   * So the closure happens ONCE, here, and carries the arrivals with it. A hook inherits the routes
   * of every component that uses it, which is what the runtime does: the params it reads are the ones
   * published above its user. Any rule written after this reads hooks correctly without knowing they
   * exist.
   *
   * A FIXPOINT rather than one pass, because arrivals grow. Two hops down — a page using a wrapper
   * hook that uses the reader — a node can be closed before the arrival that condemns it has arrived:
   * queued once, the reader keeps whichever routes its wrapper held at that moment. So a node is
   * queued again whenever its arrivals grew, which terminates because they only ever grow and there
   * are finitely many routes, a ring of hooks using each other included.
   */
  function closeOverHooks(): void {
    const queue = [...reached];
    while (queue.length > 0) {
      const user = queue.pop();
      if (!user) continue;
      const arrivals = routesAbove.get(user);
      for (const used of user.uses) {
        let grew = false;
        if (arrivals !== undefined) {
          const held = routesAbove.get(used);
          if (held === undefined) {
            routesAbove.set(used, new Set(arrivals));
            grew = arrivals.size > 0;
          } else {
            for (const arrival of arrivals) {
              if (held.has(arrival)) continue;
              held.add(arrival);
              grew = true;
            }
          }
        }
        // The path a hook is named by is the path of the FIRST user that reached it, plus the hook —
        // the same "how the walk first got here" the walk itself records for a component.
        if (!pathTo.has(used) && arrivals !== undefined) {
          const above = pathTo.get(user);
          if (above !== undefined) pathTo.set(used, [...above, used.name]);
        }
        const known = reached.has(used);
        reached.add(used);
        if (!known || grew) queue.push(used);
      }
    }
  }

  /**
   * Whether THIS project has a root of its own — the one question "app or library" turns on.
   *
   * A dependency compiled from source may have a root, and it says nothing about this project.
   * Counting every root made the router an app the moment the testing library's `render` got one:
   * its published components were reported as nothing mounting them, and its graph was refused as a
   * fragment. Asked by both, so the two cannot disagree.
   */
  function hasOwnRoot(): boolean {
    const mine = owner(projectRoot);
    const own = mine ? `${mine.name}/` : undefined;
    return rootMounts.some((root) => own === undefined || root.id.startsWith(own));
  }

  /**
   * What no root reaches, once the walk has been everywhere it can.
   *
   * Read from the same traversal that judges providers, so the two can never disagree about what is
   * mounted. Nothing spliced: another package's internals are its business, and this app not using
   * one of them says nothing about the package.
   */
  function deadOnes(): UnreachableIssue[] {
    // No root, no verdict: in a library everything is unreachable by definition.
    if (!hasOwnRoot()) return [];
    /**
     * This project's OWN declarations, and nothing else.
     *
     * These apps compile their dependencies from source, so `components` holds core's and the
     * router's classes too — and an app not using one of core's hooks says nothing about core.
     * Measured before the filter: the playground reported `Provider` from
     * `@ramonda/core/src/base/Context.ts` as dead.
     */
    // Everything a reached node USES is reached too, and `closeOverHooks` has already said so — for
    // this question and every other one, with the arrivals carried along. It used to be closed here,
    // which widened the SHARED set for one rule and misled the next: see that function.

    const home = owner(projectRoot);
    const ours = home ? `${home.name}/` : undefined;
    const found: UnreachableIssue[] = [];
    for (const node of [...components.values(), ...helpers.values()]) {
      if (reached.has(node) || node.exported) continue;
      if (ours !== undefined && !node.id.startsWith(ours)) continue;
      found.push({ name: node.name, kind: node.kind, file: node.file, line: node.line, column: node.column });
    }
    return found.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
  }

  /** What components read through their hooks, each once, with the first path it was met on. */
  const readThroughHooks = new Map<string, { contextId: string; issue: ContextIssue }>();

  /**
   * A context a component reads through a hook, when nothing the app mounts publishes it: a `Query` with no
   * `QueryClientProvider` anywhere.
   *
   * Asked of the whole app and not of the path. A path puts a page beside its wrapper rather than below it
   * wherever the two are not written one inside the other — `<Providers>{this.page()}</Providers>`, an outlet in
   * a wrapper's children, a factory call — and three reviews in a row found another such shape reported in
   * correct code. A provider in the wrong place is what this leaves to the page's own error.
   *
   * Quiet altogether when something mounted could not be read whole, since the provider may be there.
   */
  function providedNowhere(): ContextIssue[] {
    const published = new Set<string>();
    // A set grows while it is walked. A base class's `render()` is its subclass's, and mounts for it.
    const mounted = new Set(reached);
    for (const node of mounted) {
      if (node.opaque || node.unread) return [];
      for (const id of node.provides) published.add(id);
      for (const used of node.uses) mounted.add(used);
      if (node.base) mounted.add(node.base);
      for (const site of node.mounts) mounted.add(site.target);
    }
    const found: ContextIssue[] = [];
    for (const { contextId, issue } of readThroughHooks.values()) {
      const declared = contexts.get(contextId);
      if (declared !== undefined && !declared.optional && !published.has(contextId)) found.push(issue);
    }
    return found;
  }

  function walk(): ContextIssue[] {
    const issues: ContextIssue[] = [];
    const seen = new Set<string>();
    const seenSeconds = new Set<string>();
    /** Each arrangement walked, with the shortest path it was reached by — see `visit`. */
    const walked = new Map<string, number>();

    for (const root of rootMounts) {
      visit(root.target, new Set(), [], new Set(), new Map(), true, undefined);
    }

    return issues;

    /**
     * `bound` is what the SITE that mounted this node handed to its slots.
     *
     * It travels with the path rather than living on the class, because `<Slot view={Reader} />`
     * in one place and `<Slot view={Writer} />` in another are two arrangements: merged onto
     * `Slot`, each would be reachable from the other and a provider above one would appear to
     * cover the other.
     */
    function visit(
      node: ComponentNode,
      provided: Set<string>,
      path: string[],
      onPath: Set<string>,
      bound: Map<string, ComponentNode[]>,
      /**
       * Whether a context verdict may be produced here — false once an OPAQUE node is above.
       *
       * Two questions used to share one early return, and they are not the same question. What a
       * component PROVIDES is unknowable below an opaque one, so no consumer under it can be
       * judged. What it MOUNTS is written in its body and perfectly visible. Stopping the descent
       * answered the first and broke the second: everything below was unreached, and the
       * dead-declaration rule read that as "nothing mounts this" while the tag sat one line above
       * it in the same file.
       */
      judging = true,
      /**
       * The route whose params are published above this node, which is what `params(pattern)` reads.
       *
       * Three states, and the middle one is the whole reason it is not a boolean:
       *
       * - `undefined` — no outlet above. `params(pattern)` throws here.
       * - `null` — an outlet is above, and its key is not readable (a table built in a loop). Under
       *   a route, but which one is unknown, so nothing may be said about the NAMES.
       * - a pattern — known, and its `:names` are what a read may ask for.
       *
       * It travels with the PATH for the same reason `bound` does: a component rendered both beside
       * the outlet and inside a routed page arrives twice, in two arrangements, and it is right on
       * one of them. Merged onto the class, the two would be one answer and the wrong one either
       * way.
       *
       * A nested outlet REPLACES it rather than adding to it, which mirrors the runtime: each outlet
       * publishes only the params it matched, so an inner page reads the inner pattern and the outer
       * one is not there to be read.
       */
      underRoute: string | null | undefined = undefined,
    ): void {
      /**
       * Keyed on the node AND what is bound to its slots, because those are different arrangements.
       *
       * Keyed on the node alone, a component that mounts itself with another component in a slot —
       * a tree renderer — was cut on the second arrival, and the second arrangement's subtree was
       * never judged. The depth cap is the backstop: a binding that grows on every turn would
       * otherwise make each arrival a new key.
       */
      const key = `${node.id}|${[...bound]
        .map(([slot, targets]) => `${slot}=${targets.map((t) => t.id).join(",")}`)
        .sort()
        .join(";")}`;
      if (onPath.has(key) || path.length > PATH_LIMIT) return;
      /**
       * Once per ARRANGEMENT, not once per path. Everything below depends on the arrangement — the
       * node and its binding, what is provided above, whether it may judge, the route above — and on
       * nothing else about how it was reached: every verdict is deduped and keeps its FIRST path. So
       * an arrangement already walked has nothing new to say, unless it was walked deeper, where the
       * depth cap may have cut it short.
       *
       * Found measuring the MCP server's check: every path was walked, `apps/docs` (368 components)
       * took 9.5 s, 6.2 of them here, and a ladder of 22 rungs — 2^22 paths — took 6 s.
       */
      const arrangement = `${key}#${[...provided].sort().join(",")}#${judging}#${underRoute === undefined ? "-" : underRoute === null ? "?" : `=${underRoute}`}`;
      const walkedAt = walked.get(arrangement);
      if (walkedAt !== undefined && walkedAt <= path.length) return;
      walked.set(arrangement, path.length);
      arrangementsVisited++;
      reached.add(node);
      /**
       * EVERY arrival is recorded, `undefined` included — an arrival with no outlet above is an
       * arrangement like any other, and the runtime throws on it.
       *
       * Recording only the routed ones made the two faults disagree: a component mounted under two
       * routes that disagree about a param was reported, while the same component mounted under one
       * route AND beside the outlet was silent — although the second arrangement throws just as
       * surely. Found reviewing this branch, on `Badge` in its own fixture, which pinned the miss as
       * correct.
       */
      const already = routesAbove.get(node);
      if (already) already.add(underRoute);
      else routesAbove.set(node, new Set([underRoute]));

      const here = new Set(provided);
      const nextPath = [...path, node.name];
      if (!pathTo.has(node)) pathTo.set(node, nextPath);
      for (const id of node.provides) {
        /**
         * Already provided ABOVE, and its author says two conflict.
         *
         * Checked before this node's own are added, so `provided` is strictly the ancestry. Deduped
         * per context and component: one class mounted on ten paths is one fault to fix.
         */
        if (judging && provided.has(id) && contexts.get(id)?.single === true && !seenSeconds.has(`${id}@${node.id}`)) {
          seenSeconds.add(`${id}@${node.id}`);
          secondProviders.push({
            context: contexts.get(id)?.label ?? "context",
            provider: node.name,
            path: nextPath,
            file: node.file,
            line: node.line,
            column: node.column,
          });
        }
        here.add(id);
      }

      for (const [contextId, where] of node.throughHooks ?? []) {
        const key = `${contextId}@${node.id}`;
        if (readThroughHooks.has(key)) continue;
        readThroughHooks.set(key, {
          contextId,
          issue: {
            context: contexts.get(contextId)?.label ?? "context",
            consumer: node.name,
            file: node.file,
            line: where.line,
            column: where.column,
            path: nextPath,
          },
        });
      }

      for (const [contextId, where] of node.consumes) {
        if (!judging || here.has(contextId)) continue;
        // Asked here and not where a package is read in: the package that declares it may come later.
        if (contexts.get(contextId)?.optional) continue;
        const key = `${contextId}@${node.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        issues.push({
          context: contexts.get(contextId)?.label ?? "context",
          consumer: node.name,
          file: node.file,
          line: where.line,
          column: where.column,
          path: nextPath,
        });
      }

      // An opaque class may provide anything, so nothing below it can be judged — but it is still
      // walked, because what it mounts is written in its body.
      const judgeBelow = judging && !node.opaque;

      const nextOnPath = new Set(onPath).add(key);
      // Everything an outlet SITE mounts is a matched route's view, so the params it publishes are
      // above all of it. The site is the node to ask, not the `RouteOutlet` class: two outlets in
      // one app are two arrangements, which is why each gets a node of its own.
      const anOutlet = outletSiteNodes.has(node);
      for (const site of node.mounts) {
        // `?? null` is the middle state: an outlet mounts this, and its key was not readable.
        const routedBelow = anOutlet ? (site.route ?? null) : underRoute;
        visit(site.target, here, nextPath, nextOnPath, site.binds, judgeBelow, routedBelow);
      }
      // A tag naming a prop mounts whatever this caller handed over. With nothing bound the hole
      // stays a hole: the analyzer says nothing rather than guessing, which is what makes a report
      // here safe to fail a build on.
      for (const hole of node.slotHoles) {
        for (const filled of bound.get(hole.slot) ?? [])
          visit(filled, here, nextPath, nextOnPath, new Map(), judgeBelow, underRoute);
      }
    }
  }

  /** In this order: the walk fills what every later verdict reads. */
  function judge() {
    const issues = walk();
    closeOverHooks();
    issues.push(...providedNowhere());
    return {
      issues,
      unreachable: deadOnes(),
      unreachableRoutes: strandedRoutes(),
      renderCycles: endlessRings(),
      paramsOffRoute: readsOffTheRoute(),
      keysOffRoute: keysOffTheRoute(),
      linksToConditionalRoutes: linksOffTheirCondition(),
      secondProviders,
    };
  }

  return { judge, hasOwnRoot };
}
