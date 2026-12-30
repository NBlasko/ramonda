import ts from "typescript";
import { memberName, thisMemberWritten, writesUnder } from "../syntax";
import { browserRead, unwrapped } from "./browser-read-in-the-first-render";
import { onTheServer } from "./first-render";
import { clientOnlyBecause } from "./lifecycle-env";
import { hasDecorator, heritage } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * Whether a field crosses to the browser as the server has it, so both sides show one answer. `@state` and
 * `@persist` are carried in the page, but for a primitive the field's own initializer gave: the browser runs
 * that again. So this is `false` only for a value known to be a primitive, in a class with no server
 * lifecycle that writes the field or calls something that may.
 */
export function crossesToTheBrowser(
  cls: ts.ClassDeclaration,
  field: ts.PropertyDeclaration,
  resolve: Resolver,
): boolean {
  if (!hasDecorator(field, "state", resolve) && !hasDecorator(field, "persist", resolve)) return false;
  const typed = ts.isIdentifier(field.name) && resolve.holdsOnlyText(field.name);
  if (!typed && !(field.type === undefined && isAPrimitive(field.initializer, resolve))) return true;

  const name = memberName(field);
  return [cls, ...heritage(cls, resolve)].some((one) =>
    one.members.some((member) => {
      if (!hasDecorator(member, "created", resolve) && !hasDecorator(member, "mounted", resolve)) return false;
      if (clientOnlyBecause(member, { resolve }) !== undefined) return false;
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
  return browserRead(at, resolve) !== undefined;
}
