import ts from "typescript";
import { unwrapAs, SLOT_DEPTH } from "./shapes";
import { baseExpression } from "./classes";

/** The type that says "a component goes here". */
const SLOT_MARKERS = new Set(["ComponentClassKind", "ComponentKind"]);

/**
 * Core's own node types, which a slot walk must not descend into.
 *
 * Every one of them carries a `name: ComponentClassKind` somewhere inside, because that is what a
 * rendered vnode holds — so a walk that merely hunted for the marker reported `children` as a slot.
 * A prop typed `RamondaNode` is a node the caller already WROTE; a slot is one the caller fills.
 */
const NOT_A_SLOT = new Set([
  "RamondaNode",
  "VNode",
  "VNodeComponent",
  "ComponentChild",
  "RamondaAtom",
  "Element",
  "EnhancedElement",
  "ListNode",
]);

/**
 * The props a component takes a component in, and where one is handed on.
 */
export function slotReader({ resolve }: { resolve: (id: ts.Node) => ts.Symbol | undefined }) {
  /**
   * The prop path a tag names, when it names one — `this.props.view` is `view`.
   *
   * Two shapes, which are the two people write: the member expression in the tag, and one hop
   * through a local const, since `<V />` reads better than `<this.props.view />`.
   */
  function slotPathOf(tagName: ts.Node): string | undefined {
    const direct = propPathOf(tagName);
    if (direct) return direct;
    if (!ts.isIdentifier(tagName)) return undefined;
    const declaration = resolve(tagName)?.declarations?.[0];
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
    return propPathOf(declaration.initializer);
  }

  /**
   * The slot a mount waits on when the value it names came from a PARAMETER — `type`,
   * `options.wrapper`.
   *
   * **A prop and a parameter are the same fact through different doors: the caller decides.**
   * `<this.props.view />` has never been a defect, and neither is `__h(type, …)` inside a JSX
   * runtime — nothing in either body can say what it mounts, and nothing was meant to. Reporting
   * one and not the other made the framework apologise for being a framework: thirteen escape
   * hatches across this repository, seven of them this shape, against a plan whose own test is that
   * more than a handful means the rule is formulated wrongly.
   *
   * What this does NOT buy is coverage. Nothing fills these: the compiler calls `jsx`, and
   * `render(ui, { wrapper })` hands its wrapper through a call argument while bindings are read
   * from JSX attributes. The gain is a fact that says what it waits on instead of a blank that
   * says nothing.
   *
   * The cost, plainly: a mount whose value came from a parameter is no longer an error anywhere,
   * an app's own helper included. It is a marked blank rather than a reported one — the walk still
   * goes no further, and a component that hands its own hook over stays `opaque`, so nothing
   * beneath it is judged on a guess.
   *
   * A CALL is not one of these. `bootstrap(wrap(ui), container)` names a function, and reading
   * what it returns is dataflow — out of scope by decision, so those two sites keep their written
   * reason.
   */
  function slotFromParameter(node: ts.Node | undefined): string | undefined {
    if (!node) return undefined;
    // `hook as never` is the same name behind a cast, and the casts in this repository are all
    // written for the same reason: core's `ComponentClassKind` is not on the public type surface.
    const named = ts.isExpression(node) ? unwrapAs(node) : node;
    let root: ts.Node = named;
    while (ts.isPropertyAccessExpression(root)) root = root.expression;
    if (!ts.isIdentifier(root)) return undefined;
    const declaration = resolve(root)?.declarations?.[0];
    // A parameter of ANY enclosing function, not only the nearest: `renderHook` closes its
    // `hook` over a class declared inside it, and that is the same promise to the caller.
    if (!declaration || !ts.isParameter(declaration)) return undefined;
    return named.getText();
  }

  /** `this.props.a.b` → `a.b`; anything not rooted in `this.props` is not a slot. */
  function propPathOf(node: ts.Node): string | undefined {
    const parts: string[] = [];
    let current: ts.Node = node;
    while (ts.isPropertyAccessExpression(current)) {
      parts.unshift(current.name.text);
      current = current.expression;
    }
    if (parts.length < 2 || current.kind !== ts.SyntaxKind.ThisKeyword) return undefined;
    if (parts[0] !== "props") return undefined;
    return parts.slice(1).join(".");
  }

  /**
   * The prop paths a component's own type declares as taking a component.
   *
   * From `class Grid extends Component<GridProps>`, walking `GridProps` as SYNTAX: a type literal,
   * an array, a union, and one hop through a named interface or alias, carrying the path along.
   *
   * **It starts at the props type and stops at core's node types, and both halves are measured.**
   * A walk that merely hunted for the marker anywhere returned eleven slots in `@ramonda/core`, of
   * which eight were rubbish — `RamondaNode.name: ComponentClassKind` at depth four, reached
   * through `RamondaNode` → `VNode` → `.name`. A prop typed `RamondaNode` is a NODE the caller
   * already wrote, not a slot the caller fills.
   */
  function slotsOf(cls: ts.ClassDeclaration): string[] {
    const props = baseExpression(cls) ? heritageTypeArgument(cls) : undefined;
    if (!props) return [];
    const found: string[] = [];
    /**
     * Keyed on the declaration AND the path it was reached at.
     *
     * One set for the whole type meant a named type reached twice contributed slots only the first
     * time: `{ left: Panel; right: Panel }` gave `left.cell` and never `right.cell`, so a binding
     * handed to the second path had no declared slot to line up with.
     */
    const seen = new Set<string>();
    const mark = (declaration: ts.Node, path: string): boolean => {
      const key = `${path}|${declaration.getSourceFile().fileName}:${declaration.pos}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    };

    const dig = (type: ts.TypeNode | undefined, path: string, depth: number): void => {
      if (!type || depth > SLOT_DEPTH) return;
      if (ts.isTypeReferenceNode(type)) {
        const name = type.typeName.getText();
        if (SLOT_MARKERS.has(name)) {
          if (path) found.push(path);
          return;
        }
        if (NOT_A_SLOT.has(name)) return;
        for (const argument of type.typeArguments ?? []) dig(argument, path, depth + 1);
        const declaration = resolve(type.typeName)?.declarations?.[0];
        if (!declaration || !mark(declaration, path)) return;
        if (ts.isInterfaceDeclaration(declaration))
          for (const member of declaration.members) digMember(member, path, depth + 1);
        else if (ts.isTypeAliasDeclaration(declaration)) dig(declaration.type, path, depth + 1);
        return;
      }
      if (ts.isArrayTypeNode(type)) return dig(type.elementType, `${path}[]`, depth + 1);
      if (ts.isTypeLiteralNode(type)) {
        for (const member of type.members) digMember(member, path, depth + 1);
        return;
      }
      if (ts.isUnionTypeNode(type) || ts.isIntersectionTypeNode(type)) {
        for (const each of type.types) dig(each, path, depth);
        return;
      }
      if (ts.isParenthesizedTypeNode(type)) dig(type.type, path, depth);
      // A mapped type and a function returning a component are the two shapes syntax cannot
      // answer. Both are out of scope by decision: reading them means asking for a TYPE, and the
      // whole resolver is on symbols.
    };

    const digMember = (member: ts.TypeElement, path: string, depth: number): void => {
      if (!ts.isPropertySignature(member) || !member.type) return;
      dig(member.type, path ? `${path}.${member.name.getText()}` : member.name.getText(), depth);
    };

    dig(props, "", 0);
    return [...new Set(found)].sort();
  }

  /** `class Grid extends Component<GridProps>` — the props type, when one is written. */
  function heritageTypeArgument(cls: ts.ClassDeclaration): ts.TypeNode | undefined {
    for (const clause of cls.heritageClauses ?? []) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
      return clause.types[0]?.typeArguments?.[0];
    }
    return undefined;
  }

  return { slotFromParameter, slotsOf, slotPathOf };
}
