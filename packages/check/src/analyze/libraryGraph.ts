import type { InstalledPackages } from "../installed";
import type { NodeMarkup } from "../graph";
import type { ReadMarkup } from "../rules/markup";
import type { NodeFirstRender, SureRead, ComponentGraph, GraphNode, Where, GraphEdge } from "../graph";
import { externals, packageIn, readsReached } from "../installed";
import { readsInTheFirstRender } from "../rules/browser-read-in-the-first-render";
import ts from "typescript";
import { installedUnder, givenOut, classNamed } from "../rules/first-render";
import { AS_MARKUP } from "../rules/shown-value";
import { packageRootOf, packageOf } from "../fragment";
import type { ComponentNode, ContextFact } from "./types";
import { createHash } from "node:crypto";
import { describedFile } from "./shapes";
import type { Resolver } from "../rules/rule";

/**
 * The same declaration, emitted once.
 *
 * A node can reach the list down more than one path — `@ramonda/router`'s `Link` arrives both as a
 * class this project compiles and as a node its own fragment declares — and the two are different
 * OBJECTS, so the identity check that skips spliced nodes does not catch them. Measured on this
 * repository's documentation app: 168 nodes of which 166 are distinct, `Link` and `Navigator`
 * twice each, byte for byte identical.
 *
 * It matters beyond a tidy file. `--diff` compares graphs BY ID, so one of the pair is invisible to
 * it; anything that reads the graph into a map by id silently keeps one and drops the other, which
 * is how this was found at all — a viewer drew 166 boxes and reported 168.
 *
 * Keyed by id AND position, which is what makes this safe: two nodes that genuinely COLLIDE are two
 * different declarations and have different positions, so they both survive. That case is
 * deliberate — the graph reports it — and deduplicating by id alone would delete the very node the
 * report is about.
 */
function oneEach(nodes: GraphNode[]): GraphNode[] {
  const seen = new Set<string>();
  return nodes.filter((node) => {
    const key = `${node.id}\u0000${node.at}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Everything collected, as the published format.
 */
export function libraryGraph({
  resolver,
  nodeOfClass,
  whereOf,
  pathOf,
  packages,
  sources,
  checker,
  splicedNodes,
  components,
  contexts,
  helpers,
  outletSites,
  rootNodes,
  owner,
  projectRoot,
  hasOwnRoot,
  markup,
  edges,
}: {
  resolver: Resolver;
  nodeOfClass: Map<ts.ClassDeclaration, ComponentNode>;
  whereOf: (node: ts.Node) => Where;
  pathOf: (file: string) => string;
  packages: InstalledPackages;
  sources: ts.SourceFile[];
  checker: ts.TypeChecker;
  splicedNodes: ComponentNode[];
  components: Map<ts.Symbol, ComponentNode>;
  contexts: Map<string, ContextFact>;
  helpers: Map<ts.Symbol, ComponentNode>;
  outletSites: Map<string, ComponentNode>;
  rootNodes: GraphNode[];
  owner: (from: string) => { name: string; root: string } | undefined;
  projectRoot: string;
  hasOwnRoot: () => boolean;
  markup: { ofTag: ReadMarkup; ofClass(cls: ts.ClassDeclaration): NodeMarkup | undefined };
  edges: GraphEdge[];
}) {
  /**
   * `GraphNode.firstRender` for the classes a graph is of, by id. Of a library alone: an app is told of its
   * own reads where they stand, and nobody splices it.
   *
   * What it builds of a package it does not depend on is bundled into it, so no app has that package to ask:
   * its reads are this one's own, and what it builds is built here. One that a dependency hands on from a
   * third package is taken for bundled too: what it reads is right when this is built, and stays as it was
   * then until this package is built again.
   */
  function firstRenders(owned: (id: string) => boolean, home: { name: string; root: string } | undefined) {
    const first = resolver.firstRender();
    const facts = new Map<string, NodeFirstRender>();
    const outside = home === undefined ? undefined : externals(home.root);
    const isBundled = (id: string): boolean =>
      home !== undefined && !owned(id) && outside?.has(packageIn(id)) === false;

    for (const [cls, { id }] of nodeOfClass) {
      if (!owned(id)) continue;
      const reads = new Map<string, SureRead>();
      const add = ({ read, absent, at }: SureRead): void => void reads.set(`${at} ${read}`, { read, absent, at });
      const builds = new Set<string>();
      const unjudged = new Set<string>();
      const inside = new Set([cls]);
      for (const one of inside) {
        for (const { node, read, absent } of readsInTheFirstRender(one, resolver, new Set())) {
          add({ read, absent, at: whereOf(node) });
        }
        const { classes, installed } = first.builtBy(one);
        for (const built of classes) {
          // One installed as source and with no graph has no node here either.
          const id = nodeOfClass.get(built)?.id ?? `${pathOf(built.getSourceFile().fileName)}#${built.name?.text}`;
          if (!isBundled(id)) builds.add(id);
          else {
            inside.add(built);
            // Its bases and helpers are installed too, and no walk goes into those.
            if (built.getSourceFile().fileName.includes("/node_modules/")) unjudged.add(packageIn(id));
          }
        }
        for (const built of new Set(installed.values())) {
          if (!isBundled(built.node.id)) {
            builds.add(built.node.id);
            continue;
          }
          const reached = readsReached(built, packages.withId);
          reached.reads.forEach(add);
          for (const name of reached.unjudged) unjudged.add(name);
        }
      }
      facts.set(id, {
        ...(reads.size > 0 ? { reads: [...reads.values()] } : {}),
        ...(builds.size > 0 ? { builds: [...builds].sort() } : {}),
        ...(unjudged.size > 0 ? { unjudged: [...unjudged].sort() } : {}),
        ...(first.showsChildren(cls) ? { showsChildren: true as const } : {}),
        ...surelyCalled(cls),
      });
    }
    return facts;
  }

  /** The props the first render of this class surely calls, and the ones whose answer it shows. */
  function surelyCalled(cls: ts.ClassDeclaration): Pick<NodeFirstRender, "calls" | "showsAnswerOf" | "placesAnswerOf"> {
    const under = installedUnder(cls, resolver)?.node.firstRender;
    if (under !== undefined) {
      const { calls, showsAnswerOf, placesAnswerOf } = under;
      return {
        ...(calls && { calls }),
        ...(showsAnswerOf && { showsAnswerOf }),
        ...(placesAnswerOf && { placesAnswerOf }),
      };
    }
    const shown = resolver.firstRender().shownIn(cls);
    const calls = shown.propsRead().filter((prop) => shown.callsProp(prop, false));
    const answers = calls.filter((prop) => shown.showsAnswerOf(prop, []));
    const placed = answers.filter((prop) => shown.showsAnswerOf(prop, AS_MARKUP));
    return {
      ...(calls.length > 0 ? { calls } : {}),
      ...(answers.length > 0 ? { showsAnswerOf: answers } : {}),
      ...(placed.length > 0 ? { placesAnswerOf: placed } : {}),
    };
  }

  /**
   * The exported constants that are a class under another type: see `GraphNode.givenAs`. By the name each is written
   * under, as the declarations keep it. A name that stands for something else in another file is left out, as an
   * app has only the name to go by.
   */
  function namesGivenOut(home: { name: string } | undefined): Map<ts.ClassDeclaration, string[]> {
    const holders = new Map<string, Set<ts.Node>>();
    const constants = new Set<string>();
    for (const file of sources) {
      // Another package compiled from source has names of its own.
      const root = packageRootOf(file.fileName);
      if (home !== undefined && root !== undefined && packageOf(root).name !== home.name) continue;
      const module = checker.getSymbolAtLocation(file);
      if (module === undefined) continue;
      for (const one of checker.getExportsOfModule(module)) {
        const symbol = one.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(one) : one;
        const declared = symbol.valueDeclaration;
        if (declared === undefined || declared.getSourceFile().isDeclarationFile) continue;
        const name = givenOut(declared);
        const holds = (name === undefined ? undefined : classNamed(name, resolver)) ?? declared;
        if (holds !== declared) constants.add(symbol.name);
        holders.set(symbol.name, (holders.get(symbol.name) ?? new Set()).add(holds));
      }
    }
    const found = new Map<ts.ClassDeclaration, string[]>();
    for (const [name, [held, another]] of [...holders].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (held === undefined || another !== undefined || !ts.isClassDeclaration(held)) continue;
      if (!constants.has(name)) continue;
      found.set(held, [...(found.get(held) ?? []), name]);
    }
    return found;
  }

  /**
   * Everything collected above, as the published format.
   *
   * A projection rather than a second walk: the issues and the graph are two readings of one pass,
   * so they cannot drift apart.
   */
  function buildGraph(): ComponentGraph {
    const nodes: GraphNode[] = [];
    /**
     * The nodes an installed package's fragment brought in, which the loop below must NOT emit.
     *
     * They reach `components` legitimately: a kit destructured out of a factory —
     * `const { Router, Link } = createRouter(routes)` — binds each member to a local symbol, and that
     * symbol is how the walk resolves `<Link />`. So the same object is in both collections, and it
     * used to be emitted twice, under one id, with two different places.
     *
     * The second place was also WRONG, and wrong in a way that moved: a fragment's `at` is already
     * relative to ITS package, so `pathOf` climbed from `src/…` looking for a `package.json`,
     * `ts.sys.fileExists` resolved that against the process's CWD, and the answer became whichever
     * package the CLI happened to be started in — measured, `@acme/kit`'s file was attributed to
     * `@ramonda/check` from one directory, to `ramonda-monorepo` from another. Identity by OBJECT
     * rather than by id: two different nodes may share an id in a graph that reports the collision,
     * and skipping by id there would drop a node the report is about.
     */
    const fromFragment = new Set<ComponentNode>(splicedNodes);
    for (const node of components.values()) {
      if (fromFragment.has(node)) continue;
      nodes.push({
        id: node.id,
        kind: node.kind,
        name: node.name,
        at: `${pathOf(node.file)}:${node.line}:${node.column}`,
        ...(node.exported ? { exported: true } : {}),
        ...(node.opaque ? { opaque: true } : {}),
        ...(readWhole(node) ? { whole: true } : {}),
        ...(node.slots.length > 0 ? { slots: node.slots } : {}),
        ...((node.stableProps?.length ?? 0) > 0 ? { stableProps: node.stableProps } : {}),
      });
    }
    for (const fact of contexts.values()) {
      nodes.push({
        id: fact.graphId,
        kind: "context",
        name: fact.provider,
        at: fact.at,
        label: fact.label,
        provider: fact.provider,
        consumer: fact.consumer,
        optional: fact.optional,
        ...(fact.single ? { single: true } : {}),
      });
    }
    for (const node of [...helpers.values(), ...outletSites.values()]) {
      nodes.push({
        id: node.id,
        kind: node.kind,
        name: node.name,
        at: `${pathOf(node.file)}:${node.line}:${node.column}`,
        ...(node.exported ? { exported: true } : {}),
        ...(readWhole(node) ? { whole: true } : {}),
      });
    }
    for (const node of splicedNodes) {
      nodes.push({
        id: node.id,
        kind: node.kind,
        name: node.name,
        at: `${node.file}:${node.line}:${node.column}`,
        ...(node.exported ? { exported: true } : {}),
        // `opaque` was spread by the `components` loop only, and de-duplicating made THIS the sole
        // emitter for a spliced node — so an opaque one was published as transparent. It can become
        // opaque here too, through the propagation whose `carriers` list includes `splicedNodes`.
        ...(node.opaque ? { opaque: true } : {}),
        ...(readWhole(node) ? { whole: true } : {}),
        ...(node.slots.length > 0 ? { slots: node.slots } : {}),
        ...((node.stableProps?.length ?? 0) > 0 ? { stableProps: node.stableProps } : {}),
      });
    }
    nodes.push(...rootNodes);

    const hash = createHash("sha256");
    // Ordered by code unit, not by `localeCompare`: collation depends on the machine's locale and
    // ICU build, so the same sources could hash and diff differently on two machines.
    for (const file of [...sources].sort((a, b) => (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0))) {
      hash.update(pathOf(file.fileName));
      hash.update(file.text);
    }

    // The package the project SITS IN, so it matches the prefix every id carries. A fixture with
    // no package.json of its own belongs to the package above it, and saying otherwise would give
    // the graph two names for one thing.
    const home = owner(projectRoot);
    /**
     * A root that names a component, not merely a call to `bootstrap`.
     *
     * `@ramonda/testing-library` calls `bootstrap` on a vnode it was handed — that is its whole
     * job — and a call whose argument nothing can name starts no tree. Counting it made every
     * package that maps testing-library in its tsconfig come out as an app.
     */
    const scope = hasOwnRoot() ? "app" : "library";
    const ownedBy = home ? `${home.name}/` : undefined;
    /**
     * A library describes ITSELF.
     *
     * These packages compile their dependencies from source, so an unpruned fragment for
     * `@ramonda/router` carried `@ramonda/core`'s classes as well — the same nodes core's own
     * fragment declares, under the same ids. An app splices one fragment per package and gets each
     * one once; an edge that points into another package still resolves, because the id is the
     * same on both sides.
     */
    const owned = (id: string): boolean => scope === "app" || ownedBy === undefined || id.startsWith(ownedBy);

    if (scope === "library") {
      const facts = firstRenders(owned, home);
      for (const node of nodes) {
        const firstRender = facts.get(node.id);
        if (firstRender !== undefined) node.firstRender = firstRender;
      }
      const given = namesGivenOut(home);
      const byId = new Map(nodes.map((one) => [one.id, one]));
      for (const [cls, { id }] of nodeOfClass) {
        const node = byId.get(id);
        if (node === undefined || !owned(id)) continue;
        const said = markup.ofClass(cls);
        if (said !== undefined) node.markup = said;
        const calls = installedUnder(cls, resolver)?.node.calls ?? resolver.functionProps().calledBy(cls);
        if (calls.length > 0) node.calls = calls;
        const names = given.get(cls);
        if (names !== undefined) node.givenAs = names;
      }
    }

    return {
      schema: 1,
      // A library has no root, so "unreachable" and "no provider above" cannot be decided in it at
      // all — its graph is a fragment for an app to splice in, not a verdict.
      scope,
      package: home ? { name: home.name, version: packageOf(home.root).version } : packageOf(projectRoot),
      hash: `sha256:${hash.digest("hex")}`,
      ...(scope === "library" && home ? describedFile(home.root) : {}),
      nodes: oneEach(nodes.filter((n) => owned(n.id))).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      // Sorted so two runs over the same sources produce the same bytes, and a diff between two
      // commits is the change rather than the traversal order.
      edges: edges
        .filter((e) => owned(e.from))
        .sort((a, b) => {
          const left = `${a.from}${a.at}${a.to ?? ""}`;
          const right = `${b.from}${b.at}${b.to ?? ""}`;
          return left < right ? -1 : left > right ? 1 : 0;
        }),
    };
  }

  return buildGraph();
}

/** Whether the edges a graph lists are all that this publishes or mounts. What a base class does is not among them. */
function readWhole(node: ComponentNode): boolean {
  const { base } = node;
  if (node.opaque || node.unread) return false;
  return base === undefined || (base.provides.size === 0 && base.mounts.length === 0 && readWhole(base));
}
