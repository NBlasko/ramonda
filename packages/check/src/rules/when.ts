import ts from "typescript";
import type { PropTest } from "../graph";
import { contains } from "../syntax";
import { unwrap } from "./follow-value";
import { isOwnProps } from "./first-render";
import { leaves } from "./guard-walk";
import { ownDataOf } from "./own-data";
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
  /** When this list has something in it. */
  isFilled(list: ts.Expression): When;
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
  const isOwnData = ownDataOf(cls, resolve, rows);
  const whenData = (value: ts.Expression): When => (isOwnData(value) ? ALWAYS : "app");

  /** The constants being followed: two may name each other. */
  const followed = new Set<ts.Node>();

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
        return isAlways(one) || isAlways(other) ? ALWAYS : or(one, other);
      }
      // `==` takes `"1"` for `1`, and is left alone.
      const isEqual = operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken;
      if (isEqual || operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
        const same = isLiteral(left, right) ?? isLiteral(right, left);
        if (same !== undefined) return [isEqual === wanted ? same : { ...same, not: true }];
      }
    }
    const held = constantOf(expression);
    if (held !== undefined && !followed.has(held)) {
      followed.add(held);
      const when = holds(held, wanted);
      followed.delete(held);
      return when;
    }
    return whenData(expression);
  };

  const isGiven = (written: ts.Expression, wanted: boolean): When => {
    const expression = unwrap(written);
    const prop = propRead(expression, resolve);
    if (prop !== undefined) return [{ prop, is: null, ...(wanted ? { not: true } : {}) }];
    return whenData(expression);
  };

  /** One the app hands over is taken to have something in it, or it would not. */
  const isFilled = (list: ts.Expression): When => {
    const prop = propRead(unwrap(list), resolve);
    return prop === undefined ? whenData(list) : [{ prop, set: true }];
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

  const atTag = (when: readonly PropTest[], opening: ts.JsxOpeningLikeElement): When =>
    when.reduce<When>((all, test) => join(all, oneAtTag(test, opening)), ALWAYS);

  const oneAtTag = (test: PropTest, opening: ts.JsxOpeningLikeElement): When => {
    const given = attributeOf(opening, test.prop);
    if (given === "unread") return "app";
    const { literal, expression } = given;
    // `null` is not `undefined`, and a test does not say which it asks for.
    if (literal?.isNull === true && test.is === null) return "app";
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

  return { holds, isGiven, isFilled, isCase, atTag };
}

/**
 * Whether what stands under these tests may show where this tag is written. What rests on a prop of the class the tag
 * is written in is taken to come, `href={this.props.url}`, and to say it is missing is the app's.
 *
 * `shown` is the element asked about: the tag, or one between its tags. It may stand under a condition that asks what
 * the tag was given, `<Wrap on={this.on}>{this.on ? <p /> : <a />}</Wrap>`, and then the two rule each other out.
 */
export function mayShow(
  when: readonly PropTest[] | undefined,
  opening: ts.JsxOpeningLikeElement,
  resolve: Resolver,
  shown: ts.Node = opening,
): boolean {
  if (when === undefined || when.length === 0) return true;
  let at: ts.Node | undefined = opening;
  while (at !== undefined && !ts.isClassLike(at)) at = at.parent;
  const conditions = conditionsIn(at, resolve);
  const left = conditions.atTag(when, opening);
  if (typeof left === "string" || !left.every(isPresence)) return false;

  const asked = when.flatMap((test) => {
    const given = attributeOf(opening, test.prop);
    return given === "unread" || given.expression === undefined ? [] : [...namesIn(given.expression, resolve)];
  });
  for (const { condition, wanted } of conditionsAround(shown)) {
    if (join(left, conditions.holds(condition, wanted)) === "never") return false;
    // `this.user && <Box href={this.user.url} />` asks for the same thing the tag needs.
    const isForIt = wanted && isAName(unwrap(condition));
    const names = namesIn(condition, resolve);
    if (!isForIt && asked.some((name) => names.has(name))) return false;
  }
  return true;
}

function isAName(node: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(node)) return isAName(node.expression);
  return ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword;
}

/** Every condition an element stands under in the function it is written in. */
function conditionsAround(shown: ts.Node): { condition: ts.Expression; wanted: boolean }[] {
  const found: { condition: ts.Expression; wanted: boolean }[] = [];
  for (let at = shown; at.parent !== undefined && !ts.isClassLike(at.parent); at = at.parent) {
    const { parent } = at;
    if (ts.isConditionalExpression(parent) && at !== parent.condition) {
      found.push({ condition: parent.condition, wanted: at === parent.whenTrue });
    } else if (ts.isIfStatement(parent) && at !== parent.expression) {
      found.push({ condition: parent.expression, wanted: at === parent.thenStatement });
    } else if (ts.isBinaryExpression(parent) && at === parent.right) {
      const isAnd = parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      found.push({ condition: parent.left, wanted: isAnd });
    } else if (ts.isBlock(parent)) {
      for (const before of parent.statements) {
        if (before === at) break;
        if (ts.isIfStatement(before) && leaves(before.thenStatement)) {
          found.push({ condition: before.expression, wanted: false });
        }
      }
    }
  }
  return found;
}

/** What an expression is made of: `this.on`, `props.href`, a local by its name, and what a constant holds. */
function namesIn(root: ts.Node, resolve: Resolver, seen = new Set<ts.Node>()): Set<string> {
  const found = new Set<string>();
  const look = (node: ts.Node): void => {
    if (ts.isExpression(node)) {
      const prop = propRead(node, resolve);
      if (prop !== undefined) {
        found.add(`props.${prop}`);
        return;
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ThisKeyword) found.add(`this.${node.name.text}`);
      else look(node.expression);
      return;
    }
    if (ts.isIdentifier(node)) {
      const declared = resolve(node)?.declarations?.[0];
      if (declared === undefined || seen.has(declared)) return;
      seen.add(declared);
      found.add(node.text);
      const held = ts.isVariableDeclaration(declared) ? declared.initializer : undefined;
      if (held !== undefined) for (const one of namesIn(held, resolve, seen)) found.add(one);
      return;
    }
    ts.forEachChild(node, look);
  };
  look(root);
  return found;
}

/** It asks for the prop to be there, and no more. */
function isPresence(test: PropTest): boolean {
  return test.set === true || (test.is === null && test.not === true);
}

function isAlways(when: When): boolean {
  return typeof when !== "string" && when.length === 0;
}

function passes(test: PropTest, value: Literal): boolean {
  if (test.set !== undefined) return Boolean(value) === test.set;
  return (value === test.is) !== (test.not === true);
}

/** `undefined` reads as `null`: a graph is JSON. */
function literalOf(node: ts.Expression): Written["literal"] {
  if (ts.isStringLiteralLike(node)) return { value: node.text };
  if (ts.isNumericLiteral(node)) return { value: Number(node.text) };
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { value: true };
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { value: false };
  const isMissing = node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === "undefined");
  return isMissing ? { value: null, isNull: node.kind === ts.SyntaxKind.NullKeyword } : undefined;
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

type Written = { literal?: { value: Literal; isNull?: boolean }; expression?: ts.Expression };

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
