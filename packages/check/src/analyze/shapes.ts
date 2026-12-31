import ts from "typescript";
import { declarationEntryOf, fingerprint } from "../fragment";
import { relative, sep } from "node:path";

/**
 * What is written, read off the syntax alone: no question here needs the checker or the run.
 */

/**
 * Where a tree starts. The server's three entries are here for the same reason the browser's two
 * are: they are handed a component and they render it.
 *
 * **Leaving them out made an SSR-only app pass in silence**, which is the failure this design is
 * against. Measured on one file with a consumer and no provider above it: written with
 * `bootstrap(<App />, null)` the run names the broken path; change that one line to
 * `renderToString(<App />)` and the same code comes out as "0 root(s) — every consumer has a
 * provider above it". Nothing had been walked. An app entered only from a server — no client entry
 * at all — was judged as a library, and a library is judged not at all.
 */
export const CORE_ROOTS = new Set(["bootstrap", "hydrateRoot", "renderToString", "renderPage", "renderStatic"]);

/** How many renames a tag is followed through — `const A = B; const B = Reader`. */
export const ALIAS_HOPS = 4;

/** How deep a slot may sit inside a prop, on both sides. Six is far past anything measured. */
export const SLOT_DEPTH = 6;

export function calleeName(call: ts.CallExpression): string | undefined {
  if (ts.isIdentifier(call.expression)) return call.expression.text;
  if (ts.isPropertyAccessExpression(call.expression)) return call.expression.name.text;
  return undefined;
}

export function labelOf(call: ts.CallExpression): string | undefined {
  const options = call.arguments[1];
  if (!options || !ts.isObjectLiteralExpression(options)) return undefined;
  for (const prop of options.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    if (prop.name.getText() !== "label") continue;
    if (ts.isStringLiteral(prop.initializer)) return prop.initializer.text;
  }
  return undefined;
}

/**
 * A boolean option in `createContext(default, { … })`, read only when it is the literal `true`.
 * Anything computed reads as absent — and absent means "checked", so an unreadable value can
 * only ever produce a report the runtime would produce too, never silence one.
 */
export function flagOf(call: ts.CallExpression, name: string): boolean {
  const options = call.arguments[1];
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  for (const prop of options.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    if (prop.name.getText() !== name) continue;
    return prop.initializer.kind === ts.SyntaxKind.TrueKeyword;
  }
  return false;
}

export function bindingName(pattern: ts.ArrayBindingPattern, index: number): string | undefined {
  const element = pattern.elements[index];
  if (!element || !ts.isBindingElement(element) || !ts.isIdentifier(element.name)) return undefined;
  return element.name.text;
}

/** The opening element of a JSX node, whichever of the three shapes it is written in. */
export function openingOf(node: ts.Node): ts.JsxOpeningLikeElement | undefined {
  return ts.isJsxElement(node)
    ? node.openingElement
    : ts.isJsxSelfClosingElement(node)
      ? node
      : ts.isJsxOpeningElement(node)
        ? node
        : undefined;
}

/** The component name of a JSX tag, if this node is a JSX element at all. */
export function jsxTagName(node: ts.Node): string | undefined {
  const opening = openingOf(node);
  if (!opening) return undefined;
  const name = opening.tagName.getText();
  // Lowercase is an intrinsic element (`div`), which owns nothing — unless the tag is a member
  // expression (`<this.props.view />`, `<screens.reader />`), which is always a value reference and
  // never an element. Missing those made a tag naming a prop invisible rather than a hole.
  return /^[A-Z]/.test(name) || name.includes(".") ? name : undefined;
}

/**
 * A cheap shape test: `const { … } = someCall()`. Recorded during the walk and answered later.
 *
 * It says nothing about WHICH factory, on purpose — that question needs every class in the
 * program to have been collected first, and this runs while they are still being collected.
 * `resolveKitDestructure` is where a candidate becomes a kit or stays nothing.
 */
export function isKitDestructure(node: ts.Node): node is ts.VariableDeclaration {
  return (
    ts.isVariableDeclaration(node) &&
    node.initializer !== undefined &&
    ts.isCallExpression(node.initializer) &&
    ts.isObjectBindingPattern(node.name)
  );
}

/** Whether a statement always leaves its function: a `return` or a `throw`, alone or last in a block. */
export function exits(statement: ts.Statement): boolean {
  if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true;
  if (ts.isBlock(statement)) {
    const last = statement.statements.at(-1);
    return last !== undefined && exits(last);
  }
  return false;
}

/** `value as never` and `(value)` are the same value; the cast is for the compiler, not for this. */
export function unwrapAs(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isAsExpression(current) || ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current)) {
    current = current.expression;
  }
  return current;
}

/**
 * Whether this site runs on every render of the body it is written in.
 *
 * Nothing between it and the class member may be able to skip it: no branch, no `&&`, no loop,
 * and no callback — a function handed to something else is a maybe, whoever calls it. Read as
 * syntax, and it answers NO whenever it is unsure, so a missing flag can never invent a fault.
 */
export function alwaysRuns(site: ts.Node): boolean {
  for (let node: ts.Node | undefined = site.parent; node; node = node.parent) {
    if (
      ts.isConditionalExpression(node) ||
      ts.isIfStatement(node) ||
      ts.isSwitchStatement(node) ||
      ts.isCaseClause(node) ||
      ts.isCatchClause(node) ||
      ts.isForStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node)
    ) {
      return false;
    }
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      if (
        kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        kind === ts.SyntaxKind.BarBarToken ||
        kind === ts.SyntaxKind.QuestionQuestionToken
      ) {
        return false;
      }
    }
    if (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isPropertyDeclaration(node)) return true;
  }
  return false;
}

/**
 * The declaration file this package publishes, fingerprinted at the moment the graph is written.
 *
 * A consumer has `dist` and not the source, so the source hash above is not a check it can make.
 * This is: rebuild the package and forget to regenerate its graph, and every app refuses the
 * fragment rather than trusting a map of code that is gone.
 */
export function describedFile(packageRoot: string): { describes: { file: string; hash: string } } | undefined {
  const entry = declarationEntryOf(packageRoot);
  if (!entry) return undefined;
  const hash = fingerprint(entry);
  if (!hash) return undefined;
  return { describes: { file: relative(packageRoot, entry).split(sep).join("/"), hash } };
}

/** `@acme/ui/src/Grid.tsx:10:3` back into its three parts. */
export function splitWhere(where: string): { file: string; line: number; column: number } {
  const match = /^(.*):(\d+):(\d+)$/.exec(where);
  if (!match) return { file: where, line: 1, column: 1 };
  return { file: match[1], line: Number(match[2]), column: Number(match[3]) };
}
