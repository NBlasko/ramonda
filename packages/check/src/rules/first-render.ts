import ts from "typescript";
import { hookNamed, invokedOnTheSpot, isStatic, isThisUse, memberName } from "../syntax";
import { propsCallbackOf } from "./props-callback";
import { heritage, walkRenders } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * What a server render SURELY runs: the classes it surely builds, and in each of them the code on no
 * branch.
 *
 * `walkRenders` answers "what can a render reach", which is right for a fault that is one wherever it
 * runs — a clock, a state write. A browser global is not one of those: the documented way to show
 * something only a browser knows is `this.isClient ? <RealChart /> : <Skeleton />`, and inside
 * `RealChart` reading `window.innerWidth` is correct. So here every condition ends the walk, whatever
 * it is about, and a loop and a row callback are conditions too: the server's list may be empty. A class
 * counts only when a route table or a server entry (`renderPage(<App />)`) holds its tag, or a class that
 * counts writes it on no branch.
 *
 * ## The one condition that is not one
 *
 * `typeof window !== "undefined"` HOLDS on the server: `@ramonda/server` installs a `window`, because a
 * server render builds real elements. Measured with `installDom`: `window` and `document` are objects,
 * and `window.innerWidth` is `undefined`. So that guard keeps nothing out and is walked through.
 *
 * ## What it does not follow, and says nothing about
 *
 * A component behind `lazy()`, a tag or markup held in a variable, markup handed over in a prop, and a
 * member read off another hook (`this.viewport.width`). Each is a miss and not a wrong report.
 */
export interface FirstRender {
  /** Whether a server render surely builds this class itself, and not only one that extends it. */
  builds(cls: ts.ClassLikeDeclaration): boolean;
  /** What a rule has reported: two classes over one base run the same line. */
  reported: Set<ts.Node>;
}

/**
 * What `@ramonda/core` starts a server render with, or `hydrateRoot`, the browser's half of the same story:
 * a project that hydrates was rendered on a server by definition.
 */
export const SERVER_ENTRIES: ReadonlySet<string> = new Set([
  "renderToString",
  "renderPage",
  "renderStatic",
  "hydrateRoot",
]);

/** The names a guard asks about that a server render has, so asking proves nothing. */
const THERE_ON_THE_SERVER: ReadonlySet<string> = new Set(["window", "document", "navigator", "globalThis"]);

/** What a condition answers during a server render, when it is one that can be known. */
function onTheServer(condition: ts.Expression): boolean | undefined {
  if (ts.isParenthesizedExpression(condition)) return onTheServer(condition.expression);
  if (ts.isPrefixUnaryExpression(condition) && condition.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = onTheServer(condition.operand);
    return inner === undefined ? undefined : !inner;
  }
  if (!ts.isBinaryExpression(condition)) return undefined;

  const operator = condition.operatorToken.kind;
  if (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken) {
    const [left, right] = [onTheServer(condition.left), onTheServer(condition.right)];
    const settles = operator === ts.SyntaxKind.BarBarToken;
    if (left === settles || right === settles) return settles;
    return left === undefined || right === undefined ? undefined : !settles;
  }

  const equal = operator === ts.SyntaxKind.EqualsEqualsEqualsToken || operator === ts.SyntaxKind.EqualsEqualsToken;
  const unequal =
    operator === ts.SyntaxKind.ExclamationEqualsEqualsToken || operator === ts.SyntaxKind.ExclamationEqualsToken;
  if (!equal && !unequal) return undefined;
  for (const [asked, answer] of [
    [condition.left, condition.right],
    [condition.right, condition.left],
  ] as const) {
    if (!ts.isTypeOfExpression(asked) || !ts.isStringLiteralLike(answer)) continue;
    if (!ts.isIdentifier(asked.expression) || !THERE_ON_THE_SERVER.has(asked.expression.text)) continue;
    return (answer.text === "object") === equal;
  }
  return undefined;
}

/** Whether running this statement may leave the function before the next one. */
function mayLeave(node: ts.Node): boolean {
  if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true;
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  if (ts.isIfStatement(node)) {
    const answer = onTheServer(node.expression);
    return (
      (answer !== false && mayLeave(node.thenStatement)) ||
      (answer !== true && node.elseStatement !== undefined && mayLeave(node.elseStatement))
    );
  }
  return ts.forEachChild(node, (child) => mayLeave(child) || undefined) ?? false;
}

/** Whether this node is where a branch or a loop's body begins, so what runs around it may not run it. */
function onABranch(node: ts.Node): boolean {
  const parent = node.parent;
  if (parent === undefined) return false;

  if (ts.isIfStatement(parent) && node !== parent.expression) {
    return onTheServer(parent.expression) !== (node === parent.thenStatement);
  }
  if (ts.isConditionalExpression(parent) && (node === parent.whenTrue || node === parent.whenFalse)) {
    return onTheServer(parent.condition) !== (node === parent.whenTrue);
  }
  if (ts.isBinaryExpression(parent) && node === parent.right) {
    const operator = parent.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return onTheServer(parent.left) !== true;
    if (operator === ts.SyntaxKind.BarBarToken) return onTheServer(parent.left) !== false;
    return (
      operator === ts.SyntaxKind.QuestionQuestionToken ||
      operator === ts.SyntaxKind.QuestionQuestionEqualsToken ||
      operator === ts.SyntaxKind.BarBarEqualsToken ||
      operator === ts.SyntaxKind.AmpersandAmpersandEqualsToken
    );
  }
  // A list may be empty and a test may fail the first time round.
  if (ts.isIterationStatement(parent, false) && node === parent.statement) return true;
  if (ts.isForStatement(parent) && node === parent.incrementor) return true;
  // `f?.(…)`, `a?.b(…)`: what is handed over is read only where there is something to call.
  if (ts.isOptionalChain(parent)) {
    if (ts.isCallExpression(parent) && node !== parent.expression) return true;
    if (ts.isElementAccessExpression(parent) && node !== parent.expression) return true;
  }
  if (ts.isCaseOrDefaultClause(parent)) return !(ts.isCaseClause(parent) && node === parent.expression);
  if (ts.isCatchClause(node)) return true;
  // A default runs only when nothing was handed over.
  if ((ts.isBindingElement(parent) || ts.isParameter(parent)) && node === parent.initializer) return true;

  if (ts.isBlock(parent) && ts.isStatement(node)) {
    for (const above of parent.statements) {
      if (above === node) return false;
      if (mayLeave(above)) return true;
    }
  }
  return false;
}

/** Whether this function is only DEFINED here. An arrow or a `function` called on the spot is not. */
function onlyDefined(node: ts.Node): boolean {
  if (ts.isClassLike(node)) return true;
  if (!ts.isFunctionLike(node)) return false;
  return !((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && invokedOnTheSpot(node));
}

function renderOf(cls: ts.ClassLikeDeclaration): ts.Node | undefined {
  for (const member of cls.members) {
    if (ts.isMethodDeclaration(member) && memberName(member) === "render") return member.body;
  }
  return undefined;
}

/** Which half of a class the walk is in: a field's initializer, or the render. */
export type Half = "field" | "render";

/**
 * Calls `visit` for every node the first render of this class surely runs, its bases' included. A member is
 * looked for from this class up, wherever the call is written: a base's `render` calling `this.side()` runs
 * the one this class writes. Answer `"skip"` to go no further into a node.
 */
export function walkFirstRender(
  cls: ts.ClassDeclaration,
  half: Half,
  resolve: Resolver,
  visit: (node: ts.Node, through: readonly string[]) => "skip" | void,
): void {
  const chain = [cls, ...heritage(cls, resolve)];
  walkRenders(cls, {
    resolve,
    from: half === "render" ? renderIn(chain) : fieldsIn(chain, resolve),
    runs: invokedOnTheSpot,
    visit(node, through) {
      if (ts.isTypeNode(node) || onlyDefined(node) || onABranch(node)) return "skip";
      return visit(node, through);
    },
  });
}

interface Entry {
  body: ts.Node;
  name: string;
}

/** The nearest `render`, which is the one that runs. */
function renderIn(chain: readonly ts.ClassLikeDeclaration[]): Entry[] {
  for (const one of chain) {
    const body = renderOf(one);
    if (body !== undefined) return [{ body, name: "render" }];
  }
  return [];
}

/** Every initializer, the bases' too, and a hook's props callback, which runs when the hook is made. */
function fieldsIn(chain: readonly ts.ClassLikeDeclaration[], resolve: Resolver): Entry[] {
  const fields: Entry[] = [];
  for (const one of chain) {
    for (const member of one.members) {
      if (!ts.isPropertyDeclaration(member) || member.initializer === undefined || isStatic(member)) continue;
      const name = memberName(member);
      if (name === undefined) continue;
      fields.push({ body: member.initializer, name });
      if (!ts.isCallExpression(member.initializer) || !isThisUse(member.initializer)) continue;
      const callback = propsCallbackOf(member.initializer.arguments[1], one, resolve);
      if (callback?.body !== undefined) fields.push({ body: callback.body, name });
    }
  }
  return fields;
}

/** The class a tag or a `this.use` names, when this program declares it. */
function classNamed(name: ts.Node, resolve: Resolver): ts.ClassDeclaration | undefined {
  return resolve(name)?.declarations?.find(
    (one): one is ts.ClassDeclaration => ts.isClassDeclaration(one) && !one.getSourceFile().isDeclarationFile,
  );
}

/** Every class a server render surely builds. */
export function firstRenderOf(sources: readonly ts.SourceFile[], resolve: Resolver): FirstRender {
  const built = new Set<ts.ClassLikeDeclaration>();
  const queue: ts.ClassDeclaration[] = [];

  const build = (cls: ts.ClassDeclaration | undefined): void => {
    if (cls === undefined || built.has(cls)) return;
    built.add(cls);
    queue.push(cls);
  };

  const showsChildren = new Map<ts.ClassDeclaration, boolean>();
  /** Whether a wrapper surely puts its children on the page. One this program does not hold is taken to. */
  const passesChildren = (tag: ts.JsxTagNameExpression): boolean => {
    const cls = classNamed(tag, resolve);
    if (cls === undefined) return true;
    const known = showsChildren.get(cls);
    if (known !== undefined) return known;
    // Answered before it is read, for a wrapper that wraps itself.
    showsChildren.set(cls, false);
    let found = false;
    walkFirstRender(cls, "render", resolve, (node) => {
      if (shownElsewhere(node)) return "skip";
      if (ts.isPropertyAccessExpression(node) && node.name.text === "children") found = true;
      if (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText() === "children") found = true;
    });
    showsChildren.set(cls, found);
    return found;
  };

  /** Markup a component may keep to itself: in one of its props, or among children it does not show. */
  const shownElsewhere = (node: ts.Node): boolean =>
    ts.isJsxAttributes(node) ||
    (ts.isJsxElement(node.parent) &&
      node !== node.parent.openingElement &&
      node !== node.parent.closingElement &&
      !passesChildren(node.parent.openingElement.tagName));

  /** Reads one node for what it builds. */
  const builds = (node: ts.Node): "skip" | void => {
    if (shownElsewhere(node)) return "skip";
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) build(classNamed(node.tagName, resolve));
    if (ts.isCallExpression(node) && isThisUse(node) && node.arguments[0] !== undefined) {
      build(classNamed(hookNamed(node.arguments[0]), resolve));
    }
  };

  /** The tags in what a route table or a server entry is handed, on no branch of it. */
  const readTree = (node: ts.Node): void => {
    if (onlyDefined(node) || onABranch(node) || builds(node) === "skip") return;
    ts.forEachChild(node, readTree);
  };

  for (const file of sources) {
    (function look(node: ts.Node): void {
      if (ts.isCallExpression(node) && startsATree(node.expression, resolve)) {
        for (const argument of node.arguments) readTree(heldIn(argument, resolve));
      }
      ts.forEachChild(node, look);
    })(file);
  }

  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    walkFirstRender(next, "field", resolve, builds);
    walkFirstRender(next, "render", resolve, builds);
  }
  return { builds: (cls) => built.has(cls), reported: new Set() };
}

/** `createRoutes(…)`, or a call that renders on a server. */
function startsATree(callee: ts.Expression, resolve: Resolver): boolean {
  const core = resolve.coreName(callee);
  if (core !== undefined) return SERVER_ENTRIES.has(core);
  return resolve.fromPackage(callee, "@ramonda/router", "createRoutes");
}

/** `renderPage(app)` with `const app = <App />`: the value the name holds. */
function heldIn(argument: ts.Expression, resolve: Resolver): ts.Node {
  if (!ts.isIdentifier(argument)) return argument;
  const declared = resolve(argument)?.declarations?.[0];
  return declared !== undefined && ts.isVariableDeclaration(declared) && declared.initializer !== undefined
    ? declared.initializer
    : argument;
}
