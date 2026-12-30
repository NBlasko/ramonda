import ts from "typescript";
import { memberName, thisMemberWritten, writesUnder } from "../syntax";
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

  const name = memberName(field);
  return [cls, ...heritage(cls, resolve)].some((one) =>
    one.members.some((member) => {
      const isBefore = hasDecorator(member, "created", resolve);
      if (!isBefore && !(isCarried && hasDecorator(member, "mounted", resolve))) return false;
      if (clientOnlyBecause(member, { resolve }) !== undefined) return false;
      if (!isCarried && isServerOnly(member, { resolve })) return false;
      let written = false;
      writesUnder(member, true, (target) => (written ||= thisMemberWritten(target) === name));
      return written || callsOut(member);
    }),
  );
}

/** Whether a call under this hands the component on: `this.fill()`, `fill(this)`. */
function callsOut(member: ts.Node): boolean {
  return (
    ts.forEachChild(member, function look(node): true | undefined {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isPropertyAccessExpression(callee) && callee.expression.kind === ts.SyntaxKind.ThisKeyword) return true;
        if (node.arguments.some((argument) => argument.kind === ts.SyntaxKind.ThisKeyword)) return true;
      }
      return ts.forEachChild(node, look);
    }) ?? false
  );
}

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
    if (operator !== ts.SyntaxKind.QuestionQuestionToken && operator !== ts.SyntaxKind.BarBarToken) return true;
    // On a server the read answers nothing, so the default is the value.
    return isAPrimitive(at.right, resolve);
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
