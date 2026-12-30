import ts from "typescript";
import { contains, hookNamed, isThisUse, memberName, writesUnder } from "../syntax";
import { classNamed } from "./first-render";
import { unwrap } from "./follow-value";
import { propsCallbackOf } from "./props-callback";
import { hasDecorator, heritage } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * Whether a value is data of the component's own, which may come to be anything at any moment: `this.user`, filled by
 * what a server answers, `this.isOpen`, turned by a click.
 *
 * The other answer is that the app has a say in it, or that nothing is known. A field may follow a prop by many ways, a
 * `@watchProp`, a method called with it, a write under a condition, and a list of them is never whole. So it is asked
 * the other way round: a field is the component's own when nothing that touches it has to do with a prop or a
 * context, in any part of the same method and of each method that calls it. That is said of less than is true, and what
 * is not said is left alone.
 *
 * Two mentions of a prop do not count, as neither decides what a field holds: what a server is asked with, `await
 * load(this.props.id)`, and the app being told, `this.props.onchange?.(this.text)`.
 */
export type OwnData = (value: ts.Expression) => boolean;

/** What a piece of code mentions. */
interface Mentions {
  /** A prop, the component itself handed out, a base with no source: the app may have a say through it. */
  isApps: boolean;
  /** Members read through `this`. */
  members: ReadonlySet<string>;
}

/** `rows` holds the list each row callback's parameter comes from. */
export function ownDataOf(
  cls: ts.ClassLikeDeclaration | undefined,
  resolve: Resolver,
  rows: ReadonlyMap<ts.Node, ts.Expression>,
): OwnData {
  if (cls === undefined) return () => false;
  const members = [cls, ...heritage(cls, resolve)].flatMap((one) => [...one.members]);

  const known = new Map<ts.Node, Mentions>();
  /** `self` is the name a hook's props callback has for the component. */
  const mentionsOf = (root: ts.Node, self?: string): Mentions => {
    const before = known.get(root);
    if (before !== undefined) return before;
    const found = { isApps: false, members: new Set<string>() };
    known.set(root, found);
    const look = (node: ts.Node): void => {
      if (ts.isTypeNode(node) || (ts.isExpressionStatement(node) && isTold(node.expression))) return;
      if (node.kind === ts.SyntaxKind.SuperKeyword && !ts.isCallExpression(node.parent)) found.isApps = true;
      if (ts.isPropertyAccessExpression(node)) {
        if (node.name.text === "props") found.isApps = true;
        const isOwn = node.expression.kind === ts.SyntaxKind.ThisKeyword;
        if (isOwn || (self !== undefined && ts.isIdentifier(node.expression) && node.expression.text === self)) {
          found.members.add(node.name.text);
          return;
        }
      }
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        const taken = takenApart(node);
        if (taken === undefined || taken.includes("props")) found.isApps = true;
        for (const name of taken ?? []) found.members.add(name);
      }
      if (ts.isCallExpression(node) && isAsked(node)) {
        look(node.expression);
        for (const one of node.arguments) if (!isPlain(one)) look(one);
        return;
      }
      ts.forEachChild(node, look);
    };
    look(root);
    return found;
  };

  return (value) => {
    let isApps = false;
    let isData = false;
    const seen = new Set<string | ts.Node>();

    const take = ({ isApps: isTheirs, members: names }: Mentions, isAskedOf: boolean): void => {
      if (isTheirs) isApps = true;
      for (const name of names) lookAtMember(name, isAskedOf);
    };

    /** `isAskedOf`: the value rests on it, and is not only written by what mentions it. */
    const lookAtMember = (name: string, isAskedOf: boolean): void => {
      const key = `${name} ${isAskedOf}`;
      if (isApps || seen.has(key)) return;
      seen.add(key);
      const named = members.filter((one) => memberName(one) === name);
      if (named.length === 0) isApps = true;
      for (const one of named) {
        if (!ts.isPropertyDeclaration(one)) take(mentionsOf(one), isAskedOf);
        else lookAtField(one, name, isAskedOf);
      }
    };

    const lookAtField = (field: ts.PropertyDeclaration, name: string, isAskedOf: boolean): void => {
      const made = field.initializer && unwrap(field.initializer);
      if (made !== undefined && ts.isCallExpression(made) && isThisUse(made)) {
        lookAtHook(made);
        isData ||= isAskedOf;
        return;
      }
      if (made !== undefined) take(mentionsOf(made), isAskedOf);
      // It is there to change, whoever writes it: a form's model is written through a lens.
      if (hasDecorator(field, "state", resolve) || hasDecorator(field, "persist", resolve)) isData ||= isAskedOf;
      for (const one of members) {
        if (one === field || !mentionsOf(one).members.has(name)) continue;
        if (isAskedOf && writes(one, name)) isData = true;
        if (!isView(one)) lookAtWriter(one);
        else for (const handler of handlersIn(one)) if (mentionsOf(handler).members.has(name)) lookAtUse(handler, true);
      }
    };

    /** A member that may write the field: all it does, and all that may bring it to run. */
    const lookAtWriter = (member: ts.ClassElement): void => {
      if (isApps || seen.has(member)) return;
      seen.add(member);
      const isGivenProps = ts.isConstructorDeclaration(member) && member.parameters.length > 0;
      if (isGivenProps || hasDecorator(member, "watchProp", resolve)) isApps = true;
      take(mentionsOf(member), false);
      const name = memberName(member);
      if (name === undefined) return;
      for (const one of members) {
        if (one === member || !mentionsOf(one).members.has(name)) continue;
        if (!isView(one)) lookAtWriter(one);
        else for (const use of usesIn(one, name)) lookAtUse(use, false);
      }
    };

    /** A use in a render, where all that counts is what it stands under: `this.props.editable && <button … />`. */
    const lookAtUse = (use: ts.Node, isWhole: boolean): void => {
      if (isWhole) take(mentionsOf(use), false);
      let at = use;
      while (at.parent !== undefined && !ts.isClassLike(at.parent)) {
        const { parent } = at;
        if (ts.isBlock(parent) || ts.isCaseOrDefaultClause(parent)) {
          for (const before of parent.statements) {
            if (before === at) break;
            if (!ts.isVariableStatement(before) && !ts.isExpressionStatement(before)) lookAtValue(before, false);
          }
        }
        const decides =
          ts.isConditionalExpression(parent) && at !== parent.condition
            ? parent.condition
            : ts.isBinaryExpression(parent) && at === parent.right
              ? parent.left
              : ts.isCallExpression(parent) && at !== parent.expression
                ? parent
                : (ts.isIfStatement(parent) || ts.isSwitchStatement(parent) || ts.isForOfStatement(parent)) &&
                    at !== parent.expression
                  ? parent.expression
                  : undefined;
        // What a row is made for is the list, and what is in the row is on the way here already.
        if (decides === parent) lookAtList(parent as ts.CallExpression, at);
        else if (decides !== undefined) lookAtValue(decides, false);
        at = parent;
      }
    };

    const lookAtList = (call: ts.CallExpression, handed: ts.Node): void => {
      lookAtValue(call.expression, false);
      for (const one of call.arguments) if (one !== handed) lookAtValue(one, false);
    };

    /** A query answers with the server's data. Any other hook is read only where its source is there. */
    const lookAtHook = (use: ts.CallExpression): void => {
      const hook = use.arguments[0] && hookNamed(use.arguments[0]);
      if (hook === undefined) return;
      const callback = propsCallbackOf(use.arguments[1], cls, resolve);
      const given = callback ?? use.arguments[1];
      const self = callback?.parameters[0]?.name;
      const name = self !== undefined && ts.isIdentifier(self) ? self.text : undefined;
      if (self !== undefined && name === undefined) isApps = true;
      if (resolve.fromPackage(hook, "@ramonda/query")) {
        for (const one of given === undefined ? [] : enabledIn(given)) take(mentionsOf(one, name), false);
        return;
      }
      const source = classNamed(hook, resolve);
      // Not a class: the consumer of a context, which may say what the component stands in.
      if (source === undefined || usesAContext(source, resolve)) isApps = true;
      if (given !== undefined) take(mentionsOf(given, name), false);
    };

    /** An expression and the names in it, each by what it was made of. */
    const lookAtValue = (root: ts.Node, isAskedOf: boolean): void => {
      if (isApps || seen.has(root)) return;
      seen.add(root);
      take(mentionsOf(root), isAskedOf);
      const look = (node: ts.Node): void => {
        const isAName =
          (ts.isPropertyAccessExpression(node.parent) || ts.isPropertyAssignment(node.parent)) &&
          node.parent.name === node;
        if (ts.isTypeNode(node) || isAName) return;
        if (ts.isIdentifier(node)) lookAtName(node, root, isAskedOf);
        ts.forEachChild(node, look);
      };
      look(root);
    };

    const lookAtName = (name: ts.Identifier, root: ts.Node, isAskedOf: boolean): void => {
      let at: ts.Node | undefined = ts.isShorthandPropertyAssignment(name.parent)
        ? undefined
        : resolve(name)?.declarations?.[0];
      if (ts.isShorthandPropertyAssignment(name.parent)) isApps = true;
      if (at === undefined || contains(root, at)) return;
      while (ts.isBindingElement(at)) at = at.parent.parent;
      if (ts.isParameter(at)) {
        const list = rows.get(at);
        if (list !== undefined) lookAtValue(list, isAskedOf);
        // In a render each callback is met with the call it is given to.
        else if (isAskedOf || !isInACallback(at)) isApps = true;
        return;
      }
      if (!ts.isVariableDeclaration(at) || ts.isSourceFile(at.parent.parent.parent)) return;
      const isConst = (ts.getCombinedNodeFlags(at) & ts.NodeFlags.Const) !== 0;
      if (!isConst || at.initializer === undefined) isApps = true;
      else if (at.initializer.kind === ts.SyntaxKind.ThisKeyword) take(mentionsOf(at), isAskedOf);
      else lookAtValue(at.initializer, isAskedOf);
    };

    lookAtValue(value, true);
    return isData && !isApps;
  };

  /** What is read to show the page, and changes nothing but in the handlers written in it. */
  function isView(member: ts.ClassElement): boolean {
    return (
      memberName(member) === "render" || ts.isGetAccessorDeclaration(member) || hasDecorator(member, "compute", resolve)
    );
  }
}

/** Whether a member writes this field, or calls something on it: `this.rows.push(row)`. */
function writes(member: ts.ClassElement, name: string): boolean {
  let isWritten = false;
  writesUnder(member, false, (target) => {
    if (rootOf(target) === name) isWritten = true;
  });
  const look = (node: ts.Node): boolean =>
    (ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      rootOf(node.expression.expression) === name) ||
    ts.forEachChild(node, (child) => look(child) || undefined) === true;
  return isWritten || look(member);
}

/** `rows` of `this.rows[0].name`. */
function rootOf(target: ts.Expression): string | undefined {
  let at = unwrap(target);
  while (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) {
    if (ts.isPropertyAccessExpression(at) && at.expression.kind === ts.SyntaxKind.ThisKeyword) return at.name.text;
    at = unwrap(at.expression);
  }
  return undefined;
}

/** The functions written in an attribute, `onclick={() => { this.isOpen = true; }}`. */
function handlersIn(member: ts.ClassElement): ts.Node[] {
  const found: ts.Node[] = [];
  const look = (node: ts.Node, isInAnAttribute: boolean): void => {
    const isFunction = ts.isArrowFunction(node) || ts.isFunctionExpression(node);
    if (isInAnAttribute && isFunction) found.push(node);
    else ts.forEachChild(node, (child) => look(child, isInAnAttribute || ts.isJsxAttribute(node)));
  };
  look(member, false);
  return found;
}

function usesIn(member: ts.ClassElement, name: string): ts.Node[] {
  const found: ts.Node[] = [];
  const look = (node: ts.Node): void => {
    const isOwn = ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword;
    if (isOwn && node.name.text === name) found.push(node);
    // `const { go } = this`: where it goes from there is not read, so the whole member is what it stands under.
    if (node.kind === ts.SyntaxKind.ThisKeyword && takenApart(node)?.includes(name)) found.push(member);
    ts.forEachChild(node, look);
  };
  look(member);
  return found;
}

/** The names taken in `const { user, props } = this`, and `undefined` where `this` goes somewhere else. */
function takenApart(node: ts.Node): string[] | undefined {
  const { parent } = node;
  if (ts.isElementAccessExpression(parent) && ts.isStringLiteralLike(parent.argumentExpression)) {
    return [parent.argumentExpression.text];
  }
  if (!ts.isVariableDeclaration(parent) || !ts.isObjectBindingPattern(parent.name)) return undefined;
  if (parent.name.elements.some((one) => one.dotDotDotToken !== undefined)) return undefined;
  return parent.name.elements.map((one) => (one.propertyName ?? one.name).getText());
}

const ANSWERS: ReadonlySet<string> = new Set(["then", "catch", "finally"]);

/** A call whose answer is waited for: `await load(id)`, `load(id).then(…)`. */
function isAsked(call: ts.CallExpression): boolean {
  if (ts.isPropertyAccessExpression(call.expression) && ANSWERS.has(call.expression.name.text)) return false;
  let at: ts.Node = call.parent;
  while (ts.isParenthesizedExpression(at)) at = at.parent;
  return ts.isAwaitExpression(at) || (ts.isPropertyAccessExpression(at) && ANSWERS.has(at.name.text));
}

/** The app being told, `this.props.onchange?.(this.text)`, where nothing comes back. */
function isTold(expression: ts.Expression): boolean {
  const call = unwrap(expression);
  if (!ts.isCallExpression(call) || !call.arguments.every(isPlain)) return false;
  const callee = unwrap(call.expression);
  if (!ts.isPropertyAccessExpression(callee) || !ts.isPropertyAccessExpression(callee.expression)) return false;
  return callee.expression.name.text === "props" && callee.expression.expression.kind === ts.SyntaxKind.ThisKeyword;
}

/** Calls nothing and holds no function. */
function isPlain(node: ts.Node): boolean {
  if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isFunctionLike(node)) return false;
  return ts.forEachChild(node, (child) => (isPlain(child) ? undefined : true)) !== true;
}

/** What decides whether a query asks at all, and the whole of what it is given where that cannot be told. */
function enabledIn(given: ts.Node): ts.Node[] {
  const found: ts.Node[] = [];
  let isWhole = !ts.isFunctionLike(given) && !ts.isObjectLiteralExpression(given);
  const look = (node: ts.Node): void => {
    if (ts.isSpreadAssignment(node)) isWhole = true;
    if (ts.isObjectLiteralElement(node) && node.name?.getText().replaceAll(/["']/g, "") === "enabled") found.push(node);
    ts.forEachChild(node, look);
  };
  look(given);
  return isWhole ? [given] : found;
}

/** Whether a parameter is one of a function handed to a call: `rows.map((row) => …)`. */
function isInACallback(parameter: ts.ParameterDeclaration): boolean {
  let at: ts.Node = parameter.parent;
  while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent;
  return ts.isCallExpression(at.parent);
}

/** Whether a hook, one it uses, or a class any of them extends asks a context, or uses what has no source to read. */
function usesAContext(hook: ts.ClassLikeDeclaration, resolve: Resolver, seen = new Set<ts.Node>()): boolean {
  if (seen.has(hook)) return false;
  seen.add(hook);
  const look = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node) && isThisUse(node) && node.arguments[0] !== undefined) {
      const used = hookNamed(node.arguments[0]);
      if (!resolve.fromPackage(used, "@ramonda/query")) {
        const source = classNamed(used, resolve);
        if (source === undefined || usesAContext(source, resolve, seen)) return true;
      }
    }
    return ts.forEachChild(node, (child) => look(child) || undefined) === true;
  };
  return [hook, ...heritage(hook, resolve)].some(look);
}
