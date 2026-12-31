import type { GraphEdge, Where } from "../graph";
import ts from "typescript";
import type { ComponentNode, UnresolvedIssue, AnnotatedSite } from "./types";
import { alwaysRuns } from "./shapes";
import { positionOf } from "../syntax";

/**
 * Records every edge as it is found, the ones that come to nothing too.
 */
export function edgeWriter({
  edges,
  whereOf,
  slotFromParameter,
  readDirective,
  directiveAt,
  unresolved,
  annotated,
}: {
  edges: GraphEdge[];
  whereOf: (node: ts.Node) => Where;
  slotFromParameter: (node: ts.Node | undefined) => string | undefined;
  readDirective: (site: ts.Node, what: string) => void;
  directiveAt: (site: ts.Node) => string | undefined;
  unresolved: UnresolvedIssue[];
  annotated: AnnotatedSite[];
}) {
  const edge = (
    from: string,
    to: string,
    kind: GraphEdge["kind"],
    via: GraphEdge["via"],
    site: ts.Node,
    binds?: Map<string, ComponentNode[]>,
  ): void => {
    const flat =
      binds && binds.size > 0
        ? [...binds].flatMap(([slot, targets]) => targets.map((t) => ({ slot, to: t.id })))
        : undefined;
    edges.push({
      from,
      to,
      kind,
      via,
      at: whereOf(site),
      ...(flat ? { binds: flat } : {}),
      ...(alwaysRuns(site) ? { always: true } : {}),
    });
  };

  /** Records a mount both ways: as an edge for the format, and as a SITE for the walk. */
  const mount = (
    owner: ComponentNode,
    target: ComponentNode,
    via: GraphEdge["via"],
    site: ts.Node,
    binds: Map<string, ComponentNode[]> = new Map(),
    kind: GraphEdge["kind"] = "renders",
    route?: string,
  ): void => {
    owner.mounts.push({ target, binds, always: alwaysRuns(site), ...(route === undefined ? {} : { route }) });
    edge(owner.id, target.id, kind, via, site, binds);
  };

  const unresolvedEdge = (
    from: string,
    via: GraphEdge["via"],
    site: ts.Node,
    why: string,
    /** What the site NAMED, when there is a name to read — see `slotFromParameter`. */
    named?: ts.Node,
  ): void => {
    // A value handed in by the caller is a slot, whether it arrived as a prop or as a parameter.
    const fromParameter = slotFromParameter(named);
    if (fromParameter !== undefined) {
      edges.push({ from, kind: "unresolved", via: "parameter", at: whereOf(site), slot: fromParameter, why });
      readDirective(site, "parameter");
      return;
    }
    edges.push({ from, kind: "unresolved", via, at: whereOf(site), why });

    const pos = positionOf(site);
    const written = directiveAt(site);
    if (written !== undefined) {
      if (written === "") {
        unresolved.push({
          what: via,
          why: "a `ramonda-check-ignore` with no reason after it is a silence, not a record",
          fix: `// ramonda-check-ignore why this cannot be resolved`,
          ...pos,
        });
      } else {
        annotated.push({ what: via, reason: written, ...pos });
      }
      return;
    }
    unresolved.push({ what: via, why, fix: fixFor(via), ...pos });
  };

  /**
   * What to write instead, as CODE.
   *
   * Most of the code this reports on will be written by an agent, and an agent acts on a patch far
   * more reliably than on advice. Each is the shape that IS resolvable, with the escape hatch as the
   * last line — because sometimes the honest answer is that the author knows something the resolver
   * cannot.
   */
  function fixFor(via: GraphEdge["via"]): string {
    const record = `// ramonda-check-ignore <why this cannot be resolved>`;
    switch (via) {
      case "tag":
      case "children":
        return `import { TheComponent } from "./the-module";\n<TheComponent />\n${record}`;
      case "lazy":
        return `lazy={() => import("./the-module")} namedExport="TheComponent"\n${record}`;
      case "factory":
        return `__h(TheComponent, props)\n// or, from a map written as a literal:\n__h(REGISTRY[key], props)\n${record}`;
      case "route":
        return `const routes = createRoutes({ "/": <TheView /> });\n<RouteOutlet routes={routes} />\n${record}`;
      case "bootstrap":
        return `bootstrap(<App />, element)\n${record}`;
      default:
        return `this.use(TheHook)\n${record}`;
    }
  }

  return { edge, unresolvedEdge, mount };
}
