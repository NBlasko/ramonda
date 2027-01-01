import type { InstalledPackages } from "../installed";
import type { SplicedPackage, ComponentNode, ContextFact } from "./types";
import ts from "typescript";
import { packageRootOf, packageOf } from "../fragment";
import { declaredName, isTopLevelVariable, type Installed, type ReachedRead, readsReached } from "../installed";
import { splitWhere } from "./shapes";
import type { GraphEdge } from "../graph";

/**
 * Brings the graph an installed package ships into the app's.
 */
export function splicer({
  packages,
  notes,
  contexts,
  edges,
  components,
  helpers,
  outletSites,
}: {
  packages: InstalledPackages;
  notes: string[];
  contexts: Map<string, ContextFact>;
  edges: GraphEdge[];
  components: Map<ts.Symbol, ComponentNode>;
  helpers: Map<ts.Symbol, ComponentNode>;
  outletSites: Map<string, ComponentNode>;
}) {
  /** The packages a note has been written about — see `readsOfInstalled`. */
  const unjudgedPackages = new Set<string>();

  /** Package root → what its fragment contributed, or `null` for one that has none. */
  const splicedPackages = new Map<string, SplicedPackage | null>();

  /** Components and hooks a fragment brought in, which have no declaration to walk. */
  const splicedNodes: ComponentNode[] = [];

  /**
   * The fragment of the package a symbol was declared in, spliced in on first sight.
   *
   * A package compiled from source contributes its own classes and needs none of this. A package
   * INSTALLED contributes a `.d.ts` and nothing else — `analyze` drops declaration files, which is
   * why a package's composition used to vanish at its boundary. That is the hole a fragment closes.
   */
  function splicedFor(symbol: ts.Symbol): SplicedPackage | undefined {
    const file = symbol.declarations?.[0]?.getSourceFile();
    if (!file) return undefined;
    if (!file.isDeclarationFile && !file.fileName.includes("node_modules")) return undefined;
    const root = packageRootOf(file.fileName);
    return root === undefined ? undefined : splice(root);
  }

  /** The component or hook of an installed package that this names, by its class or by a constant that is it. */
  function splicedComponent(symbol: ts.Symbol): ComponentNode | undefined {
    const spliced = splicedFor(symbol);
    const name = declaredName(symbol);
    const cls = spliced?.components.get(name);
    return cls ?? (symbol.declarations?.some(isTopLevelVariable) ? spliced?.givenOut.get(name) : undefined);
  }

  /**
   * What `installed` surely reads, and a note once for each package whose graph does not say: an app told
   * nothing would take that for an answer.
   */
  function readsOfInstalled(installed: Installed): readonly ReachedRead[] {
    const { reads, unjudged } = readsReached(installed, packages.withId);
    for (const name of unjudged) {
      if (unjudgedPackages.has(name)) continue;
      unjudgedPackages.add(name);
      notes.push(
        `whether a server may render what this app shows of ${name} is not known — ` +
          `that package's graph is missing, was written by an older ramonda-check, or does not have it`,
      );
    }
    return reads;
  }

  function splice(root: string): SplicedPackage | undefined {
    const already = splicedPackages.get(root);
    if (already !== undefined) return already ?? undefined;

    const name = packageOf(root).name;
    const fragment = packages.at(root);
    if (!fragment) {
      splicedPackages.set(root, null);
      return undefined;
    }

    // Two packages that use each other: the second time round there is nothing to add.
    splicedPackages.set(root, null);

    const here: SplicedPackage = {
      components: new Map(),
      givenOut: new Map(),
      contexts: new Map(),
      internals: new Map(),
    };
    const byId = new Map<string, ComponentNode>();
    const ambiguous = new Set<string>();
    /**
     * Kept apart from `ambiguous` because the two are different namespaces: a package may well
     * export a `Panel` and declare another one privately, and neither should make the other
     * unanswerable.
     */
    const ambiguousInternals = new Set<string>();

    for (const node of fragment.graph.nodes) {
      if (node.kind === "component" || node.kind === "hook" || node.kind === "helper") {
        const at = splitWhere(node.at);
        const made: ComponentNode = {
          id: node.id,
          // A helper carries a package's composition as much as a component does: drop it and a
          // consumer reached only through `function row() { return <Cell /> }` inside an installed
          // package is invisible, which is the silence fragments exist to remove.
          kind: node.kind,
          name: node.name ?? node.id,
          // The path INSIDE the package, which is what the fragment carries. The source is not
          // installed, so this names a place rather than opening one — and it is still the only
          // honest thing to print: the fault is in that file, in that package.
          file: at.file,
          line: at.line,
          column: at.column,
          provides: new Set(),
          consumes: new Map(),
          mounts: [],
          slotHoles: [],
          slots: node.slots ?? [],
          stableProps: node.stableProps ?? [],
          exported: node.exported === true,
          uses: new Set(),
          // Where the package stopped, this run stops too.
          opaque: node.opaque === true,
          // Said by the package, and not assumed: a graph an older ramonda-check wrote does not know that a
          // base class publishes something.
          unread: node.kind !== "helper" && node.whole !== true,
          usesChildren: true,
        };
        byId.set(node.id, made);
        splicedNodes.push(made);
        if (made.exported) {
          // Keyed by the NAME an app imports, which is the only handle it has. Two exported
          // classes with one name is the merge this branch removed everywhere else, so it is
          // refused rather than resolved to whichever came last.
          if (here.components.has(made.name)) {
            notes.push(`${name}'s graph declares more than one exported \`${made.name}\`, so neither is spliced`);
            here.components.delete(made.name);
            ambiguous.add(made.name);
          } else if (!ambiguous.has(made.name)) here.components.set(made.name, made);
        } else if (here.internals.has(made.name)) {
          // Refused for the same reason the exported branch above refuses: a kit member bound to
          // whichever class came first puts every edge below it under an arbitrary component, and a
          // wrong answer is worse than a missing one. The tag then reports as the hole it is.
          //
          // No note, unlike the exported branch. Internal names collide often — this repository's
          // documentation app declares `class Page` seventy-five times — and almost none of them is
          // ever reached by a factory's destructured key. A note per collision would bury the runs
          // where it matters; the unresolved edge says it at the one place it does.
          here.internals.delete(made.name);
          ambiguousInternals.add(made.name);
        } else if (!ambiguousInternals.has(made.name)) {
          here.internals.set(made.name, made);
        }
      } else if (node.kind === "context") {
        const fact: ContextFact = {
          id: node.id,
          graphId: node.id,
          at: node.at,
          provider: node.provider,
          consumer: node.consumer,
          label: node.label ?? node.name ?? "context",
          optional: node.optional === true,
          single: node.single === true,
        };
        contexts.set(fact.id, fact);
        if (node.provider) here.contexts.set(node.provider, { fact, half: "provides" });
        if (node.consumer) here.contexts.set(node.consumer, { fact, half: "consumes" });
      }
    }

    // A name that two classes are given out under is neither.
    const given = fragment.graph.nodes.flatMap((node) => (node.givenAs ?? []).map((name) => ({ name, id: node.id })));
    for (const { name, id } of given) {
      const made = byId.get(id);
      const isOnly = given.filter((one) => one.name === name).length === 1;
      if (made !== undefined && isOnly) here.givenOut.set(name, made);
    }

    for (const each of fragment.graph.edges) {
      const from = byId.get(each.from);
      if (!from) continue;
      const target = each.to === undefined ? undefined : byId.get(each.to);
      if (each.kind === "renders" && target) {
        const binds = new Map<string, ComponentNode[]>();
        for (const bound of each.binds ?? []) {
          const to = byId.get(bound.to);
          if (!to) continue;
          const already2 = binds.get(bound.slot);
          if (already2) already2.push(to);
          else binds.set(bound.slot, [to]);
        }
        from.mounts.push({ target, binds, always: each.always === true });
      } else if (each.kind === "provides" && each.to) {
        from.provides.add(each.to);
      } else if (each.kind === "consumes" && each.to) {
        const at = splitWhere(each.at);
        if (!from.consumes.has(each.to)) from.consumes.set(each.to, { line: at.line, column: at.column });
      } else if (each.kind === "uses" && target) {
        from.uses.add(target);
      } else if (each.kind === "uses" && each.to) {
        // Another package's hook: known when that package is installed with a graph.
        const there = packages.withId(each.to, root);
        const across = there && splice(there.root);
        const hook = across?.components.get(there?.node.name ?? "");
        if (hook) from.uses.add(hook);
        else from.unread = true;
      } else if (each.kind === "calls" && target) {
        from.mounts.push({ target, binds: new Map(), always: each.always === true });
      } else if (each.kind === "unresolved" && each.via === "slot" && each.slot) {
        from.slotHoles.push({ slot: each.slot });
      }
      /**
       * Carried into the app's graph as written, so a report can name the real path THROUGH the
       * package rather than stopping at its surface — unless it names a node nothing declares.
       *
       * A fragment is pruned to its own package, so an edge may point at another package's node;
       * if that package's fragment is not here, copying the edge would leave the emitted file with
       * a `to` that matches no node, which a reader has to treat as corrupt. Kept as a hole
       * instead, with the reason, which is the fact rather than the reference.
       */
      if (each.to !== undefined && !byId.has(each.to) && !declaredElsewhere(each.to)) {
        edges.push({
          from: each.from,
          kind: "unresolved",
          via: each.via,
          at: each.at,
          why: `\`${each.to}\` is declared by a package whose graph this run does not have`,
        });
      } else {
        edges.push(each);
      }
    }

    // A context a fragment declares OPTIONAL is one the walk must not report, and the walk reads
    // `consumes` — which the loop above fills regardless. Drop those, as the local pass does.
    for (const node of byId.values()) {
      for (const contextId of [...node.consumes.keys()]) {
        if (contexts.get(contextId)?.optional) node.consumes.delete(contextId);
      }
    }

    splicedPackages.set(root, here);
    return here;
  }

  /**
   * Whether some other source in this run declares that node — a package compiled from source, or
   * a fragment already spliced. Asked only to decide whether an edge's target can be named.
   */
  function declaredElsewhere(id: string): boolean {
    for (const node of components.values()) if (node.id === id) return true;
    for (const node of splicedNodes) if (node.id === id) return true;
    for (const helper of helpers.values()) if (helper.id === id) return true;
    for (const site of outletSites.values()) if (site.id === id) return true;
    return contexts.has(id);
  }

  return { readsOfInstalled, splicedComponent, splicedFor, splicedNodes };
}
