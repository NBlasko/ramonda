import ts from "typescript";

/**
 * What a class is, by what it extends: a component, a hook, or neither.
 */

/** The `extends X` clause's expression, if the class has one at all. A class has at most one. */
export function baseExpression(cls: ts.ClassLikeDeclaration): ts.Expression | undefined {
  for (const clause of cls.heritageClauses ?? []) {
    if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
    return clause.types[0]?.expression;
  }
  return undefined;
}

/**
 * The class a heritage expression names, through an import alias.
 *
 * Symbols only. A type would answer more shapes — a mixin's return type above all — and it would
 * bring back the 618 ms checker, `lib` and every `@types` package with it. What symbols cannot
 * follow is out of scope by decision, not by accident.
 */
export function baseClass(base: ts.Expression, checker: ts.TypeChecker): ts.ClassLikeDeclaration | undefined {
  if (!ts.isIdentifier(base) && !ts.isPropertyAccessExpression(base)) return undefined;
  let symbol = checker.getSymbolAtLocation(base);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return symbol?.declarations?.find((d): d is ts.ClassLikeDeclaration => ts.isClassLike(d));
}

/**
 * Whether some class in this one's heritage chain is Ramonda's `Component` or `Hook`.
 *
 * This used to read one clause and return `true` for a class extending ANYTHING, on the reasoning
 * that a subclass of a subclass still is one. It is — and so was `class MyError extends Error`.
 * Measured on the `heritage` fixture: of five classes, all five counted as components.
 *
 * Nearly harmless while the only cost was `counts.components`, which is printed to the user as a
 * fact — the docs app's number was inflated. Not harmless for anything computed from the graph:
 * "a component nobody renders" would call every `extends Error` dead code.
 *
 * The fix walks the chain rather than tightening the name check. Accepting only a literal
 * `extends Component` would drop `Deep extends Base`, which is a real component and today passes
 * only by the accident of that blanket `true`.
 */
export function componentKind(cls: ts.ClassDeclaration, checker: ts.TypeChecker): "component" | "hook" | undefined {
  const seen = new Set<ts.ClassLikeDeclaration>();
  let current: ts.ClassLikeDeclaration | undefined = cls;
  while (current && !seen.has(current)) {
    seen.add(current);
    const base = baseExpression(current);
    if (!base) return undefined;
    const name = base.getText();
    if (name === "Hook" || name.endsWith(".Hook")) return "hook";
    if (name === "Component" || name.endsWith(".Component")) return "component";
    current = baseClass(base, checker);
  }
  return undefined;
}

/**
 * Whether a declaration sits inside an exported function — `renderHook` declaring `HookHost`. It cannot
 * exist without that function, so it is entered through what the package publishes, as an exported
 * component is. The function mounts it through a call whose parameter the graph does not fill: calls
 * are not followed, and this is what keeps that from reading as a component nothing mounts.
 */
export function insideAnExport(node: ts.Node): boolean {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    const declared = ts.isFunctionDeclaration(at)
      ? at
      : (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) && ts.isVariableDeclaration(at.parent)
        ? at.parent
        : undefined;
    if (declared !== undefined && (ts.getCombinedModifierFlags(declared) & ts.ModifierFlags.Export) !== 0) return true;
  }
  return false;
}

/** Each class in the program's own source, by the class it extends — one walk of every file. */
export function directSubclasses(
  program: ts.Program,
  resolve: (id: ts.Node) => ts.Symbol | undefined,
): Map<ts.ClassLikeDeclaration, ts.ClassLikeDeclaration[]> {
  const map = new Map<ts.ClassLikeDeclaration, ts.ClassLikeDeclaration[]>();
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile || file.fileName.includes("node_modules")) continue;
    (function look(node: ts.Node): void {
      if (ts.isClassLike(node)) {
        const base = node.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
          ?.expression;
        // The base is a class, or a `const` holding a class expression (round 3 of
        // fix/hook-props-followups). A mixin — `extends withX(Base)` — is not followed: a boundary.
        const declared = base === undefined ? undefined : classBehind(base, resolve);
        if (declared !== undefined) map.set(declared, [...(map.get(declared) ?? []), node]);
      }
      ts.forEachChild(node, look);
    })(file);
  }
  return map;
}

export function stripParens(node: ts.Expression): ts.Expression {
  let at = node;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at) ||
    ts.isNonNullExpression(at) ||
    ts.isTypeAssertionExpression(at)
  )
    at = at.expression;
  return at;
}

/** The class a base expression names: through casts, and through `const`s holding one, an alias too. */
export function classBehind(
  expression: ts.Expression,
  resolve: (id: ts.Node) => ts.Symbol | undefined,
): ts.ClassLikeDeclaration | undefined {
  let at = stripParens(expression);
  for (let hops = 0; hops < 20; hops++) {
    if (ts.isClassLike(at)) return at;
    const declarations = resolve(at)?.declarations ?? [];
    const declared = declarations.find((one): one is ts.ClassLikeDeclaration => ts.isClassLike(one));
    if (declared !== undefined) return declared;
    const held = declarations.find(
      (one): one is ts.VariableDeclaration => ts.isVariableDeclaration(one) && one.initializer !== undefined,
    );
    if (held?.initializer === undefined) return undefined;
    at = stripParens(held.initializer);
  }
  return undefined;
}
