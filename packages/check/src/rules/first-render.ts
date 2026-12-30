import ts from "typescript";
import { hookNamed, invokedOnTheSpot, isStatic, isThisUse, memberName } from "../syntax";
import { propsCallbackOf } from "./props-callback";
import { callsItNow, heritage, walkRenders } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * What a server render SURELY runs: the classes it surely builds, and in each of them the code on no
 * branch.
 *
 * `walkRenders` answers "what can a render reach", which is right for a fault that is one wherever it
 * runs — a clock, a state write. A browser global is not one of those: the documented way to show
 * something only a browser knows is `this.isClient ? <RealChart /> : <Skeleton />`, and inside
 * `RealChart` reading `window.innerWidth` is correct. So here every condition ends the walk, whatever
 * it is about, and a class counts only when something outside any class writes its tag — a route table, a
 * `renderPage(<App />)` — or a class that counts writes it on no branch.
 *
 * ## The one condition that is not one
 *
 * `typeof window !== "undefined"` HOLDS on the server: `@ramonda/server` installs a `window`, because a
 * server render builds real elements. Measured with `installDom`: `window` and `document` are objects,
 * and `window.innerWidth` is `undefined`. So that guard keeps nothing out and is walked through.
 *
 * ## What it does not follow, and says nothing about
 *
 * A component behind `lazy()`, a tag held in a variable, markup handed over in a prop, and a member read
 * off another hook (`this.viewport.width`). Each is a miss and not a wrong report.
 */
export interface FirstRenderPart {
  /** Its field initializers run. */
  fields: boolean;
  /** Its own `render` runs — not when a subclass that is the one rendered writes another. */
  render: boolean;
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

/** Whether this node is where a branch begins, so that what runs around it may not run it. */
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

/**
 * Narrower than `runsNow`, which takes an argument to ANY call: `onscroll={debounce(() => …)}` and
 * `save = debounce(() => localStorage.setItem(…))` hand over a function that reads the browser later,
 * where reading it is right.
 */
function runsHere(fn: ts.ArrowFunction | ts.FunctionExpression, resolve: Resolver): boolean {
  if (invokedOnTheSpot(fn)) return true;
  const call = fn.parent;
  if (!ts.isCallExpression(call) || !call.arguments.includes(fn)) return false;
  return callsItNow(call, resolve);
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
 * Calls `visit` for every node a first render of this class surely runs, in its own members. Answer
 * `"skip"` to go no further into one.
 */
export function walkFirstRender(
  cls: ts.ClassLikeDeclaration,
  part: FirstRenderPart,
  resolve: Resolver,
  visit: (node: ts.Node, through: readonly string[], half: Half) => "skip" | void,
): void {
  if (!ts.isClassDeclaration(cls)) return;
  const walk = (half: Half, from: { body: ts.Node; name: string }[]): void => {
    if (from.length === 0) return;
    walkRenders(cls, {
      resolve,
      from,
      runs: (fn) => runsHere(fn, resolve),
      visit(node, through) {
        if (ts.isTypeNode(node) || onABranch(node)) return "skip";
        // A field that catches what the read throws has answered for the server. A render has not: the
        // two sides still show two things.
        if (half === "field" && ts.isTryStatement(node.parent) && node === node.parent.tryBlock) {
          if (node.parent.catchClause !== undefined) return "skip";
        }
        return visit(node, through, half);
      },
    });
  };

  if (part.render) {
    const body = renderOf(cls);
    if (body !== undefined) walk("render", [{ body, name: "render" }]);
  }
  if (!part.fields) return;

  const fields: { body: ts.Node; name: string }[] = [];
  for (const member of cls.members) {
    if (!ts.isPropertyDeclaration(member) || member.initializer === undefined || isStatic(member)) continue;
    const name = memberName(member);
    if (name === undefined) continue;
    fields.push({ body: member.initializer, name });
    // A hook's props callback, which runs when the hook is made.
    if (!ts.isCallExpression(member.initializer) || !isThisUse(member.initializer)) continue;
    const callback = propsCallbackOf(member.initializer.arguments[1], cls, resolve);
    if (callback?.body !== undefined) fields.push({ body: callback.body, name });
  }
  walk("field", fields);
}

/** The class a tag or a `this.use` names, when this program declares it. */
function classNamed(name: ts.Node, resolve: Resolver): ts.ClassDeclaration | undefined {
  return resolve(name)?.declarations?.find(
    (one): one is ts.ClassDeclaration => ts.isClassDeclaration(one) && !one.getSourceFile().isDeclarationFile,
  );
}

/** Every class a server render surely builds, and what of it runs. */
export function firstRenderOf(
  sources: readonly ts.SourceFile[],
  resolve: Resolver,
): ReadonlyMap<ts.ClassLikeDeclaration, FirstRenderPart> {
  const parts = new Map<ts.ClassLikeDeclaration, FirstRenderPart>();
  const queue: ts.ClassDeclaration[] = [];
  const built = new Set<ts.ClassDeclaration>();

  /** This class is built: its fields and its bases', and the nearest `render`. */
  const build = (cls: ts.ClassDeclaration | undefined): void => {
    if (cls === undefined || built.has(cls)) return;
    built.add(cls);
    let rendered = false;
    for (const one of [cls, ...heritage(cls, resolve)]) {
      const render: boolean = !rendered && renderOf(one) !== undefined;
      rendered ||= render;
      const known = parts.get(one);
      parts.set(one, { fields: true, render: render || known?.render === true });
      if (ts.isClassDeclaration(one)) queue.push(one);
    }
  };

  const showsChildren = new Map<ts.ClassDeclaration, boolean>();
  /** Whether a wrapper surely puts its children on the page. One this program does not hold is taken to. */
  const passesChildren = (tag: ts.JsxTagNameExpression): boolean => {
    const cls = classNamed(tag, resolve);
    if (cls === undefined) return true;
    const known = showsChildren.get(cls);
    if (known !== undefined) return known;
    // Answered before it is read, for a wrapper that wraps itself.
    showsChildren.set(cls, true);
    let found = false;
    const own = [cls, ...heritage(cls, resolve)].find((one) => renderOf(one) !== undefined);
    if (own !== undefined) {
      walkFirstRender(own, { fields: false, render: true }, resolve, (node) => {
        if (ts.isPropertyAccessExpression(node) && node.name.text === "children") found = true;
        if (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText() === "children") found = true;
      });
    }
    showsChildren.set(cls, found);
    return found;
  };

  /** Reads one node for what it builds. `"skip"` where what is under it may not be on the page. */
  const builds = (node: ts.Node): "skip" | void => {
    // Markup in a prop is shown where the component decides.
    if (ts.isJsxAttributes(node)) return "skip";
    if (ts.isJsxElement(node.parent) && ts.isJsxChild(node) && !passesChildren(node.parent.openingElement.tagName)) {
      return "skip";
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) build(classNamed(node.tagName, resolve));
    if (ts.isCallExpression(node) && isThisUse(node) && node.arguments[0] !== undefined) {
      build(classNamed(hookNamed(node.arguments[0]), resolve));
    }
  };

  /** The tags in markup written outside any class, on no branch of it. */
  const readTree = (node: ts.Node): void => {
    if (ts.isClassLike(node) || ts.isFunctionLike(node) || onABranch(node) || builds(node) === "skip") return;
    ts.forEachChild(node, readTree);
  };

  for (const file of sources) {
    (function look(node: ts.Node, inAFunction: boolean): void {
      // Markup in a class is a render's, and is read once something builds the class.
      if (ts.isClassLike(node) || ts.isTypeNode(node)) return;
      if (ts.isCallExpression(node)) {
        const core = resolve.coreName(node.expression);
        // A tree only the browser starts.
        if (core === "bootstrap") return;
        if (core !== undefined && SERVER_ENTRIES.has(core)) {
          for (const argument of node.arguments) readTree(argument);
          return;
        }
      }
      // A route table, or the tree held in a `const`. What a function hands back is on the page where the
      // function is called, and may be on a branch there.
      if (isMarkup(node)) {
        if (!inAFunction) readTree(node);
        return;
      }
      ts.forEachChild(node, (child) => look(child, inAFunction || ts.isFunctionLike(node)));
    })(file, false);
  }

  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const part = parts.get(next);
    if (part !== undefined) walkFirstRender(next, part, resolve, builds);
  }
  return parts;
}

function isMarkup(node: ts.Node): boolean {
  return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
}
