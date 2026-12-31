import type { ComponentNode, RouteView } from "./types";
import ts from "typescript";
import { positionOf } from "../syntax";
import { jsxTagName, calleeName, CORE_ROOTS } from "./shapes";
import type { GraphEdge } from "../graph";

/**
 * Functions that answer markup outside any component.
 */
export function helperReader({
  resolve,
  helpers,
  mount,
  checker,
  idFor,
  callsRouteFactory,
  routeTables,
}: {
  resolve: (id: ts.Node) => ts.Symbol | undefined;
  helpers: Map<ts.Symbol, ComponentNode>;
  mount: (
    owner: ComponentNode,
    target: ComponentNode,
    via: GraphEdge["via"],
    site: ts.Node,
    binds?: Map<string, ComponentNode[]>,
    kind?: GraphEdge["kind"],
    route?: string,
  ) => void;
  checker: ts.TypeChecker;
  idFor: (file: string, name: string) => string;
  callsRouteFactory: (call: ts.CallExpression) => boolean;
  routeTables: Map<ts.Symbol, RouteView[]>;
}) {
  /** The body to walk for each helper, kept so pass 2.5 does not look it up again. */
  const helperBodies = new Map<ComponentNode, ts.Node>();

  /**
   * A call to a function that returns JSX: whatever it writes mounts wherever the call sits.
   *
   * Read in a HELPER's body as well as a component's. It was a component's only, so a helper
   * calling a helper produced no edge at all — and the double attribution below was what
   * accidentally covered for it.
   */
  function collectCall(node: ts.Node, self: ComponentNode): void {
    if (!ts.isCallExpression(node) || readElsewhere(node)) return;
    const callee =
      ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression) ? node.expression : undefined;
    const symbol = callee ? resolve(callee) : undefined;
    const called = symbol ? helpers.get(symbol) : undefined;
    if (called && called !== self) mount(self, called, "call", node, new Map(), "calls");

    /**
     * A helper handed OVER rather than called — `tree.map(toVNode)`.
     *
     * Whoever it is given to will run it, so what it mounts is reachable from here. Measured: the
     * documentation site renders its whole content tree that way, and reading only `toVNode(…)`
     * left the helper in the graph with nothing reaching it.
     */
    for (const argument of node.arguments) {
      const handed =
        ts.isIdentifier(argument) || ts.isPropertyAccessExpression(argument) ? resolve(argument) : undefined;
      const target = handed ? helpers.get(handed) : undefined;
      if (target && target !== self) mount(self, target, "call", argument, new Map(), "calls");
    }
  }

  /** The helper this node declares, if it declares one — the three shapes `collectHelper` reads. */
  function helperAt(node: ts.Node): ComponentNode | undefined {
    let named: ts.Identifier | undefined;
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      named = node.name && ts.isIdentifier(node.name) ? node.name : undefined;
    } else if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      const value = node.initializer;
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) named = node.name;
    }
    if (!named) return undefined;
    const symbol = checker.getSymbolAtLocation(named);
    return symbol ? helpers.get(symbol) : undefined;
  }

  /**
   * A function that returns JSX, written outside any component class.
   *
   * Three shapes, which are the three people write: a declared function, a const holding an arrow
   * or a function expression, and a method of a class that is not a component. JSX handed to
   * `createRoutes` or to `bootstrap` is not one of these — a route table and a root are read where
   * they are, and reading them twice would give one mount two owners.
   */
  function collectHelper(node: ts.Node, insideComponent: boolean): void {
    if (insideComponent) return;

    let named: ts.Identifier | undefined;
    let source: ts.Node | undefined;
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      source = node.body;
      named = node.name && ts.isIdentifier(node.name) ? node.name : undefined;
    } else if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      const value = node.initializer;
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
        source = value.body;
        named = node.name;
      }
    }
    if (!source || !named) return;
    if (!rendersSomething(source)) return;

    const name = named.text;
    const symbol = checker.getSymbolAtLocation(named);
    if (!symbol || helpers.has(symbol)) return;
    // `export function renderOne(…)` and `export const appNode = …` — an SSR entry is called by the
    // server, not by this program, so being exported is the only sign it is a way IN.
    const declared = ts.isVariableDeclaration(node) ? node.parent.parent : node;
    const exported = (ts.getCombinedModifierFlags(declared as ts.Declaration) & ts.ModifierFlags.Export) !== 0;
    const pos = positionOf(node);
    const made: ComponentNode = {
      id: idFor(pos.file, name),
      kind: "helper",
      name,
      file: pos.file,
      line: pos.line,
      column: pos.column,
      provides: new Set(),
      consumes: new Map(),
      mounts: [],
      slotHoles: [],
      slots: [],
      exported,
      uses: new Set(),
      opaque: false,
      usesChildren: false,
    };
    helpers.set(symbol, made);
    helperBodies.set(made, source);
  }

  /** Whether a body writes a component tag of its own, ignoring the two that are read elsewhere. */
  function rendersSomething(body: ts.Node): boolean {
    let found = false;
    (function scan(node: ts.Node) {
      if (found || readElsewhere(node)) return;
      if (jsxTagName(node)) {
        found = true;
        return;
      }
      /**
       * …or mounts through the factory, which a function may do without writing a single tag.
       *
       * `toVNode` in the documentation site is exactly that: it walks a content tree and calls
       * `__h` for every node. Looking for tags alone made it no helper at all, so its body was
       * never walked and everything it mounts — the demo registry, the code block, the table —
       * was unreachable while the function sat in plain sight.
       */
      if (ts.isCallExpression(node) && /^_*h$/.test(node.expression.getText())) {
        const named = node.arguments[0];
        if (named && !ts.isStringLiteralLike(named)) {
          found = true;
          return;
        }
      }
      ts.forEachChild(node, scan);
    })(body);
    return found;
  }

  /**
   * Whether this call's JSX is an edge somewhere else already, so reading it here would give one
   * mount two owners.
   *
   * A root argument always is: `collectRoot` reads every `bootstrap` call wherever it sits. A route
   * table only is when it is BOUND — `collectRouteTable` reads `const routes = createRoutes(…)` and
   * nothing else — so a table built inline is read by nobody, and skipping it lost the edge that
   * `main` produced from the component that wrote it.
   */
  function readElsewhere(node: ts.Node): boolean {
    if (!ts.isCallExpression(node)) return false;
    const callee = calleeName(node);
    if (callee !== undefined && CORE_ROOTS.has(callee)) return true;
    if (!callsRouteFactory(node)) return false;
    const bound = node.parent;
    if (!bound || !ts.isVariableDeclaration(bound) || !ts.isIdentifier(bound.name)) return false;
    const symbol = checker.getSymbolAtLocation(bound.name);
    return symbol !== undefined && routeTables.has(symbol);
  }

  return { collectHelper, helperBodies, collectCall, helperAt, readElsewhere };
}
