import ts from "typescript";
import { memberName, writesUnder } from "../syntax";
import { browserRead, unwrapped } from "./browser-read-in-the-first-render";
import { onTheServer } from "./first-render";
import { guardedBy } from "./guard-walk";
import { runOnTheServer } from "./lifecycle-env";
import { hasDecorator, heritage } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * Whether both sides show one value for this field, whatever its initializer read.
 *
 * `@state` and `@persist` are carried in the page, but for a primitive the field's own initializer gave: the
 * browser runs that again. So there it takes a lifecycle that writes the field on the server. Any other field
 * is not carried, and a `@created` that filled it is not run again when the browser takes the page over.
 */
export function crossesToTheBrowser(
  cls: ts.ClassDeclaration,
  field: ts.PropertyDeclaration,
  resolve: Resolver,
): boolean {
  const typed = ts.isIdentifier(field.name) && resolve.holdsOnlyText(field.name);
  const begins = field.initializer;
  const isPrimitive =
    typed ||
    // Whatever the field is declared as, the server has `undefined`, and that is not in the page.
    (begins !== undefined && isAbsent(unwrapped(begins), resolve)) ||
    (field.type === undefined && isAPrimitive(begins, resolve));
  return isCarried(field, resolve) && (!isPrimitive || isReplacedAtTheStart(cls, field, resolve));
}

function isCarried(field: ts.PropertyDeclaration, resolve: Resolver): boolean {
  return hasDecorator(field, "state", resolve) || hasDecorator(field, "persist", resolve);
}

/** Whether a lifecycle a server render runs gives the field another value. */
export function isReplacedAtTheStart(
  cls: ts.ClassDeclaration,
  field: ts.PropertyDeclaration,
  resolve: Resolver,
): boolean {
  const name = memberName(field) ?? "";
  const chain = [cls, ...heritage(cls, resolve)];
  // A field that is not carried is shown by the render, which `@mounted` comes after.
  const lifecycles = isCarried(field, resolve) ? ["created", "mounted"] : ["created"];
  return runOnTheServer(chain, lifecycles, { resolve }).some((method) => mayWrite(method, name, chain, new Set()));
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
  writesUnder(member, true, (target) => {
    written ||= fieldWritten(target) === field && !isForTheBrowser(target, member) && !isWhetherClient(target, member);
  });
  if (written) return true;

  return (
    ts.forEachChild(member, function look(node): true | undefined {
      if (ts.isCallExpression(node) && !isForTheBrowser(node, member)) {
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

/** What calls a function handed to it later, and never during a server render. */
const CALLS_LATER: ReadonlySet<string> = new Set([
  "addEventListener",
  "addListener",
  "on",
  "requestAnimationFrame",
  "requestIdleCallback",
  "setInterval",
  "setTimeout",
  "subscribe",
]);

function envOf(member: ts.ClassElement): string | undefined {
  return ts.isMethodDeclaration(member) ? member.parameters[0]?.name.getText() : undefined;
}

/** `this.isClient = env === "client"`: on the server it stays the `false` it began with. */
function isWhetherClient(target: ts.Expression, member: ts.ClassElement): boolean {
  const env = envOf(member);
  const write = target.parent;
  return env !== undefined && ts.isBinaryExpression(write) && sideAsked(write.right, env) === "client";
}

/** Whether a lifecycle runs this in the browser only: past a question to its `env`, or in a listener. */
function isForTheBrowser(node: ts.Node, member: ts.ClassElement): boolean {
  const env = envOf(member);
  if (env !== undefined) {
    const holds = (condition: ts.Expression) => sideAsked(condition, env) === "client";
    const denies = (condition: ts.Expression) => sideAsked(condition, env) === "server";
    if (guardedBy(node, { holds, denies })) return true;
  }
  for (let at = node; at !== member && at.parent !== undefined; at = at.parent) {
    if (!ts.isArrowFunction(at) && !ts.isFunctionExpression(at)) continue;
    const call = at.parent;
    // `query.onchange = () => …`
    if (ts.isBinaryExpression(call) && call.right === at) return true;
    if (ts.isNewExpression(call) && call.expression.getText().endsWith("Observer")) return true;
    if (!ts.isCallExpression(call)) continue;
    const callee = call.expression;
    if (CALLS_LATER.has(ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText())) return true;
  }
  return false;
}

/** The side `env === "client"` holds on, or `env !== "server"`. */
function sideAsked(condition: ts.Expression, env: string): string | undefined {
  const at = unwrapped(condition);
  if (!ts.isBinaryExpression(at) || at.left.getText() !== env || !ts.isStringLiteralLike(at.right)) return undefined;
  const side = at.right.text;
  if (at.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) return side;
  if (at.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return undefined;
  return side === "client" ? "server" : "client";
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
      return onTheServer(at.left) === false || endsAbsent(at.left, resolve) || isAPrimitive(at.right, resolve);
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
  return browserRead(at, resolve) !== undefined || isAbsent(at, resolve);
}

/** `typeof window !== "undefined" && window.matchMedia && …`: a server stops at the one it does not have. */
function endsAbsent(left: ts.Expression, resolve: Resolver): boolean {
  const at = unwrapped(left);
  if (ts.isBinaryExpression(at) && at.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return endsAbsent(at.left, resolve) || endsAbsent(at.right, resolve);
  }
  return isAbsent(at, resolve);
}

/** `window.localStorage?.getItem("theme")`: with nothing to ask, the whole chain answers `undefined`. */
function isAbsent(read: ts.Expression, resolve: Resolver): boolean {
  let at = read;
  while (browserRead(at, resolve)?.absent !== true) {
    if (!ts.isOptionalChain(at)) return false;
    at = at.expression;
  }
  return true;
}
