import ts from "typescript";
import type { PropTest } from "../graph";
import { contains, hookNamed, isThisUse, memberName, thisMemberWritten, writesUnder } from "../syntax";
import { unwrap } from "./follow-value";
import { classNamed, isOwnProps } from "./first-render";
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

  const holds = (written: ts.Expression, wanted: boolean): When => {
    const expression = unwrap(written);
    const literal = literalOf(expression);
    if (literal !== undefined) return Boolean(literal.value) === wanted ? ALWAYS : "never";
    if (ts.isPrefixUnaryExpression(expression) && expression.operator === ts.SyntaxKind.ExclamationToken) {
      return holds(expression.operand, !wanted);
    }
    const prop = propRead(expression, resolve);
    if (prop !== undefined) return [{ prop, set: wanted }];
    if (ts.isBinaryExpression(expression)) {
      const { left, right, operatorToken } = expression;
      const isAnd = operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      if (isAnd || operatorToken.kind === ts.SyntaxKind.BarBarToken) {
        const [one, other] = [holds(left, wanted), holds(right, wanted)];
        if (isAnd === wanted) return join(one, other);
        // Either is enough, and only one that may always be needs no words of its own.
        if (one === "never") return other;
        if (other === "never") return one;
        return isAlways(one) || isAlways(other) ? ALWAYS : "app";
      }
      const isEqual = EQUAL.has(operatorToken.kind);
      if (isEqual || UNEQUAL.has(operatorToken.kind)) {
        const same = isLiteral(left, right) ?? isLiteral(right, left);
        if (same !== undefined) return [isEqual === wanted ? same : { ...same, not: true }];
      }
    }
    const held = constantOf(expression);
    if (held !== undefined) return holds(held, wanted);
    return comesFromData(expression) ? ALWAYS : "app";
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
    return comesFromData(subject) ? ALWAYS : "app";
  };

  /**
   * Whether what this comes to is decided by data of the component's own: a field it writes, what it awaits, a query.
   * One word of the app's in it, and it is not.
   */
  const comesFromData = (root: ts.Expression): boolean => {
    let isData = false;
    let isApps = false;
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

    const lookAtName = (name: ts.Identifier, isWrite: boolean): void => {
      const declared = resolve(name)?.declarations?.[0];
      if (declared === undefined) return;
      if (ts.isParameter(declared)) {
        const list = rows.get(declared);
        if (list !== undefined) look(list, false);
        else if (ts.isConstructorDeclaration(declared.parent)) isApps = true;
        else if (isWrite) isData = true;
        // One of a callback in the expression itself holds what the call around it was given.
        else if (!contains(root, declared)) isApps = true;
        return;
      }
      let at: ts.Node = declared;
      const keys: string[] = [];
      while (ts.isBindingElement(at)) {
        keys.unshift((at.propertyName ?? at.name).getText());
        at = at.parent.parent;
      }
      if (ts.isParameter(at)) {
        const list = rows.get(at);
        if (list !== undefined) look(list, false);
        else if (isWrite) isData = true;
        else isApps = true;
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
        else look(body, false);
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
      for (const one of chain) {
        writesUnder(one, false, (target) => {
          const written =
            isPrivate && ts.isPropertyAccessExpression(target) ? target.name.text : thisMemberWritten(target);
          if (written !== name) return;
          isData = true;
          let to: ts.Node = target;
          while (!ts.isBinaryExpression(to) && !ts.isStatement(to)) to = to.parent;
          if (ts.isBinaryExpression(to)) look(to.right, true);
        });
      }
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

    look(root, false);
    return isData && !isApps;
  };

  const atTag = (when: readonly PropTest[], opening: ts.JsxOpeningLikeElement): When =>
    when.reduce<When>((all, test) => join(all, oneAtTag(test, opening)), ALWAYS);

  const oneAtTag = (test: PropTest, opening: ts.JsxOpeningLikeElement): When => {
    const given = attributeOf(opening, test.prop);
    if (given === "unread") return "app";
    const { literal, expression } = given;
    if (literal !== undefined) return passes(test, literal.value) ? ALWAYS : "never";
    if (expression === undefined) return "app";
    if (isAlwaysTruthy(expression)) return test.set === undefined ? "app" : test.set ? ALWAYS : "never";
    const prop = propRead(expression, resolve);
    if (prop !== undefined) return [{ ...test, prop }];
    if (test.set !== true) return "app";
    // `href={this.url}`: whoever hands one over means it to be there.
    const isTruthy = holds(expression, true);
    return isTruthy === "app" ? ALWAYS : isTruthy;
  };

  return { holds, isCase, atTag };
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
  return typeof left !== "string" && left.every((test) => test.set === true);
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
  return isOwnProps(from.initializer, resolve) ? key.text : undefined;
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

function usesAContext(hook: ts.ClassLikeDeclaration, resolve: Resolver): boolean {
  const look = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node) && isThisUse(node) && node.arguments[0] !== undefined) {
      const used = hookNamed(node.arguments[0]);
      if (!resolve.fromPackage(used, "@ramonda/query") && classNamed(used, resolve) === undefined) return true;
    }
    return ts.forEachChild(node, (child) => look(child) || undefined) === true;
  };
  return look(hook);
}

function hasNoBody(member: ts.ClassElement): boolean {
  return ts.isMethodDeclaration(member) && member.body === undefined;
}
