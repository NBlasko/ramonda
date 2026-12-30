import ts from "typescript";
import { hookNamed, invokedOnTheSpot, isStatic, isThisUse, memberName } from "../syntax";
import { propsCallbackOf } from "./props-callback";
import { runOnTheServer } from "./lifecycle-env";
import { heritage, walkRenders } from "./render-reach";
import type { Resolver } from "./rule";
import { crossesToTheBrowser, isReplacedAtTheStart } from "./crosses-to-the-browser";
import { askedOnce, type ShownValues, shownValuesOf } from "./shown-value";

/**
 * What a server render SURELY runs: the classes it surely builds, and in each of them the code on no
 * branch.
 *
 * `walkRenders` answers "what can a render reach", which is right for a fault that is one wherever it
 * runs — a clock, a state write. A browser global is not one of those: the documented way to show
 * something only a browser knows is `this.isClient ? <RealChart /> : <Skeleton />`, and inside
 * `RealChart` reading `window.innerWidth` is correct. So here every condition ends the walk, whatever
 * it is about, and a loop and a row callback are conditions too: the server's list may be empty.
 *
 * A class counts when its tag is ON THE PAGE: written where a render hands it back, or among the children
 * of something that is, starting from a server entry (`renderPage(<App />)`) and the route tables it
 * reaches. Markup put in a variable, a field or a prop is shown wherever that is, which may be a branch.
 *
 * ## The one condition that is not one
 *
 * `typeof window !== "undefined"` HOLDS on the server: `@ramonda/server` installs a `window`, because a
 * server render builds real elements. Measured with `installDom`: `window` and `document` are objects,
 * and `window.innerWidth` is `undefined`. So that guard keeps nothing out and is walked through.
 *
 * ## What it does not follow, and says nothing about
 *
 * A component behind `lazy()`, markup held in a variable or handed over in a prop, a route table handed
 * over in one, and a member read off another hook (`this.viewport.width`). Nor whether a missing object fails
 * once it is handed back by a getter or given to a helper: `get store() { return window.localStorage; }`. Each
 * is a miss and not a wrong report.
 */
export interface FirstRender {
  /** Whether a server render surely builds this class itself, and not only one that extends it. */
  builds(cls: ts.ClassLikeDeclaration): boolean;
  /** Whether this element is surely in the HTML a server sends. */
  sends(element: ts.Node): boolean;
  /** Whether this child stands among children its component keeps, for the browser or for good. */
  keepsToItself(child: ts.Node): boolean;
  /** Where the values this class reads end up. */
  shownIn(cls: ts.ClassDeclaration): ShownValues;
  /** Whether the component this tag names shows, in its first render, what it is given as this prop, or what is at `path` in that. */
  showsProp(tag: ts.JsxTagNameExpression, name: string, path: readonly string[]): boolean;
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
export function onTheServer(condition: ts.Expression): boolean | undefined {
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
export function onABranch(node: ts.Node): boolean {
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

/** Which part of a class the walk is in: a field's initializer, the render, or a lifecycle both sides run. */
export type Half = "field" | "render" | "lifecycle";

/**
 * Calls `visit` for every node the first render of this class surely runs, its bases' included. A member is
 * looked for from this class up, wherever the call is written: a base's `render` calling `this.side()` runs
 * the one this class writes. Answer `"skip"` to go no further into a node.
 *
 * `start` is where the walk began: the render, or one field. Each on a walk of its own, as a helper two
 * fields call may be a fault of one and not of the other.
 */
export function walkFirstRender(
  cls: ts.ClassDeclaration,
  half: Half,
  resolve: Resolver,
  visit: (node: ts.Node, through: readonly string[], start: Start) => "skip" | void,
): void {
  const chain = [cls, ...heritage(cls, resolve)];
  const starts =
    half === "render"
      ? renderIn(chain)
      : half === "field"
        ? fieldsIn(cls, chain, resolve)
        : lifecyclesIn(chain, resolve);
  for (const start of starts) {
    walkRenders(cls, {
      resolve,
      from: [start],
      runs: invokedOnTheSpot,
      visit(node, through) {
        if (ts.isTypeNode(node) || onlyDefined(node) || onABranch(node)) return "skip";
        return visit(node, through, start);
      },
    });
  }
}

/** Where a walk begins. */
export interface Start {
  body: ts.Node;
  name: string;
  /**
   * The field, when this is what the component has in it. Not where a subclass writes it again, and not for a
   * hook: what its props read is the hook's to show.
   */
  field?: ts.PropertyDeclaration;
  /** Whether this is a lifecycle that runs before the render, so the page shows what it wrote. */
  isBefore?: boolean;
}

/** The nearest `render`, which is the one that runs. */
function renderIn(chain: readonly ts.ClassLikeDeclaration[]): Start[] {
  for (const one of chain) {
    const body = renderOf(one);
    if (body !== undefined) return [{ body, name: "render" }];
  }
  return [];
}

/** `@created` and `@mounted` that do not say they are the browser's: a server render runs and awaits them. */
function lifecyclesIn(chain: readonly ts.ClassLikeDeclaration[], resolve: Resolver): Start[] {
  const created = runOnTheServer(chain, ["created"], { resolve });
  return runOnTheServer(chain, ["created", "mounted"], { resolve }).flatMap((method) =>
    method.body === undefined
      ? []
      : [{ body: method.body, name: memberName(method) ?? "", isBefore: created.includes(method) }],
  );
}

/** Every initializer, the bases' too, and a hook's props callback, which runs when the hook is made. */
function fieldsIn(cls: ts.ClassDeclaration, chain: readonly ts.ClassLikeDeclaration[], resolve: Resolver): Start[] {
  const fields: Start[] = [];
  const written = new Set<string>();
  for (const one of chain) {
    for (const member of one.members) {
      if (!ts.isPropertyDeclaration(member) || member.initializer === undefined || isStatic(member)) continue;
      const name = memberName(member);
      if (name === undefined) continue;
      const isHook = ts.isCallExpression(member.initializer) && isThisUse(member.initializer);
      fields.push({ body: member.initializer, name, field: isHook || written.has(name) ? undefined : member });
      written.add(name);
      if (!isHook || !ts.isCallExpression(member.initializer)) continue;
      const callback = propsCallbackOf(member.initializer.arguments[1], cls, resolve);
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

/**
 * Whether what this expression answers goes on the page where it stands: handed back, or a child of an
 * element. Not when it is put in a variable or a prop, handed to a call, or only asked about.
 */
function inPlace(node: ts.Node): boolean {
  let at = node;
  for (;;) {
    const parent = at.parent;
    if (ts.isReturnStatement(parent) || ts.isArrowFunction(parent)) return true;
    if (ts.isJsxElement(parent) || ts.isJsxFragment(parent)) return true;
    const passes =
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      (ts.isJsxExpression(parent) && !ts.isJsxAttribute(parent.parent)) ||
      (ts.isConditionalExpression(parent) && at !== parent.condition) ||
      (ts.isBinaryExpression(parent) &&
        (parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
          parent.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && at === parent.right)));
    if (!passes) return false;
    at = parent;
  }
}

function isMarkup(node: ts.Node): node is ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment {
  return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
}

/** `this.header`, which may be a getter that answers markup. */
function isOwnMember(node: ts.Node): boolean {
  return ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword;
}

/** `this.props.children`, or a local holding it. */
function isChildren(node: ts.Node, resolve: Resolver): boolean {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === "children" && isOwnProps(node.expression, resolve);
  if (!ts.isIdentifier(node)) return false;
  const declared = resolve(node)?.declarations?.[0];
  if (declared === undefined) return false;
  if (ts.isBindingElement(declared)) {
    const from = declared.parent.parent;
    return (
      (declared.propertyName ?? declared.name).getText() === "children" &&
      ts.isVariableDeclaration(from) &&
      from.initializer !== undefined &&
      isOwnProps(from.initializer, resolve)
    );
  }
  return ts.isVariableDeclaration(declared) &&
    declared.initializer !== undefined &&
    !ts.isIdentifier(declared.initializer)
    ? isChildren(declared.initializer, resolve)
    : false;
}

/** `this.props`, or a `const` holding it. */
export function isOwnProps(node: ts.Expression, resolve: Resolver): boolean {
  const held = heldIn(node, resolve);
  return isOwnMember(held) && ts.isPropertyAccessExpression(held) && held.name.text === "props";
}

/** Every class a server render surely builds, and the markup it surely sends. */
export function firstRenderOf(sources: readonly ts.SourceFile[], resolve: Resolver): FirstRender {
  const built = new Set<ts.ClassLikeDeclaration>();
  const queue: ts.ClassDeclaration[] = [];
  const sent = new Set<ts.Node>();

  const build = (cls: ts.ClassDeclaration | undefined): void => {
    if (cls === undefined || built.has(cls)) return;
    built.add(cls);
    queue.push(cls);
  };

  /** A call or a member whose answer is asked about or put away, and is on the page where that is. */
  const isPutAway = (node: ts.Node): boolean =>
    (isMarkup(node) || ts.isCallExpression(node) || isOwnMember(node)) && !inPlace(node);

  const showsChildren = new Map<ts.ClassDeclaration, boolean>();
  /** Whether a wrapper surely puts its children on the page. An installed one is not read, but for Ramonda's own. */
  const passesChildren = (tag: ts.JsxTagNameExpression): boolean => {
    const cls = classNamed(tag, resolve);
    if (cls === undefined) {
      const isHost = ts.isIdentifier(tag) && /^[a-z]/.test(tag.text);
      return isHost || resolve.coreName(tag) !== undefined || resolve.fromPackage(tag, "@ramonda/router");
    }
    const known = showsChildren.get(cls);
    if (known !== undefined) return known;
    // Answered before it is read, for a wrapper that wraps itself.
    showsChildren.set(cls, false);
    let found = false;
    walkFirstRender(cls, "render", resolve, (node) => {
      if (isPutAway(node) || keptByAComponent(node)) return "skip";
      if (isChildren(node, resolve) && inPlace(node)) found = true;
    });
    showsChildren.set(cls, found);
    return found;
  };

  /** Markup a component may keep to itself: in one of its props, or among children it does not show. */
  const keptByAComponent = (node: ts.Node): boolean =>
    ts.isJsxAttributes(node) ||
    (ts.isJsxElement(node.parent) &&
      node !== node.parent.openingElement &&
      node !== node.parent.closingElement &&
      !passesChildren(node.parent.openingElement.tagName));

  /** Reads one node of markup that is on the page. */
  const show = (node: ts.Node): "skip" | void => {
    if (keptByAComponent(node)) return "skip";
    if (isMarkup(node)) sent.add(node);
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
    build(classNamed(node.tagName, resolve));
    if (!resolve.fromPackage(node.tagName, "@ramonda/router", "RouteOutlet")) return;
    for (const attribute of node.attributes.properties) {
      if (!ts.isJsxAttribute(attribute) || attribute.name.getText() !== "routes") continue;
      const table = attribute.initializer;
      if (table !== undefined && ts.isJsxExpression(table) && table.expression !== undefined) {
        readTable(table.expression);
      }
    }
  };

  /** What a server entry is handed, or one route of a table: the tags in it, on no branch. */
  const readTree = (node: ts.Node): void => {
    if (onlyDefined(node) || onABranch(node) || show(node) === "skip") return;
    ts.forEachChild(node, readTree);
  };

  const tables = new Set<ts.Node>();
  /** `createRoutes(moduleRoutes, { "/": <Home /> })`: each part's own routes. */
  const readTable = (table: ts.Expression): void => {
    const held = heldIn(table, resolve);
    // A table may name itself while it is being written.
    if (!ts.isCallExpression(held) || tables.has(held)) return;
    tables.add(held);
    if (!resolve.fromPackage(held.expression, "@ramonda/router", "createRoutes")) return;
    for (const part of held.arguments) {
      const routes = heldIn(part, resolve);
      if (ts.isObjectLiteralExpression(routes)) readTree(routes);
      else readTable(part);
    }
  };

  for (const file of sources) {
    (function look(node: ts.Node): void {
      if (ts.isCallExpression(node)) {
        const core = resolve.coreName(node.expression);
        const first = node.arguments[0];
        if (first !== undefined && core !== undefined && SERVER_ENTRIES.has(core)) readTree(heldIn(first, resolve));
        if (first !== undefined && resolve.fromPackage(node.expression, "@ramonda/router/server", "defineServer")) {
          readTable(first);
        }
      }
      ts.forEachChild(node, look);
    })(file);
  }

  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    walkFirstRender(next, "field", resolve, (node) => {
      if (ts.isCallExpression(node) && isThisUse(node) && node.arguments[0] !== undefined) {
        build(classNamed(hookNamed(node.arguments[0]), resolve));
      }
    });
    walkFirstRender(next, "render", resolve, (node) => {
      if (isPutAway(node)) return "skip";
      return show(node);
    });
  }

  const once = askedOnce();
  const shownValues = new Map<ts.ClassDeclaration, ShownValues>();
  const first: FirstRender = {
    builds: (cls) => built.has(cls),
    sends: (element) => sent.has(element),
    keepsToItself: (node) => !ts.isJsxAttributes(node) && keptByAComponent(node),
    shownIn(cls) {
      let known = shownValues.get(cls);
      if (known === undefined) {
        known = shownValuesOf(cls, resolve, first, once, {
          crosses: (field) => crossesToTheBrowser(cls, field, resolve),
          isReplaced: (field) => isReplacedAtTheStart(cls, field, resolve),
        });
        shownValues.set(cls, known);
      }
      return known;
    },
    showsProp(tag, name, path) {
      const cls = classNamed(tag, resolve);
      return cls !== undefined && first.shownIn(cls).showsProp(name, path);
    },
    reported: new Set(),
  };
  return first;
}

/** The value a `const` holds: `renderPage(app)` with `const app = <App />`. A `let` may hold another by then. */
function heldIn(expression: ts.Expression, resolve: Resolver): ts.Expression {
  if (!ts.isIdentifier(expression)) return expression;
  const declared = resolve(expression)?.declarations?.[0];
  return declared !== undefined &&
    ts.isVariableDeclaration(declared) &&
    declared.initializer !== undefined &&
    (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0
    ? declared.initializer
    : expression;
}
