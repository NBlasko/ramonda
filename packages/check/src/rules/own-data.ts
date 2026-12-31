import ts from "typescript";
import { contains, hookNamed, isStatic, isThisUse, memberName, writesUnder } from "../syntax";
import { classNamed } from "./first-render";
import { unwrap } from "./follow-value";
import { hasDecorator, heritage } from "./render-reach";
import type { Resolver } from "./rule";
import { countStep } from "./steps";

/**
 * Whether a value is data of the component's own, which may come to be anything at any moment: `this.user`, filled by
 * what a server answers, `this.isOpen`, turned by a click.
 *
 * The other answer is that the app has a say in it, or that nothing is known. A prop reaches a field by more ways than
 * can be listed, a `@watchProp`, a method called with it, a button that only it shows. So the question is asked of the
 * whole component, and the other way round: its fields are its own when every prop in it is only shown, or is what a
 * server is asked with. The uses that are neither, and do nothing to a field, are the ones listed in {@link judge}. Any
 * other use of a prop, a context, or the component itself handed to a function, and nothing is said of any field.
 */
export type OwnData = (value: ts.Expression) => boolean;

/** `rows` holds the list each row callback's parameter comes from. */
export function ownDataOf(
  cls: ts.ClassLikeDeclaration | undefined,
  resolve: Resolver,
  rows: ReadonlyMap<ts.Node, ts.Expression>,
): OwnData {
  if (cls === undefined) return () => false;
  const master = masterOf(cls, resolve);
  return (value) => master.isOwn(value, rows);
}

interface Master {
  isOwn(value: ts.Expression, rows: ReadonlyMap<ts.Node, ts.Expression>): boolean;
}

const masters = new WeakMap<Resolver, WeakMap<ts.ClassLikeDeclaration, Master>>();

/** Read once a run for each class. */
function masterOf(cls: ts.ClassLikeDeclaration, resolve: Resolver): Master {
  let known = masters.get(resolve);
  if (known === undefined) {
    known = new WeakMap();
    masters.set(resolve, known);
  }
  let master = known.get(cls);
  if (master === undefined) {
    master = readMaster(cls, resolve);
    known.set(cls, master);
  }
  return master;
}

/** What may come of one use of something of the app's. */
type Use = "harmless" | "harmful";

function readMaster(cls: ts.ClassLikeDeclaration, resolve: Resolver): Master {
  countStep();
  const chain = ownChain(cls, resolve);
  const members = (chain ?? []).flatMap((one) => one.members.filter((member) => !isStatic(member)));
  const named = new Map<string, ts.ClassElement[]>();
  for (const one of members) {
    const name = memberName(one);
    if (name !== undefined) named.set(name, [...(named.get(name) ?? []), one]);
  }

  /** The members and the locals whose value has something of the app's in it. */
  const theirs = new Set<string | ts.Node>();
  /** Those of them that were not asked about yet. */
  const added: (string | ts.Node)[] = [];
  const mark = (one: string | ts.Node): void => {
    if (theirs.has(one)) return;
    theirs.add(one);
    added.push(one);
  };

  /**
   * The member a value is a part of: `rows` of `this.rows[0].name`, and of `row` where `const row = this.rows[0]`,
   * `const { rows: [row] } = this` or `for (const row of this.rows)`.
   */
  const rootOf = (target: ts.Expression, seen = new Set<ts.Node>()): string | undefined => {
    let at = unwrap(target);
    while (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at) || ts.isCallExpression(at)) {
      if (ts.isPropertyAccessExpression(at) && isTheComponent(at.expression)) return at.name.text;
      at = unwrap(at.expression);
    }
    const declared = ts.isIdentifier(at) ? resolve(at)?.declarations?.[0] : undefined;
    if (declared === undefined || seen.has(declared)) return undefined;
    seen.add(declared);
    let from: ts.Node = declared;
    let key: string | undefined;
    for (; ts.isBindingElement(from); from = from.parent.parent) key = (from.propertyName ?? from.name).getText();
    if (!ts.isVariableDeclaration(from) || !isLocal(from)) return undefined;
    const loop = from.parent.parent;
    const held = ts.isForOfStatement(loop) ? loop.expression : from.initializer;
    if (held === undefined) return undefined;
    return isTheComponent(unwrap(held)) ? key : rootOf(held, seen);
  };
  const isMember = (value: ts.Expression): boolean => {
    const root = rootOf(value);
    return root !== undefined && root !== "props";
  };
  /** A write to a local, `n += 1`, leaves what it was made of as it is. */
  const isWritten = (target: ts.Expression): boolean =>
    !ts.isIdentifier(unwrap(target)) && rootOf(target) !== undefined;

  /** Whether running this may change the component: it writes, or names a method that does. */
  const acting = new Map<ts.Node, boolean>();
  const acts = (node: ts.Node | undefined): boolean => {
    if (node === undefined) return false;
    const before = acting.get(node);
    if (before !== undefined) return before;
    countStep();
    // One that calls itself does what the rest of it does.
    acting.set(node, false);
    let isActing = false;
    writesUnder(node, false, (target) => {
      if (isWritten(target)) isActing = true;
    });
    const look = (at: ts.Node): void => {
      if (isActing) return;
      if (ts.isDeleteExpression(at) && isWritten(at.expression)) isActing = true;
      if (ts.isAwaitExpression(at) || (at.kind === ts.SyntaxKind.ThisKeyword && !isReadOff(at))) isActing = true;
      if (ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression)) {
        // `this.rows.push(row)`, and `this.session.open()`, which may do anything.
        const { name, expression } = at.expression;
        if (isMember(expression) && !ONLY_READS.has(name.text)) isActing = true;
      }
      // `this.show`, and `show` of `const { show } = this`.
      const isRead = ts.isPropertyAccessExpression(at)
        ? isTheComponent(at.expression)
        : ts.isIdentifier(at) && !isAName(at);
      const root = isRead ? rootOf(at as ts.Expression) : undefined;
      for (const one of root === undefined ? [] : (named.get(root) ?? [])) {
        if (functionOf(one) !== undefined && acts(one)) isActing = true;
      }
      const local = ts.isIdentifier(at) && !isAName(at) ? resolve(at)?.declarations?.[0] : undefined;
      if (local !== undefined && ts.isVariableDeclaration(local) && isLocal(local) && !contains(node, local)) {
        if (acts(local.initializer)) isActing = true;
      }
      ts.forEachChild(at, look);
    };
    look(node);
    acting.set(node, isActing);
    return isActing;
  };

  /**
   * Where a value goes, from where it is read. It is harmless where it is only shown, asked with, or compared to
   * decide what is shown, and where a name is given to it, which is then asked about in its turn.
   */
  const judge = (read: ts.Node): Use => {
    /** Whether a call was given it, and not one of the app's own. */
    let isGiven = false;
    for (let at = read; ; at = at.parent) {
      const { parent } = at;
      if (isOnlyPassedOn(parent) || isPlainOperator(parent)) {
        if (partsOf(parent).some((one) => one !== at && acts(one))) return "harmful";
        continue;
      }
      if (ts.isConditionalExpression(parent)) {
        if (at === parent.condition && (acts(parent.whenTrue) || acts(parent.whenFalse))) return "harmful";
        continue;
      }
      if (ts.isBinaryExpression(parent)) {
        const { kind } = parent.operatorToken;
        if (kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment) return "harmful";
        if (at === parent.left && acts(parent.right)) return "harmful";
        continue;
      }
      if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) {
        const isAskedWith = ASKED_WITH.has(parent.name.getText()) && isOfAQuery(parent);
        // A server is asked WITH it. Where it is what asks, `fetch: this.props.load`, the answer is the app's.
        if (isAskedWith) return isGiven || parent.name.getText() === "key" ? "harmless" : "harmful";
        continue;
      }
      if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
        if (at === parent.expression) {
          if ((parent.arguments ?? []).some(acts)) return "harmful";
          continue;
        }
        const others = (parent.arguments ?? []).filter((one) => one !== at);
        if (ts.isCallExpression(parent) && isThisUse(parent)) continue;
        isGiven ||= rootOf(parent.expression) !== "props";
        if (isMember(parent.expression) ? actsWhenCalled(parent.expression) : acts(parent.expression)) return "harmful";
        if (others.some(acts)) return "harmful";
        if (ts.isCallExpression(parent) && isAsked(parent)) return "harmless";
        continue;
      }
      if (ts.isJsxExpression(parent)) {
        if (!ts.isJsxAttribute(parent.parent)) return acts(attributesAround(parent)) ? "harmful" : "harmless";
        continue;
      }
      if (ts.isJsxAttribute(parent) || ts.isJsxSpreadAttribute(parent)) {
        const opening = parent.parent.parent;
        const isShown = ts.isJsxAttribute(parent) && isATag(opening.tagName) && ONLY_SHOWN.test(parent.name.getText());
        const whole = ts.isJsxOpeningElement(opening) ? opening.parent : opening;
        return !isShown && acts(whole) ? "harmful" : "harmless";
      }
      if (ts.isVariableDeclaration(parent)) {
        if ((ts.getCombinedNodeFlags(parent) & ts.NodeFlags.Const) === 0) return "harmful";
        nameEach(parent.name);
        return isGiven && acts(tryAround(parent)) ? "harmful" : "harmless";
      }
      if (ts.isArrowFunction(parent) || ts.isFunctionExpression(parent) || ts.isMethodDeclaration(parent)) continue;
      if (ts.isReturnStatement(parent)) {
        const fn = functionAround(parent);
        if (fn === undefined) return "harmful";
        if (ts.isClassLike(fn.parent)) return answers(fn as ts.ClassElement);
        if (ts.isFunctionDeclaration(fn) || fn.body === undefined) return "harmful";
        at = fn.body;
        continue;
      }
      if (ts.isPropertyDeclaration(parent)) return answers(parent);
      if (ts.isIfStatement(parent) || ts.isSwitchStatement(parent) || ts.isCaseClause(parent)) {
        const statement = ts.isCaseClause(parent) ? parent.parent.parent : parent;
        const fn = functionAround(parent);
        // Thrown, it ends whoever called as well.
        if (throwsSomewhere(statement)) return "harmful";
        // What comes after a return rests on it as well, so it is asked of the whole function.
        if (fn === undefined || acts(leavesSomewhere(statement) ? fn : statement)) return "harmful";
        if (!leavesSomewhere(statement)) return "harmless";
        if (ts.isClassLike(fn.parent)) return answers(fn as ts.ClassElement);
        if (fn.body === undefined) return "harmful";
        at = fn.body;
        continue;
      }
      if (ts.isForOfStatement(parent)) {
        if (acts(parent) || leavesSomewhere(parent)) return "harmful";
        if (!ts.isVariableDeclarationList(parent.initializer)) return "harmful";
        for (const one of parent.initializer.declarations) nameEach(one.name);
        return "harmless";
      }
      if (!ts.isExpressionStatement(parent)) return "harmful";
      // A call for what it does: `console.log(this.props.id)` does nothing here, `Object.assign(this.m, this.props.m)`
      // does.
      // Nor where it may throw, and what is caught writes.
      return isGiven && (holdsAMember(parent) || acts(tryAround(parent))) ? "harmful" : "harmless";
    }
  };

  /** Whether a field stands in it on its own, and not only a method, which is asked what it does. */
  const holdsAMember = (node: ts.Node): boolean => {
    const isRead = ts.isPropertyAccessExpression(node) || (ts.isIdentifier(node) && !isAName(node));
    const root = isRead ? rootOf(node) : undefined;
    const isField = root !== undefined && root !== "props" && !(named.get(root) ?? []).some(functionOf);
    return isField || ts.forEachChild(node, (child) => holdsAMember(child) || undefined) === true;
  };

  /** A member that answers with it is the app's as well, and what a render gives is only shown. */
  const answers = (member: ts.ClassElement): Use => {
    const name = memberName(member);
    if (name === undefined) return "harmful";
    if (name !== "render") mark(name);
    return "harmless";
  };

  const nameEach = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) mark(name.parent);
    else for (const one of name.elements) if (ts.isBindingElement(one)) nameEach(one.name);
  };

  /** Every place that reads this member, or this local. */
  const readsOf = (one: string | ts.Node): ts.Node[] => {
    const found: ts.Node[] = [];
    const text = typeof one === "string" ? one : (one as ts.VariableDeclaration | ts.BindingElement).name.getText();
    const look = (node: ts.Node): void => {
      if (typeof one === "string") {
        if (ts.isPropertyAccessExpression(node) && node.name.text === text && isTheComponent(node.expression)) {
          found.push(node);
        }
        if (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText() === text) {
          const from = node.parent.parent;
          const isOfThis = ts.isVariableDeclaration(from) && from.initializer?.kind === ts.SyntaxKind.ThisKeyword;
          if (isOfThis) nameEach(node.name);
        }
      } else if (ts.isIdentifier(node) && node.text === text && !isAName(node)) {
        // The name in `{ enabled }` is the member's, and there is only one in reach to be meant.
        const isIt = ts.isShorthandPropertyAssignment(node.parent) || resolve(node)?.declarations?.[0] === one;
        if (isIt) found.push(node);
      }
      ts.forEachChild(node, look);
    };
    if (typeof one === "string") for (const member of members) look(member);
    else look(functionAround(one) ?? one);
    return found;
  };

  /** `this`, and the name a hook's props callback has for it. */
  const isTheComponent = (node: ts.Expression): boolean => {
    if (node.kind === ts.SyntaxKind.ThisKeyword) return true;
    const declared = ts.isIdentifier(node) ? resolve(node)?.declarations?.[0] : undefined;
    return declared !== undefined && ts.isParameter(declared) && isOfAUse(declared);
  };

  /** Whether each prop, and all that is made of one, comes to nothing but what the page shows. */
  const isItsOwn = (): boolean => {
    if (chain === undefined) return false;
    let isFree = true;
    const look = (node: ts.Node): void => {
      if (node.kind === ts.SyntaxKind.SuperKeyword && !ts.isCallExpression(node.parent)) isFree = false;
      if (node.kind === ts.SyntaxKind.ThisKeyword && !isReadOff(node)) {
        const isForwarded =
          ts.isCallExpression(node.parent) && resolve.coreName(node.parent.expression) === "forwarded";
        if (!isForwarded || judge(node) === "harmful") isFree = false;
      }
      // The component a hook is given by name may be handed on from there.
      if (ts.isIdentifier(node) && !ts.isParameter(node.parent) && !isReadOff(node) && isTheComponent(node))
        isFree = false;
      ts.forEachChild(node, look);
    };
    mark("props");
    for (const one of members) {
      look(one);
      if (hasDecorator(one, "watchProp", resolve) && acts(one)) isFree = false;
      if (ts.isConstructorDeclaration(one) && usesItsParameters(one)) isFree = false;
      const made = ts.isPropertyDeclaration(one) && one.initializer !== undefined ? unwrap(one.initializer) : undefined;
      const name = memberName(one);
      const isAHook = made !== undefined && ts.isCallExpression(made) && isThisUse(made);
      if (isAHook && name !== undefined && !isReadable(made, resolve)) mark(name);
    }
    for (let one = added.pop(); isFree && one !== undefined; one = added.pop()) {
      if (readsOf(one).some((read) => judge(read) === "harmful")) isFree = false;
    }
    return isFree;
  };

  let isFree: boolean | undefined;

  /** Whether anything ever writes this field. */
  const changes = new Map<string, boolean>();
  const isChanged = (name: string, fields: readonly ts.PropertyDeclaration[]): boolean => {
    const before = changes.get(name);
    if (before !== undefined) return before;
    const isIt = (node: ts.Node): boolean =>
      (ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        MUTATES.has(node.expression.name.text) &&
        rootOf(node.expression.expression) === name) ||
      (ts.isDeleteExpression(node) && isWritten(node.expression) && rootOf(node.expression) === name) ||
      ts.forEachChild(node, (child) => isIt(child) || undefined) === true;
    let is = fields.some((one) => hasDecorator(one, "state", resolve) || hasDecorator(one, "persist", resolve));
    for (const one of members) {
      writesUnder(one, false, (target) => {
        if (isWritten(target) && rootOf(target) === name) is = true;
      });
      is ||= isIt(one);
    }
    changes.set(name, is);
    return is;
  };

  const isOwn: Master["isOwn"] = (value, rows) => {
    isFree ??= isItsOwn();
    if (!isFree) return false;
    let isData = false;
    let isTheirs = false;
    const seen = new Set<string | ts.Node>();

    const lookAtMember = (name: string): void => {
      if (seen.has(name)) return;
      seen.add(name);
      const all = named.get(name) ?? [];
      if (theirs.has(name) || all.length === 0) isTheirs = true;
      const fields = all.filter(ts.isPropertyDeclaration);
      for (const one of all) {
        const made = ts.isPropertyDeclaration(one) ? one.initializer && unwrap(one.initializer) : undefined;
        if (made !== undefined && ts.isCallExpression(made) && isThisUse(made)) isData = true;
        else if (!ts.isPropertyDeclaration(one)) look(one);
        else if (made !== undefined) look(made);
      }
      if (fields.length > 0 && isChanged(name, fields)) isData = true;
    };

    const look = (node: ts.Node): void => {
      if (ts.isTypeNode(node)) return;
      if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) {
        lookAtMember(node.name.text);
        return;
      }
      if (ts.isIdentifier(node) && !isAName(node)) lookAtName(node);
      ts.forEachChild(node, look);
    };

    const lookAtName = (name: ts.Identifier): void => {
      const declared = resolve(name)?.declarations?.[0];
      if (declared === undefined || seen.has(declared)) return;
      seen.add(declared);
      if (theirs.has(declared)) isTheirs = true;
      const keys: string[] = [];
      let at: ts.Node = declared;
      for (; ts.isBindingElement(at); at = at.parent.parent) keys.unshift((at.propertyName ?? at.name).getText());
      if (ts.isParameter(at)) {
        const list = rows.get(at);
        if (list !== undefined) look(list);
        // One of a callback inside what is asked about is given what the call around it was.
        else if (
          ![value, ...seen].some(
            (one) => typeof one !== "string" && contains(one, at) && one !== at && one !== declared,
          )
        ) {
          isTheirs = !isInACallback(at) || isTheirs;
        }
        return;
      }
      if (!ts.isVariableDeclaration(at) || !isLocal(at)) return;
      const isConst = (ts.getCombinedNodeFlags(at) & ts.NodeFlags.Const) !== 0;
      if (!isConst || at.initializer === undefined) isTheirs = true;
      else if (at.initializer.kind === ts.SyntaxKind.ThisKeyword && keys[0] !== undefined) lookAtMember(keys[0]);
      else look(at.initializer);
    };

    look(value);
    return isData && !isTheirs;
  };

  return { isOwn };

  /** `this.set(…)` does what the method does, and `this.session.open(…)` may do anything. */
  function actsWhenCalled(callee: ts.Expression): boolean {
    const at = unwrap(callee);
    if (ts.isIdentifier(at)) return acts(at) || !named.has(rootOf(at) ?? "");
    if (!ts.isPropertyAccessExpression(at)) return true;
    if (isTheComponent(at.expression)) return acts(at) || !named.has(at.name.text);
    return !ONLY_READS.has(at.name.text);
  }

  /** The tag around a value shown between its tags, when a component may do more with it than show it. */
  function attributesAround(shown: ts.JsxExpression): ts.Node | undefined {
    const around = ts.isJsxElement(shown.parent) ? shown.parent.openingElement : undefined;
    return around === undefined || isATag(around.tagName) ? undefined : around;
  }

  /** Whether this stands in what a query is given. */
  function isOfAQuery(node: ts.Node): boolean {
    for (let at = node; at.parent !== undefined && !ts.isClassLike(at); at = at.parent) {
      const call = at.parent;
      if (ts.isCallExpression(call) && isThisUse(call)) {
        const hook = call.arguments[0] && hookNamed(call.arguments[0]);
        return hook !== undefined && resolve.fromPackage(hook, "@ramonda/query");
      }
    }
    return false;
  }
}

/** The class and those of the app it extends, up to core's own, or `undefined` when one between them has no source. */
function ownChain(cls: ts.ClassLikeDeclaration, resolve: Resolver): ts.ClassLikeDeclaration[] | undefined {
  const chain: ts.ClassLikeDeclaration[] = [];
  for (const one of [cls, ...heritage(cls, resolve)]) {
    chain.push(one);
    const base = one.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
    if (base === undefined) return chain;
    const name = resolve.coreName(base.expression);
    if (name === "Component" || name === "Hook") return chain;
  }
  return undefined;
}

/**
 * Whether what a hook holds can be told from its source: it is a query, or a class of the app's that is its own master
 * and asks no context, which may say what the component stands in.
 */
function isReadable(use: ts.CallExpression, resolve: Resolver): boolean {
  const hook = use.arguments[0] && hookNamed(use.arguments[0]);
  if (hook === undefined) return false;
  if (resolve.fromPackage(hook, "@ramonda/query")) return true;
  const source = classNamed(hook, resolve);
  return source !== undefined && !usesAContext(source, resolve);
}

/** Whether a hook, one it uses, or a class any of them extends asks a context, or uses what has no source to read. */
function usesAContext(hook: ts.ClassLikeDeclaration, resolve: Resolver, seen = new Set<ts.Node>()): boolean {
  if (seen.has(hook)) return false;
  seen.add(hook);
  const chain = ownChain(hook, resolve);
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
  return chain === undefined || chain.some(look);
}

/** The options of a query that say what is asked, and not what is shown or whether it is asked at all. */
const ASKED_WITH: ReadonlySet<string> = new Set(["key", "fetch"]);

/** What changes the thing it is called on. */
const MUTATES: ReadonlySet<string> = new Set(
  "push pop shift unshift splice sort reverse fill copyWithin set add delete clear".split(" "),
);

/** What is called on a value of any kind and leaves it as it is. */
const ONLY_READS: ReadonlySet<string> = new Set(
  (
    "map filter find findIndex findLast some every includes indexOf at slice concat join flat flatMap reduce keys " +
    "values entries has get toString toFixed toUpperCase toLowerCase trim split startsWith endsWith replace " +
    "replaceAll padStart padEnd toLocaleString toSorted toReversed"
  ).split(" "),
);

/** `this.name`, and `const { name } = this`. Anything else done with the component may do anything. */
function isReadOff(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return true;
  if (!ts.isVariableDeclaration(parent) || !ts.isObjectBindingPattern(parent.name)) return false;
  return parent.name.elements.every((one) => one.dotDotDotToken === undefined);
}

/** A method, an accessor, or a field that holds a function. */
function functionOf(member: ts.ClassElement): ts.Node | undefined {
  if (ts.isMethodDeclaration(member) || ts.isAccessor(member)) return member.body;
  const held = ts.isPropertyDeclaration(member) && member.initializer ? unwrap(member.initializer) : undefined;
  return held !== undefined && (ts.isArrowFunction(held) || ts.isFunctionExpression(held)) ? held : undefined;
}

function functionAround(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  let at = node.parent;
  while (at !== undefined && !ts.isFunctionLike(at) && !ts.isClassLike(at)) at = at.parent;
  return at !== undefined && ts.isFunctionLike(at) ? (at as ts.FunctionLikeDeclaration) : undefined;
}

/** The `try` a statement stands in, in its own function. */
function tryAround(node: ts.Node): ts.Node | undefined {
  for (let at = node; at.parent !== undefined && !ts.isFunctionLike(at); at = at.parent) {
    if (ts.isTryStatement(at.parent) && at === at.parent.tryBlock) return at.parent;
  }
  return undefined;
}

function throwsSomewhere(node: ts.Node): boolean {
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  return ts.isThrowStatement(node) || ts.forEachChild(node, (child) => throwsSomewhere(child) || undefined) === true;
}

/** A name that says which member is meant, and is not itself a value. */
function isAName(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) return parent.name === node;
  if (ts.isBindingElement(parent)) return parent.name === node || parent.propertyName === node;
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent)) return parent.name === node;
  return ts.isJsxAttribute(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent);
}

function isLocal(declared: ts.VariableDeclaration): boolean {
  return ts.isVariableDeclarationList(declared.parent) && !ts.isSourceFile(declared.parent.parent.parent);
}

/** Parentheses, casts, and the literals, spreads and templates a value is put in on its way. */
function isOnlyPassedOn(node: ts.Node): boolean {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isSpreadElement(node) ||
    ts.isSpreadAssignment(node) ||
    ts.isTemplateExpression(node) ||
    ts.isTemplateSpan(node) ||
    ts.isAwaitExpression(node)
  );
}

/** What stands beside each other in a literal, and goes together wherever it goes. */
function partsOf(node: ts.Node): readonly ts.Node[] {
  if (ts.isObjectLiteralExpression(node)) return node.properties;
  return ts.isArrayLiteralExpression(node) ? node.elements : [];
}

/** The attributes that leave a tag as easy to press or to type in: `hidden`, `readonly` and `style` do not. */
const ONLY_SHOWN =
  /^(class|className|id|key|title|alt|src|href|placeholder|name|for|htmlFor|label|role|lang|aria-.*|data-.*)$/;

function isPlainOperator(node: ts.Node): boolean {
  if (ts.isTypeOfExpression(node) || ts.isVoidExpression(node)) return true;
  if (!ts.isPrefixUnaryExpression(node)) return false;
  return node.operator !== ts.SyntaxKind.PlusPlusToken && node.operator !== ts.SyntaxKind.MinusMinusToken;
}

const ANSWERS: ReadonlySet<string> = new Set(["then", "catch", "finally"]);

/** A call whose answer is waited for: `await load(id)`, `load(id).then(…)`. `Promise` itself asks nobody. */
function isAsked(call: ts.CallExpression): boolean {
  const { expression } = call;
  if (ts.isPropertyAccessExpression(expression)) {
    if (ANSWERS.has(expression.name.text) || expression.expression.getText() === "Promise") return false;
  }
  let at: ts.Node = call.parent;
  while (ts.isParenthesizedExpression(at)) at = at.parent;
  return ts.isAwaitExpression(at) || (ts.isPropertyAccessExpression(at) && ANSWERS.has(at.name.text));
}

/** The component a hook's props callback is given: `this.use(Sheet, (self) => ({ … }))`. */
function isOfAUse(parameter: ts.ParameterDeclaration): boolean {
  const callback = parameter.parent;
  if (callback.parameters[0] !== parameter) return false;
  let at: ts.Node = callback;
  while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent;
  return ts.isCallExpression(at.parent) && isThisUse(at.parent);
}

/** Whether a parameter is one of a function handed to a call: `rows.map((row) => …)`. */
function isInACallback(parameter: ts.ParameterDeclaration): boolean {
  let at: ts.Node = parameter.parent;
  while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent;
  return ts.isCallExpression(at.parent);
}

/** Whether a constructor does more with what it is given than hand it to `super`. */
function usesItsParameters(made: ts.ConstructorDeclaration): boolean {
  if (made.parameters.some((one) => !ts.isIdentifier(one.name))) return true;
  const names = new Set(made.parameters.map((one) => one.name.getText()));
  const uses = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) return false;
    if (ts.isIdentifier(node) && names.has(node.text) && !isAName(node)) return true;
    return ts.forEachChild(node, (child) => uses(child) || undefined) === true;
  };
  return made.body !== undefined && uses(made.body);
}

/** `<button>`, and not `<Button>`. */
function isATag(name: ts.JsxTagNameExpression): boolean {
  return ts.isIdentifier(name) && /^[a-z]/.test(name.text);
}

/**
 * Whether a statement may end the run it stands in, somewhere in it: a return, a throw, a break. One that only ends a
 * loop or a `switch` written in the statement does not.
 */
export function leavesSomewhere(node: ts.Node, isLoop = false, isSwitch = false): boolean {
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true;
  if (ts.isContinueStatement(node)) return !isLoop || node.label !== undefined;
  if (ts.isBreakStatement(node)) return !(isLoop || isSwitch) || node.label !== undefined;
  const isIn = isLoop || ts.isIterationStatement(node, false);
  const ends = isSwitch || ts.isSwitchStatement(node);
  return ts.forEachChild(node, (child) => leavesSomewhere(child, isIn, ends) || undefined) === true;
}
