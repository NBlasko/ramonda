import ts from "typescript";
import type { PropTest } from "../graph";
import { contains, hookNamed, isThisUse, memberName, thisMemberWritten, writesUnder } from "../syntax";
import { unwrap } from "./follow-value";
import { classNamed, isOwnProps } from "./first-render";
import { leaves } from "./guard-walk";
import { hasDecorator, heritage } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * When a component shows a part of its markup, as far as the app that uses it can tell.
 *
 * `this.user ? <a /> : <button />` may show the link at any moment, so the link counts as given: an `<a>` around the
 * component is wrong the day the data comes. `this.props.href ? <a /> : <button />` is for the app to say, and it says
 * so on the tag: `<Action href="/x" />` gives a link, and `<Action />` a button.
 *
 * - a list of tests — it shows when each of them holds of the props. An empty one: it may show whatever the app wrote.
 * - `"app"` — the app has a say in it that cannot be read: `this.props.items.length > 3`, a field filled from a prop, a
 *   context, which is how a component asks what it stands in. Nothing is claimed.
 * - `"never"` — the tests rule each other out.
 */
export type When = readonly PropTest[] | "app" | "never";

export const ALWAYS: When = [];

/** Both hold. */
export function join(one: When, other: When): When {
  if (one === "never" || other === "never") return "never";
  if (one === "app" || other === "app") return "app";
  const all = [...one];
  for (const test of other) {
    if (all.some((known) => isSame(known, test))) continue;
    if (all.some((known) => rulesOut(known, test) || rulesOut(test, known))) return "never";
    all.push(test);
  }
  return all;
}

/** Either of them. Where neither says the other, it takes both to say, and that is not written down. */
export function or(one: When, other: When): When {
  if (one === "never") return other;
  if (other === "never") return one;
  if (one === "app" || other === "app") return "app";
  const says = (all: readonly PropTest[], few: readonly PropTest[]): boolean =>
    few.every((test) => all.some((known) => isSame(known, test)));
  if (says(one, other)) return other;
  return says(other, one) ? one : "app";
}

const isSame = (one: PropTest, other: PropTest): boolean => JSON.stringify(one) === JSON.stringify(other);

function rulesOut(one: PropTest, other: PropTest): boolean {
  if (one.prop !== other.prop) return false;
  if (one.set !== undefined && other.set !== undefined) return one.set !== other.set;
  if ("is" in one && "is" in other) return one.is === other.is ? one.not !== other.not : !one.not && !other.not;
  return one.set !== undefined && "is" in other && !other.not && Boolean(other.is) !== one.set;
}

/** Reads conditions as they stand in the code of one class. */
export interface Conditions {
  /** When this expression is truthy, or falsy where `wanted` is `false`. */
  holds(expression: ts.Expression, wanted: boolean): When;
  /** When this expression is neither `null` nor `undefined`, or is, where `wanted` is `false`: `a ?? b`. */
  isGiven(expression: ts.Expression, wanted: boolean): When;
  /** When this expression is one of a `switch`'s cases, or none of them for `default`. */
  isCase(subject: ts.Expression, among: readonly ts.Expression[], isDefault: boolean): When;
  /** What tests of a component's props come to where this tag shows it, as tests of the props of the class around. */
  atTag(when: readonly PropTest[], opening: ts.JsxOpeningLikeElement): When;
}

type Literal = string | number | boolean | null;

/**
 * `rows` holds the list each row callback's parameter comes from: `row(item)` of `list(this.items, this.row)`.
 */
export function conditionsIn(
  cls: ts.ClassLikeDeclaration | undefined,
  resolve: Resolver,
  rows: ReadonlyMap<ts.Node, ts.Expression> = new Map(),
): Conditions {
  const chain = cls === undefined ? [] : [cls, ...heritage(cls, resolve)];

  /** `isWrite`: where a field is written, and a parameter is an event or an answer. */
  const holds = (written: ts.Expression, wanted: boolean, isWrite = false): When => {
    const expression = unwrap(written);
    const literal = literalOf(expression);
    if (literal !== undefined) return Boolean(literal.value) === wanted ? ALWAYS : "never";
    if (ts.isPrefixUnaryExpression(expression) && expression.operator === ts.SyntaxKind.ExclamationToken) {
      return holds(expression.operand, !wanted, isWrite);
    }
    const prop = propRead(expression, resolve);
    if (prop !== undefined) return [{ prop, set: wanted }];
    if (ts.isBinaryExpression(expression)) {
      const { left, right, operatorToken } = expression;
      const isAnd = operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      if (isAnd || operatorToken.kind === ts.SyntaxKind.BarBarToken) {
        const [one, other] = [holds(left, wanted, isWrite), holds(right, wanted, isWrite)];
        if (isAnd === wanted) return join(one, other);
        return isAlways(one) || isAlways(other) ? ALWAYS : or(one, other);
      }
      const isEqual = EQUAL.has(operatorToken.kind);
      if (isEqual || UNEQUAL.has(operatorToken.kind)) {
        const same = isLiteral(left, right) ?? isLiteral(right, left);
        if (same !== undefined) return [isEqual === wanted ? same : { ...same, not: true }];
      }
    }
    const held = constantOf(expression);
    if (held !== undefined) return holds(held, wanted, isWrite);
    return whenData(expression, isWrite);
  };

  const isGiven = (written: ts.Expression, wanted: boolean): When => {
    const expression = unwrap(written);
    const prop = propRead(expression, resolve);
    if (prop !== undefined) return [{ prop, is: null, ...(wanted ? { not: true } : {}) }];
    return whenData(expression);
  };

  /** `this.props.kind === "link"`, and `=== undefined`, which is `null` here. */
  const isLiteral = (side: ts.Expression, against: ts.Expression): PropTest | undefined => {
    const prop = propRead(unwrap(side), resolve);
    const literal = literalOf(unwrap(against));
    if (prop === undefined || literal === undefined || against.kind === ts.SyntaxKind.NullKeyword) return undefined;
    return { prop, is: literal.value };
  };

  /** What a `const` of the same function holds. */
  const constantOf = (expression: ts.Expression): ts.Expression | undefined => {
    if (!ts.isIdentifier(expression)) return undefined;
    const declared = resolve(expression)?.declarations?.[0];
    if (declared === undefined || !ts.isVariableDeclaration(declared)) return undefined;
    const isConst = (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0;
    return isConst && !contains(declared, expression) ? declared.initializer : undefined;
  };

  const isCase = (subject: ts.Expression, among: readonly ts.Expression[], isDefault: boolean): When => {
    const tests = among.map((one) => isLiteral(subject, one));
    if (tests.every((one) => one !== undefined)) {
      if (isDefault) return tests.reduce<When>((all, one) => join(all, [{ ...one, not: true }]), ALWAYS);
      if (tests.length === 1) return tests;
    }
    return whenData(subject);
  };

  /** The conditions being read, as a field may be written under one that asks about itself. */
  const asked = new Set<ts.Node>();

  /**
   * When data of the component's own may bring this about: a field it writes, what it awaits, a query. One word of the
   * app's in it, and that is not known. A field written only while a prop holds waits for that prop.
   */
  const whenData = (root: ts.Expression, isInAWrite = false): When => {
    if (asked.has(root)) return ALWAYS;
    asked.add(root);
    const when = readData(root, isInAWrite);
    asked.delete(root);
    return when;
  };

  const readData = (root: ts.Expression, isInAWrite: boolean): When => {
    let isData = false;
    let isApps = false;
    let when: When = ALWAYS;
    /** What was looked into, whose own callbacks are given what the call around them was. */
    const read: ts.Node[] = [root];
    const seen = new Set<ts.Node>();

    /** `isWrite`: in the value a field is given, where a parameter is an event or an answer. */
    const look = (node: ts.Node, isWrite: boolean): void => {
      if (isApps || seen.has(node)) return;
      seen.add(node);
      if (ts.isAwaitExpression(node)) {
        isData = true;
        return;
      }
      if (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword) {
        isApps = true;
        return;
      }
      if (ts.isPropertyAccessExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ThisKeyword) lookAtMember(node.name.text);
        else look(node.expression, isWrite);
        return;
      }
      if (ts.isIdentifier(node)) {
        lookAtName(node, isWrite);
        return;
      }
      if (ts.isPropertyAssignment(node)) {
        look(node.initializer, isWrite);
        return;
      }
      if (ts.isParameter(node) || ts.isTypeNode(node)) return;
      ts.forEachChild(node, (child) => look(child, isWrite));
    };

    const lookAtParameter = (parameter: ts.ParameterDeclaration, isWrite: boolean): void => {
      const list = rows.get(parameter);
      if (list !== undefined) {
        look(list, false);
        return;
      }
      if (read.some((one) => contains(one, parameter))) return;
      if (!isWrite || ts.isConstructorDeclaration(parameter.parent)) {
        isApps = true;
        return;
      }
      const call = callHanded(parameter.parent);
      if (call !== undefined) {
        isData = true;
        // An answer, whatever was asked with. Any other callback is given what it was called on: `items.forEach(…)`.
        if (!isAnswered(call)) look(call.expression, false);
        return;
      }
      const member = memberOf(parameter.parent);
      if (member !== undefined && hasDecorator(member, "watchProp", resolve)) {
        isApps = true;
        return;
      }
      const at = parameter.parent.parameters.indexOf(parameter);
      const uses = member === undefined ? [] : usesOf(member);
      for (const use of uses) {
        const given = callOf(use)?.arguments[at];
        if (given !== undefined) look(given, true);
      }
      // A handler: what it is given is an event.
      if (uses.length === 0 || uses.some((use) => callOf(use) === undefined)) isData = true;
    };

    const lookAtName = (name: ts.Identifier, isWrite: boolean): void => {
      const declared = resolve(name)?.declarations?.[0];
      if (declared === undefined) return;
      let at: ts.Node = declared;
      const keys: string[] = [];
      while (ts.isBindingElement(at)) {
        keys.unshift((at.propertyName ?? at.name).getText());
        at = at.parent.parent;
      }
      if (ts.isParameter(at)) {
        lookAtParameter(at, isWrite);
        return;
      }
      if (!ts.isVariableDeclaration(at)) return;
      // A constant of a whole file is the same for every app and every moment.
      if (ts.isSourceFile(at.parent.parent.parent)) return;
      if ((ts.getCombinedNodeFlags(at) & ts.NodeFlags.Const) === 0) isApps = true;
      else if (at.initializer?.kind === ts.SyntaxKind.ThisKeyword && keys[0] !== undefined) lookAtMember(keys[0]);
      else if (at.initializer !== undefined) look(at.initializer, isWrite);
      // `for (const one of rows)`.
      else isApps = true;
    };

    const lookAtMember = (name: string): void => {
      if (name === "props") {
        isApps = true;
        return;
      }
      const member = chain
        .flatMap((one) => [...one.members])
        .find((one) => memberName(one) === name && !ts.isSetAccessorDeclaration(one) && !hasNoBody(one));
      if (member === undefined) {
        isApps = true;
        return;
      }
      if (seen.has(member)) return;
      seen.add(member);
      if (!ts.isPropertyDeclaration(member)) {
        const { body } = member as ts.MethodDeclaration | ts.GetAccessorDeclaration;
        if (body === undefined) isApps = true;
        else {
          read.push(body);
          look(body, false);
        }
        return;
      }
      const made = member.initializer && unwrap(member.initializer);
      if (made !== undefined && ts.isCallExpression(made) && isThisUse(made)) {
        lookAtHook(made);
        return;
      }
      if (made !== undefined) look(made, false);
      // It is there to change, whoever writes it: a form's model is written through a lens.
      if (hasDecorator(member, "state", resolve) || hasDecorator(member, "persist", resolve)) isData = true;
      const isPrivate = ts.isPrivateIdentifier(member.name);
      let whenWritten: When = "never";
      for (const one of chain) {
        writesUnder(one, false, (target) => {
          const written =
            isPrivate && ts.isPropertyAccessExpression(target) ? target.name.text : thisMemberWritten(target);
          if (written !== name) return;
          isData = true;
          whenWritten = or(whenWritten, guardsOf(target));
          let to: ts.Node = target;
          while (!ts.isBinaryExpression(to) && !ts.isStatement(to)) to = to.parent;
          if (ts.isBinaryExpression(to)) look(to.right, true);
        });
      }
      if (whenWritten !== "never") when = join(when, whenWritten);
    };

    /** A query answers with the server's data. Any other hook is read only where its source is there. */
    const lookAtHook = (use: ts.CallExpression): void => {
      const hook = use.arguments[0] && hookNamed(use.arguments[0]);
      if (hook !== undefined && resolve.fromPackage(hook, "@ramonda/query")) {
        isData = true;
        return;
      }
      const source = hook && classNamed(hook, resolve);
      // Not a class: the consumer of a context, which may say what the component stands in.
      if (source === undefined || usesAContext(source, resolve)) {
        isApps = true;
        return;
      }
      isData = true;
      for (const one of use.arguments.slice(1)) look(one, false);
    };

    look(root, isInAWrite);
    return isData && !isApps ? when : "app";
  };

  /** The method, or the field holding a function, that this function is. */
  const memberOf = (fn: ts.Node): ts.ClassElement | undefined => {
    if (ts.isMethodDeclaration(fn) && ts.isClassLike(fn.parent)) return fn;
    let at = fn;
    while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
    return ts.isPropertyDeclaration(at.parent) && at.parent.initializer === at ? at.parent : undefined;
  };

  /** Every place these classes read a member through `this`. */
  const usesOf = (member: ts.ClassElement): ts.PropertyAccessExpression[] => {
    const name = memberName(member);
    const found: ts.PropertyAccessExpression[] = [];
    const look = (node: ts.Node): void => {
      const isIt = ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword;
      if (isIt && node.name.text === name) found.push(node);
      ts.forEachChild(node, look);
    };
    if (name !== undefined) for (const one of chain) look(one);
    return found;
  };

  /** The methods whose callers are being read, as one may call itself. */
  const climbed = new Set<ts.Node>();

  /** When the code reaches this place, by the conditions around it and around each call of the method it is in. */
  const guardsOf = (place: ts.Node): When => {
    let when: When = ALWAYS;
    let at = place;
    while (at.parent !== undefined && !ts.isClassLike(at.parent)) {
      const { parent } = at;
      if (ts.isIfStatement(parent) || ts.isConditionalExpression(parent)) {
        const [condition, yes] = ts.isIfStatement(parent)
          ? [parent.expression, parent.thenStatement]
          : [parent.condition, parent.whenTrue];
        if (at !== condition) when = join(when, holds(condition, at === yes, true));
      } else if (ts.isBinaryExpression(parent) && at === parent.right) {
        const { kind } = parent.operatorToken;
        if (kind === ts.SyntaxKind.AmpersandAmpersandToken) when = join(when, holds(parent.left, true, true));
        if (kind === ts.SyntaxKind.BarBarToken) when = join(when, holds(parent.left, false, true));
      } else if (ts.isCaseClause(parent) && at !== parent.expression) {
        when = join(when, whenData(parent.parent.parent.expression, true));
      } else if (ts.isBlock(parent)) {
        for (const before of parent.statements) {
          if (before === at) break;
          const isPast = ts.isIfStatement(before) && leaves(before.thenStatement);
          if (isPast) when = join(when, holds(before.expression, false, true));
        }
      } else if (ts.isCallExpression(parent) && at !== parent.expression && !isAnswered(parent)) {
        // `this.props.items.forEach((one) => { this.on = true; })` runs only for an item.
        const isCallback = ts.isArrowFunction(at) || ts.isFunctionExpression(at);
        const on =
          isCallback && ts.isPropertyAccessExpression(parent.expression) ? parent.expression.expression : undefined;
        if (on !== undefined && isOwnPropsRead(on, resolve)) when = "app";
      } else if (ts.isForOfStatement(parent) && isOwnPropsRead(parent.expression, resolve)) when = "app";
      at = parent;
    }
    const method = at;
    if (!ts.isMethodDeclaration(method) || climbed.has(method)) return when;
    if (hasDecorator(method, "watchProp", resolve)) return "app";
    const uses = usesOf(method);
    const isOnlyCalled = uses.length > 0 && uses.every((use) => callOf(use) !== undefined);
    if (!isOnlyCalled || (ts.getDecorators(method) ?? []).length > 0) return when;
    climbed.add(method);
    const called = uses.reduce<When>((all, use) => or(all, guardsOf(use)), "never");
    climbed.delete(method);
    return join(when, called);
  };

  const atTag = (when: readonly PropTest[], opening: ts.JsxOpeningLikeElement): When =>
    when.reduce<When>((all, test) => join(all, oneAtTag(test, opening)), ALWAYS);

  const oneAtTag = (test: PropTest, opening: ts.JsxOpeningLikeElement): When => {
    const given = attributeOf(opening, test.prop);
    if (given === "unread") return "app";
    const { literal, expression } = given;
    if (literal !== undefined) return passes(test, literal.value) ? ALWAYS : "never";
    if (expression === undefined) return "app";
    if (isAlwaysTruthy(expression)) {
      if (test.set !== undefined) return test.set ? ALWAYS : "never";
      return isPresence(test) ? ALWAYS : test.is === null ? "never" : "app";
    }
    const prop = propRead(expression, resolve);
    if (prop !== undefined) return [{ ...test, prop }];
    if (!isPresence(test)) return "app";
    const isThere = test.set === true ? holds(expression, true) : isGiven(expression, true);
    // `href={urlOf(one)}`: nothing says what it is made of, and its type says it is there.
    return isThere === "app" && resolve.isSurelyThere(expression) ? ALWAYS : isThere;
  };

  return { holds, isGiven, isCase, atTag };
}

/**
 * Whether what stands under these tests may show where this tag is written. What rests on a prop of the class the tag
 * is written in is taken to come, `href={this.props.url}`, and to say it is missing is the app's.
 */
export function mayShow(when: readonly PropTest[] | undefined, opening: ts.JsxOpeningLikeElement, resolve: Resolver) {
  if (when === undefined || when.length === 0) return true;
  let at: ts.Node | undefined = opening;
  while (at !== undefined && !ts.isClassLike(at)) at = at.parent;
  const left = conditionsIn(at, resolve).atTag(when, opening);
  return typeof left !== "string" && left.every(isPresence);
}

/** It asks for the prop to be there, and no more. */
function isPresence(test: PropTest): boolean {
  return test.set === true || (test.is === null && test.not === true);
}

/** The call a function is written in as an argument: `load().then((user) => …)`. */
function callHanded(fn: ts.Node): ts.CallExpression | undefined {
  let at = fn;
  while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent;
  const call = at.parent;
  return ts.isCallExpression(call) && call.arguments.some((one) => one === at) ? call : undefined;
}

/** The call of this very member: `this.set(on)`. */
function callOf(use: ts.Expression): ts.CallExpression | undefined {
  return ts.isCallExpression(use.parent) && use.parent.expression === use ? use.parent : undefined;
}

const ANSWERS: ReadonlySet<string> = new Set(["then", "catch", "finally"]);

function isAnswered(call: ts.CallExpression): boolean {
  return ts.isPropertyAccessExpression(call.expression) && ANSWERS.has(call.expression.name.text);
}

/** Whether a prop is read somewhere in this. */
function isOwnPropsRead(node: ts.Node, resolve: Resolver): boolean {
  if (ts.isExpression(node) && isOwnProps(node, resolve)) return true;
  return ts.forEachChild(node, (child) => isOwnPropsRead(child, resolve) || undefined) === true;
}

const EQUAL: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
]);
const UNEQUAL: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

function isAlways(when: When): boolean {
  return typeof when !== "string" && when.length === 0;
}

function passes(test: PropTest, value: Literal): boolean {
  if (test.set !== undefined) return Boolean(value) === test.set;
  return (value === test.is) !== (test.not === true);
}

/** `undefined` reads as `null`: a graph is JSON. */
function literalOf(node: ts.Expression): { value: Literal } | undefined {
  if (ts.isStringLiteralLike(node)) return { value: node.text };
  if (ts.isNumericLiteral(node)) return { value: Number(node.text) };
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { value: true };
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { value: false };
  const isMissing = node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === "undefined");
  return isMissing ? { value: null } : undefined;
}

/** Markup, a function, an object, and text that has some of its own written: `` `/users/${id}` ``. */
function isAlwaysTruthy(node: ts.Expression): boolean {
  return (
    ts.isJsxElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isArrayLiteralExpression(node) ||
    (ts.isTemplateExpression(node) &&
      (node.head.text !== "" || node.templateSpans.some((span) => span.literal.text !== "")))
  );
}

/** The prop this reads: `this.props.href`, or a name it was taken out under. One with a default is not it. */
function propRead(node: ts.Expression, resolve: Resolver): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return isOwnProps(node.expression, resolve) ? node.name.text : undefined;
  if (!ts.isIdentifier(node)) return undefined;
  const declared = resolve(node)?.declarations?.[0];
  if (declared === undefined || !ts.isBindingElement(declared)) return undefined;
  const from = declared.parent.parent;
  const isPlain =
    declared.initializer === undefined && declared.dotDotDotToken === undefined && ts.isIdentifier(declared.name);
  const key = declared.propertyName ?? declared.name;
  if (!isPlain || !ts.isIdentifier(key) || !ts.isVariableDeclaration(from) || from.initializer === undefined) {
    return undefined;
  }
  // A `let` may hold another by then.
  const isConst = (ts.getCombinedNodeFlags(from) & ts.NodeFlags.Const) !== 0;
  return isConst && isOwnProps(from.initializer, resolve) ? key.text : undefined;
}

type Written = { literal?: { value: Literal }; expression?: ts.Expression };

/** What a tag gives this prop, and `"unread"` where a spread may. */
function attributeOf(opening: ts.JsxOpeningLikeElement, prop: string): Written | "unread" {
  if (prop === "children" && ts.isJsxOpeningElement(opening)) {
    const shown = opening.parent.children.filter((one) =>
      ts.isJsxText(one) ? one.text.trim() !== "" : !ts.isJsxExpression(one) || one.expression !== undefined,
    );
    if (shown.some((one) => !ts.isJsxExpression(one))) return { literal: { value: true } };
    if (shown.length > 0) return "unread";
  }
  let found: Written = { literal: { value: null } };
  let isRead = true;
  for (const one of opening.attributes.properties) {
    if (ts.isJsxSpreadAttribute(one)) isRead = false;
    else if (one.name.getText() === prop) {
      isRead = true;
      const { initializer } = one;
      if (initializer === undefined) found = { literal: { value: true } };
      else if (ts.isStringLiteral(initializer)) found = { literal: { value: initializer.text } };
      else if (ts.isJsxExpression(initializer) && initializer.expression !== undefined) {
        const expression = unwrap(initializer.expression);
        const literal = literalOf(expression);
        found = literal === undefined ? { expression } : { literal };
      } else found = {};
    }
  }
  return isRead ? found : "unread";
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

function hasNoBody(member: ts.ClassElement): boolean {
  return ts.isMethodDeclaration(member) && member.body === undefined;
}
