/**
 * How a typed rule follows a name to the block it was written as: a spread is a value, and only a program
 * can say which block it is.
 */
import { type Helpers, isBlock } from "./shared";
import ts from "typescript";

/**
 * How a typed rule reads a block of the virtual file: the block a name was written as, a value as the
 * sheet gets it, and which helper a call in a block's array is. For the rules that follow a
 * spread — see `order.ts`.
 */
export function readersFor(checker: ts.TypeChecker, helpers: Helpers | undefined) {
  /** The block a name was written as — its array of declarations — or nothing. */
  const blockOf = (expression: ts.Expression): ts.ArrayLiteralExpression | undefined => {
    let node: ts.Expression = expression;
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (!ts.isIdentifier(node)) return undefined;
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (declaration === undefined || !ts.isVariableDeclaration(declaration)) return undefined;
    const initial = declaration.initializer;
    if (initial === undefined || !ts.isCallExpression(initial) || !isBlock(checker, checker.getTypeAtLocation(initial)))
      return undefined;
    const [array] = initial.arguments;
    return array !== undefined && ts.isArrayLiteralExpression(array) ? array : undefined;
  };

  /**
   * Whether an expression is a `$` path — `__vars.border.thin` — by the name the virtual file bound
   * `$` to. A spread's block is usually in another file, which binds its own, hence the pattern.
   */
  const variable = (node: ts.Expression): boolean => {
    let root: ts.Expression = node;
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression;
    return root !== node && ts.isIdentifier(root) && (root.text === helpers?.vars || /^_*__vars$/.test(root.text));
  };

  /**
   * A value as the SHEET gets it, as far as this rule asks: a `$` path is a `var()` there, alone or
   * as part of a value — `1px solid $color.a` is written as a template, and reading only string
   * literals would miss every shorthand a token keeps whole (§17). Anything else is not read.
   */
  const valueOf = (value: ts.Expression): string | undefined => {
    if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return value.text;
    // `opacity: 1` and `z-index: -1` are written as numbers, for the types to read.
    if (ts.isNumericLiteral(value)) return value.text;
    if (ts.isPrefixUnaryExpression(value) && ts.isNumericLiteral(value.operand)) {
      return `${value.operator === ts.SyntaxKind.MinusToken ? "-" : ""}${value.operand.text}`;
    }
    if (variable(value)) return "var(--a)";
    if (!ts.isTemplateExpression(value)) return undefined;
    let text = value.head.text;
    for (const span of value.templateSpans) {
      if (!variable(span.expression)) return undefined;
      text += `var(--a)${span.literal.text}`;
    }
    return text;
  };

  /** Which helper a call in a block's array is — by name, since another file's block names its own. */
  const helper = (element: ts.Expression): "from" | "cond" | undefined => {
    if (!ts.isCallExpression(element) || !ts.isIdentifier(element.expression)) return undefined;
    const name = element.expression.text;
    if (name === helpers?.from || /^__from\d*$/.test(name)) return "from";
    if (name === helpers?.cond || /^__cond\d*$/.test(name)) return "cond";
    return undefined;
  };

  return { blockOf, valueOf, helper };
}
