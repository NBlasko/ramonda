import ts from "typescript";
import { memberName, writesUnder } from "../syntax";
import { browserRead, unwrapped } from "./browser-read-in-the-first-render";
import { onTheServer } from "./first-render";
import { clientOnlyBecause, isServerOnly } from "./lifecycle-env";
import { hasDecorator, heritage } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * Whether both sides show one value for this field, whatever its initializer read.
 *
 * `@state` and `@persist` are carried in the page, but for a primitive the field's own initializer gave: the
 * browser runs that again. So there it takes a lifecycle that runs on the server and writes the field. Any
 * other field is not carried, and the lifecycle has to run on both sides.
 */
export function crossesToTheBrowser(
  cls: ts.ClassDeclaration,
  field: ts.PropertyDeclaration,
  resolve: Resolver,
): boolean {
  const isCarried = hasDecorator(field, "state", resolve) || hasDecorator(field, "persist", resolve);
  const typed = ts.isIdentifier(field.name) && resolve.holdsOnlyText(field.name);
  if (isCarried && !typed && !(field.type === undefined && isAPrimitive(field.initializer, resolve))) return true;

  const name = memberName(field) ?? "";
  const chain = [cls, ...heritage(cls, resolve)];
  return chain.some((one) =>
    one.members.some((member) => {
      const isBefore = hasDecorator(member, "created", resolve);
      if (!isBefore && !(isCarried && hasDecorator(member, "mounted", resolve))) return false;
      if (clientOnlyBecause(member, { resolve }) !== undefined) return false;
      if (!isCarried && isServerOnly(member, { resolve })) return false;
      return mayWrite(member, name, chain, new Set());
    }),
  );
}

/** Whether this member writes the field, or calls one that does, or hands the component to code not read here. */
function mayWrite(
  member: ts.ClassElement,
  field: string,
  chain: readonly ts.ClassLikeDeclaration[],
  seen: Set<ts.Node>,
): boolean {
  if (seen.has(member)) return false;
  seen.add(member);
  let written = false;
  writesUnder(member, true, (target) => (written ||= fieldWritten(target) === field));
  if (written) return true;

  return (
    ts.forEachChild(member, function look(node): true | undefined {
      if (ts.isCallExpression(node)) {
        if (node.arguments.some((argument) => argument.kind === ts.SyntaxKind.ThisKeyword)) return true;
        const callee = node.expression;
        if (ts.isPropertyAccessExpression(callee) && isThis(callee.expression)) {
          const called = chain.flatMap((one) => one.members.filter((each) => memberName(each) === callee.name.text));
          if (called.length === 0 || called.some((each) => mayWrite(each, field, chain, seen))) return true;
        }
      }
      return ts.forEachChild(node, look);
    }) ?? false
  );
}

function isThis(node: ts.Node): boolean {
  return node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword;
}

/** The field a write lands in: `w` for `this.w = 1` and for `this.w.inner = 1`. */
function fieldWritten(target: ts.Expression): string | undefined {
  let at = target;
  while (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) {
    if (at.expression.kind !== ts.SyntaxKind.ThisKeyword) at = at.expression;
    else if (ts.isPropertyAccessExpression(at)) return at.name.text;
    else return ts.isStringLiteralLike(at.argumentExpression) ? at.argumentExpression.text : undefined;
  }
  return undefined;
}

/** The methods of a string that answer an array. */
const ANSWERS_AN_ARRAY: ReadonlySet<string> = new Set(["split", "match", "matchAll"]);

/**
 * A primitive by how it is written, for a read whose type this analyzer does not have — it never loads the
 * DOM library: the read alone, with a primitive for a default, compared, or in a template.
 */
function isAPrimitive(value: ts.Expression | undefined, resolve: Resolver): boolean {
  if (value === undefined) return false;
  const at = unwrapped(value);
  if (resolve.holdsOnlyText(at)) return true;
  if (ts.isConditionalExpression(at)) {
    const answer = onTheServer(at.condition);
    return (
      (answer === false || isAPrimitive(at.whenTrue, resolve)) &&
      (answer === true || isAPrimitive(at.whenFalse, resolve))
    );
  }
  if (ts.isTemplateExpression(at) || ts.isPrefixUnaryExpression(at)) return true;
  if (ts.isBinaryExpression(at)) {
    const operator = at.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
      return onTheServer(at.left) === false || isAPrimitive(at.right, resolve);
    }
    // On a server the read answers nothing, so the default is the value.
    const isTheRight =
      operator === ts.SyntaxKind.QuestionQuestionToken ||
      operator === ts.SyntaxKind.BarBarToken ||
      operator === ts.SyntaxKind.CommaToken;
    return !isTheRight || isAPrimitive(at.right, resolve);
  }
  // `navigator.userAgent.includes("Mobi")`: what a primitive answers is one too, but for a few.
  const method = ts.isCallExpression(at) ? at.expression : at;
  if (ts.isPropertyAccessExpression(method) && !ANSWERS_AN_ARRAY.has(method.name.text)) {
    if (isAPrimitive(method.expression, resolve)) return true;
  }
  return browserRead(at, resolve) !== undefined || endsAtAnAbsentRead(at, resolve);
}

/** `window.localStorage?.getItem("theme")`: with nothing to ask, the whole chain answers `undefined`. */
function endsAtAnAbsentRead(chain: ts.Expression, resolve: Resolver): boolean {
  let at = chain;
  while (ts.isOptionalChain(at)) {
    at = at.expression;
    if (browserRead(at, resolve)?.absent === true) return true;
  }
  return false;
}
