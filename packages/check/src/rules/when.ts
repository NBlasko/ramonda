import ts from "typescript";
import type { PropTest } from "../graph";
import { contains, memberName } from "../syntax";
import { unwrap } from "./follow-value";
import { isOwnProps } from "./first-render";
import { leaves } from "./guard-walk";
import { leavesSomewhere, ownDataOf } from "./own-data";
import { heritage } from "./render-reach";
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

/**
 * A test of data of the component's own is held under a name no prop has, so that `this.on` and `!this.on` rule each
 * other out while a class is read. Outside it says nothing, and {@link ofProps} takes it away.
 */
const OWN = "= ";

const isOfOwnData = (test: PropTest): boolean => test.prop.startsWith(OWN);

export const ofProps = (when: readonly PropTest[]): PropTest[] => when.filter((test) => !isOfOwnData(test));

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

/** Either of them: what both say. Where each asks more of the props, it takes both to say, and that is not written. */
export function or(one: When, other: When): When {
  if (one === "never") return other;
  if (other === "never") return one;
  if (one === "app" || other === "app") return "app";
  const without = (all: readonly PropTest[], these: readonly PropTest[]): PropTest[] =>
    all.filter((test) => !these.some((known) => isSame(known, test)));
  const isFree = [without(one, other), without(other, one)].some((more) => ofProps(more).length === 0);
  return isFree ? without(one, without(one, other)) : "app";
}

/**
 * Whether what two tags rest on is known to hold at once. `<Wrap link={!this.url}><Action href={this.url} /></Wrap>`
 * never shows both, and two conditions may rule each other out by more ways than can be read. So one of them has to be
 * free of any, or the two have to say the same.
 */
export function mayMeet(one: readonly PropTest[], other: readonly PropTest[]): boolean {
  const says = (all: readonly PropTest[], few: readonly PropTest[]): boolean =>
    few.every((test) => all.some((known) => isSame(known, test)));
  return says(one, other) || says(other, one);
}

/**
 * Whether what a tag rests on may hold where these do: `<Show on={this.on}>` between it and the tag around. They need
 * not say the same, as the two are not what is wrong. They may only not be about one thing.
 */
export function mayPass(passed: readonly PropTest[], when: readonly PropTest[]): boolean {
  if (join(passed, when) === "never") return false;
  const names = (test: PropTest): string[] =>
    isOfOwnData(test) ? (test.prop.match(/this\.[\w$]+|@\d+/g) ?? []) : [`props.${test.prop}`];
  return !passed.some((test) =>
    when.some((other) => !isSame(test, other) && names(test).some((name) => names(other).includes(name))),
  );
}

/** Something that has to hold, and is not known: it is like no other. */
export const UNSAID: readonly PropTest[] = [{ prop: `${OWN}?`, set: undefined }];

const isSame = (one: PropTest, other: PropTest): boolean =>
  one.prop !== `${OWN}?` && JSON.stringify(one) === JSON.stringify(other);

const numbers = new WeakMap<ts.Node, number>();
let last = 0;

/** A number of its own for each local, whatever its name. */
function numberOf(local: ts.Node): number {
  const number = numbers.get(local) ?? ++last;
  numbers.set(local, number);
  return number;
}

/** Follows the name of a value in the question whether it is `null`. */
const IS_NULL = " === null";

function rulesOut(one: PropTest, other: PropTest): boolean {
  // What is `null` is not truthy, and is equal to nothing else.
  if (one.set === true && one.prop === `${other.prop}${IS_NULL}`) {
    return other.set === true || ("is" in other && !other.not && other.is !== null);
  }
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
  /** When this expression is one of these cases of a `switch`, or none of them for `default`. `written` is all. */
  isCase(
    subject: ts.Expression,
    among: readonly ts.Expression[],
    isDefault: boolean,
    written: readonly ts.Expression[],
  ): When;
  /** What tests of a component's props come to where this tag shows it, as tests of the props of the class around. */
  atTag(when: readonly PropTest[], opening: ts.JsxOpeningLikeElement): When;
}

type Literal = string | number | boolean | null;

const known = new WeakMap<Resolver, WeakMap<ts.ClassLikeDeclaration, Conditions>>();

/** The conditions of the class a tag is written in, read once a run. */
function conditionsAt(cls: ts.ClassLikeDeclaration | undefined, resolve: Resolver): Conditions {
  if (cls === undefined) return conditionsIn(cls, resolve);
  const ofRun = known.get(resolve) ?? new WeakMap<ts.ClassLikeDeclaration, Conditions>();
  known.set(resolve, ofRun);
  const conditions = ofRun.get(cls) ?? conditionsIn(cls, resolve);
  ofRun.set(cls, conditions);
  return conditions;
}

/**
 * `rows` holds the list each row callback's parameter comes from: `row(item)` of `list(this.items, this.row)`.
 */
export function conditionsIn(
  cls: ts.ClassLikeDeclaration | undefined,
  resolve: Resolver,
  rows: ReadonlyMap<ts.Node, ts.Expression> = new Map(),
): Conditions {
  const chain = cls === undefined ? [] : [cls, ...heritage(cls, resolve)];
  const isOwnData = ownDataOf(cls, resolve, rows);
  const whenData = (value: ts.Expression, test: Omit<PropTest, "prop">): When =>
    isOwnData(value) ? [{ prop: `${OWN}${nameOf(value)}`, ...test }] : "app";

  const whenNull = (value: ts.Expression, is: boolean): When =>
    isOwnData(value) ? [{ prop: `${OWN}${nameOf(value)}${IS_NULL}`, set: is }] : "app";

  /**
   * `url` of `const { url } = this` is `this.url`. Any other local goes by where it is written too: two may have one
   * name.
   */
  const nameOf = (value: ts.Expression): string => {
    const locals: string[] = [];
    const look = (node: ts.Node): void => {
      const [local] = ts.isIdentifier(node) ? (resolve(node)?.declarations ?? []) : [];
      const isLocal = local !== undefined && (ts.isVariableDeclaration(local) || ts.isParameter(local));
      if (isLocal || (local !== undefined && ts.isBindingElement(local))) {
        locals.push(`@${numberOf(local)}`);
      }
      ts.forEachChild(node, look);
    };
    look(value);
    const declared = ts.isIdentifier(value) ? resolve(value)?.declarations?.[0] : undefined;
    const from = declared && ts.isBindingElement(declared) ? declared.parent.parent : undefined;
    const isOfThis = from !== undefined && ts.isVariableDeclaration(from) && isThis(from.initializer);
    return isOfThis
      ? `this.${((declared as ts.BindingElement).propertyName ?? (declared as ts.BindingElement).name).getText()}`
      : [value.getText(), ...locals].join(" ");
  };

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
        return or(one, other);
      }
      // `==` takes `"1"` for `1`, and is left alone.
      const isEqual = operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken;
      if (isEqual || operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
        const same = isLiteral(left, right) ?? isLiteral(right, left);
        if (same !== undefined) return [isEqual === wanted ? same : { ...same, not: true }];
        const literal = literalOf(unwrap(right));
        // `null` is not `undefined`, and here both are one: the whole question is the name then.
        if (literal?.isNull === true) return whenNull(unwrap(left), isEqual === wanted);
        if (literal !== undefined) {
          return whenData(unwrap(left), { is: literal.value, ...(isEqual === wanted ? {} : { not: true }) });
        }
      }
    }
    const held = constantOf(expression);
    if (held !== undefined && !followed.has(held)) {
      followed.add(held);
      const when = holds(held, wanted);
      followed.delete(held);
      return when;
    }
    return whenData(expression, { set: wanted });
  };

  const isGiven = (written: ts.Expression, wanted: boolean): When => {
    const expression = unwrap(written);
    const prop = propRead(expression, resolve);
    const test = { is: null, ...(wanted ? { not: true } : {}) };
    return prop === undefined ? whenData(expression, test) : [{ prop, ...test }];
  };

  /** One the app hands over is taken to have something in it, or it would not. */
  const isFilled = (written: ts.Expression): When => {
    const list = unwrap(written);
    const prop = propRead(list, resolve);
    if (prop !== undefined) return [{ prop, set: true, rows: true }];
    if (ts.isArrayLiteralExpression(list)) {
      if (list.elements.some((one) => !ts.isSpreadElement(one))) return ALWAYS;
      return anyFilled(list.elements.map((one) => (one as ts.SpreadElement).expression));
    }
    // `Object.entries(this.props.map)`, `Array.from(rows)`.
    const [of] = ts.isCallExpression(list) ? list.arguments : [];
    const maker =
      ts.isCallExpression(list) && ts.isPropertyAccessExpression(list.expression) && list.expression.expression;
    if (of !== undefined && maker && ["Object", "Array"].includes(maker.getText())) return isFilled(of);
    if (ts.isBinaryExpression(list)) {
      const isAnd = list.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      return isAnd ? join(holds(list.left, true), isFilled(list.right)) : anyFilled([list.left, list.right]);
    }
    if (ts.isCallExpression(list) && ts.isPropertyAccessExpression(list.expression)) {
      const { name, expression } = list.expression;
      if (name.text === "concat") return anyFilled([expression, ...list.arguments]);
      if (PARTS.has(name.text)) return isFilled(expression);
      if (name.text === "filter" || name.text === "slice") {
        const from = isFilled(expression);
        // One the app hands over is meant to show, and of any other the part taken out may be none of it.
        const isOfAProp = typeof from !== "string" && from.length > 0 && ofProps(from).length === from.length;
        return isOfAProp ? from : whenData(list, { set: true });
      }
    }
    const held = constantOf(list);
    if (held !== undefined && !followed.has(held)) {
      followed.add(held);
      const when = isFilled(held);
      followed.delete(held);
      return when;
    }
    return whenData(list, { set: true });
  };

  /** Where one of several lists is enough. `[]` or `{}`, written to fall back on, adds nothing. */
  const anyFilled = (lists: readonly ts.Expression[]): When => {
    const some = lists.filter((one) => !isEmptyLiteral(one));
    return some.length === 0 ? "app" : some.map(isFilled).reduce(or, "never");
  };

  /** `this.props.kind === "link"`, and `=== undefined`, which is `null` here. */
  const isLiteral = (side: ts.Expression, against: ts.Expression): PropTest | undefined => {
    const prop = propRead(unwrap(side), resolve);
    const literal = literalOf(unwrap(against));
    if (prop === undefined || literal === undefined || against.kind === ts.SyntaxKind.NullKeyword) return undefined;
    return { prop, is: literal.value };
  };

  /** What a `const` holds, and what a getter or a `@compute` answers when that is all there is to it. */
  const constantOf = (written: ts.Expression): ts.Expression | undefined => {
    const expression = ts.isCallExpression(written) ? written.expression : written;
    if (ts.isPropertyAccessExpression(expression) && isThis(expression.expression)) {
      const isIt = (one: ts.ClassElement): boolean =>
        memberName(one) === expression.name.text &&
        (ts.isCallExpression(written) ? ts.isMethodDeclaration(one) : ts.isGetAccessorDeclaration(one));
      const member = chain.flatMap((one) => one.members.filter(isIt))[0] as ts.MethodDeclaration | undefined;
      const [only, ...more] = member?.parameters.length === 0 ? (member.body?.statements ?? []) : [];
      return only !== undefined && more.length === 0 && ts.isReturnStatement(only) ? only.expression : undefined;
    }
    if (!ts.isIdentifier(written)) return undefined;
    const declared = resolve(written)?.declarations?.[0];
    if (declared === undefined || !ts.isVariableDeclaration(declared)) return undefined;
    const isConst = (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0;
    return isConst && !contains(declared, written) ? declared.initializer : undefined;
  };

  const isCase: Conditions["isCase"] = (subject, among, isDefault, written) => {
    const tests = among.map((one) => isLiteral(subject, one));
    if (tests.every((one) => one !== undefined)) {
      if (isDefault) return tests.reduce<When>((all, one) => join(all, [{ ...one, not: true }]), ALWAYS);
      if (tests.length === 1) return tests;
    }
    // What it is not, one test for each, and for several cases of one body also which they are.
    const value = unwrap(subject);
    const others = isDefault ? among : written.filter((one) => !among.includes(one));
    const isNot = (one: ts.Expression): When => {
      const literal = literalOf(unwrap(one));
      if (literal === undefined) return ALWAYS;
      return literal.isNull === true ? whenNull(value, false) : whenData(value, { is: literal.value, not: true });
    };
    const [only] = among;
    if (!isDefault && among.length === 1 && only !== undefined) {
      const literal = literalOf(unwrap(only));
      if (literal !== undefined) return literal.isNull ? whenNull(value, true) : whenData(value, { is: literal.value });
    }
    const which = `${isDefault ? "none" : "one"} of ${among.map((one) => one.getText()).join()}`;
    const itself: When = isOwnData(value) ? [{ prop: `${OWN}${nameOf(value)} ${which}`, set: true }] : "app";
    return others.map(isNot).reduce(join, itself);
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
    // It is truthy, and a list with nothing in it shows no row.
    if (ts.isArrayLiteralExpression(expression) && expression.elements.length === 0) {
      return test.set === false ? "never" : "app";
    }
    if (isAlwaysTruthy(expression)) {
      if (test.set !== undefined) return test.set ? ALWAYS : "never";
      return isPresence(test) ? ALWAYS : test.is === null ? "never" : "app";
    }
    const prop = propRead(expression, resolve);
    if (prop !== undefined) return [{ ...test, prop }];
    if (!isPresence(test)) return "app";
    const isThere = test.set === true ? holds(expression, true) : isGiven(expression, true);
    // `href={urlOf(one)}`: nothing says what it is made of, and its type says it is there. Nobody hands over a list
    // to show no row of it, so one is there whatever its type.
    const isSure =
      isThere === "app" &&
      !mayBeEmpty(expression, test.rows === true) &&
      (test.rows === true || resolve.isSurelyThere(expression));
    return isSure ? ALWAYS : isThere;
  };

  /** `isIn ? "" : url` is of the type `string`, and says that there may be none. */
  const mayBeEmpty = (written: ts.Expression, isList: boolean): boolean => {
    const expression = unwrap(written);
    const literal = literalOf(expression);
    if (literal !== undefined) return Boolean(literal.value) === false;
    if (ts.isConditionalExpression(expression)) {
      return mayBeEmpty(expression.whenTrue, isList) || mayBeEmpty(expression.whenFalse, isList);
    }
    if (ts.isBinaryExpression(expression)) {
      // `rows ?? []` is written for the type, or for a list that is on its way.
      if (isList && isEmptyLiteral(expression.right)) return mayBeEmpty(expression.left, isList);
      return mayBeEmpty(expression.left, isList) || mayBeEmpty(expression.right, isList);
    }
    if (isList && ts.isArrayLiteralExpression(expression)) return expression.elements.length === 0;
    // A `let` may have been given another on the way.
    const declared = ts.isIdentifier(expression) ? resolve(expression)?.declarations?.[0] : undefined;
    const isLet = declared !== undefined && ts.isVariableDeclaration(declared);
    if (!isList && isLet && (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) === 0) return true;
    const held = constantOf(expression);
    if (held === undefined || followed.has(held)) return false;
    followed.add(held);
    const isEmpty = mayBeEmpty(held, isList);
    followed.delete(held);
    return isEmpty;
  };

  return { holds, isGiven, isFilled, isCase, atTag };
}

/** What gives a list with something in it for one that has. */
const PARTS: ReadonlySet<string> = new Set(["toSorted", "toReversed", "sort", "reverse", "flat", "flatMap", "map"]);

/**
 * What has to hold for what stands under these tests to show where this tag is written, or `undefined` where it may
 * not. What rests on a prop of the class the tag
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
): readonly PropTest[] | undefined {
  if (when === undefined || when.length === 0) return [];
  let at: ts.Node | undefined = opening;
  while (at !== undefined && !ts.isClassLike(at)) at = at.parent;
  const conditions = conditionsAt(at, resolve);
  const left = conditions.atTag(when, opening);
  if (typeof left === "string" || !ofProps(left).every(isPresence)) return undefined;

  const given = when.flatMap((test) => {
    const written = attributeOf(opening, test.prop);
    return written === "unread" || written.expression === undefined ? [] : [written.expression];
  });
  const asked = given.flatMap((one) => [...namesIn(one, resolve)]);
  for (const { condition, wanted } of conditionsAround(shown)) {
    if (wanted !== undefined && join(left, conditions.holds(condition, wanted)) === "never") return undefined;
    // `this.user && <Box href={this.user.url} />` asks for the same thing the tag needs.
    const isForIt = wanted === true && isAName(condition) && given.some((one) => isNamedIn(one, condition.getText()));
    const names = namesIn(condition, resolve);
    if (!isForIt && asked.some((name) => names.has(name))) return undefined;
  }
  return left;
}

/** `[]` and `{}`. */
function isEmptyLiteral(written: ts.Expression): boolean {
  const list = unwrap(written);
  if (ts.isObjectLiteralExpression(list)) return list.properties.length === 0;
  return ts.isArrayLiteralExpression(list) && list.elements.length === 0;
}

function isThis(node: ts.Node | undefined): boolean {
  return node?.kind === ts.SyntaxKind.ThisKeyword;
}

function isAName(node: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(node)) return isAName(node.expression);
  return ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword;
}

/** Whether this is written in there, on its own or as the start of a longer name. */
function isNamedIn(node: ts.Node, text: string): boolean {
  return node.getText() === text || ts.forEachChild(node, (child) => isNamedIn(child, text) || undefined) === true;
}

/** One an element stands under. Without `wanted` it has a say, and which one is not read. */
interface Asked {
  condition: ts.Expression;
  wanted?: boolean;
}

/** Where each class reads its own members: `this.card()`. */
const readIn = new WeakMap<ts.Node, Map<string, ts.Node[]>>();

function readsOf(cls: ts.Node, name: string): readonly ts.Node[] {
  let reads = readIn.get(cls);
  if (reads === undefined) {
    const found = new Map<string, ts.Node[]>();
    (function look(node: ts.Node): void {
      if (ts.isPropertyAccessExpression(node) && isThis(node.expression)) {
        found.set(node.name.text, [...(found.get(node.name.text) ?? []), node]);
      }
      ts.forEachChild(node, look);
    })(cls);
    reads = found;
    readIn.set(cls, reads);
  }
  return reads.get(name) ?? [];
}

/**
 * Every condition an element stands under in the member it is written in, and those each read of that member stands
 * under.
 */
function conditionsAround(shown: ts.Node, seen = new Set<ts.Node>()): Asked[] {
  const found: Asked[] = [];
  const add = (written: ts.Expression, isWanted?: boolean): void => {
    let [condition, wanted] = [unwrap(written), isWanted];
    while (ts.isPrefixUnaryExpression(condition) && condition.operator === ts.SyntaxKind.ExclamationToken) {
      condition = unwrap(condition.operand);
      wanted = wanted === undefined ? undefined : !wanted;
    }
    found.push({ condition, ...(wanted === undefined ? {} : { wanted }) });
  };
  /** A statement that may have ended the run before the element is reached. */
  const passed = (before: ts.Node): void => {
    if (ts.isIfStatement(before)) {
      if (leaves(before.thenStatement)) return add(before.expression, false);
      if (before.elseStatement && leaves(before.elseStatement)) return add(before.expression, true);
    }
    if (ts.isIfStatement(before) || ts.isSwitchStatement(before)) add(before.expression);
    ts.forEachChild(before, (child) => {
      if (!ts.isFunctionLike(child) && !ts.isClassLike(child)) passed(child);
    });
  };
  let at = shown;
  for (; at.parent !== undefined && !ts.isClassLike(at.parent); at = at.parent) {
    const { parent } = at;
    if (ts.isConditionalExpression(parent) && at !== parent.condition) {
      add(parent.condition, at === parent.whenTrue);
    } else if (ts.isIfStatement(parent) && at !== parent.expression) {
      add(parent.expression, at === parent.thenStatement);
    } else if (ts.isBinaryExpression(parent) && at === parent.right) {
      add(parent.left, parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken);
    } else if (ts.isBlock(parent) || ts.isCaseOrDefaultClause(parent)) {
      if (!ts.isBlock(parent)) add(parent.parent.parent.expression);
      for (const before of parent.statements) {
        if (before === at) break;
        if (leavesSomewhere(before)) passed(before);
      }
    }
  }
  const name = at.parent !== undefined && ts.isClassElement(at) ? memberName(at) : undefined;
  if (name === undefined || seen.has(at)) return found;
  seen.add(at);
  return [...found, ...readsOf(at.parent, name).flatMap((read) => conditionsAround(read, seen))];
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
      if (!isThis(node.expression)) look(node.expression);
      else {
        found.add(`this.${node.name.text}`);
        // A getter, or a method: what it reads.
        const member = resolve(node.name)?.declarations?.[0];
        if (member !== undefined && !ts.isPropertyDeclaration(member) && !seen.has(member)) {
          seen.add(member);
          for (const one of namesIn(member, resolve, seen)) found.add(one);
        }
      }
      return;
    }
    if (ts.isIdentifier(node)) {
      const declared = resolve(node)?.declarations?.[0];
      if (declared === undefined || seen.has(declared)) return;
      seen.add(declared);
      found.add(node.text);
      let from: ts.Node = declared;
      while (ts.isBindingElement(from)) from = from.parent.parent;
      if (ts.isBindingElement(declared)) found.add(`this.${(declared.propertyName ?? declared.name).getText()}`);
      const held = ts.isVariableDeclaration(from) ? from.initializer : undefined;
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
