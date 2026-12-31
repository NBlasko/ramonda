import ts from "typescript";
import { unwrap } from "./follow-value";
import { hookNamed, invokedOnTheSpot, isStatic, isThisUse, memberName } from "../syntax";
import { propsCallbackOf } from "./props-callback";
import { runOnTheServer } from "./lifecycle-env";
import { heritage, walkRenders } from "./render-reach";
import type { Installed } from "../installed";
import { type Given, givenTo, theFunctionIn } from "./function-props";
import type { Resolver } from "./rule";
import { crossesToTheBrowser, isReplacedAtTheStart } from "./crosses-to-the-browser";
import { AS_MARKUP, askedOnce, isAsMarkup, isAsync, type ShownValues, shownValuesOf } from "./shown-value";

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
 * over in one or written in an installed package, a member read off another hook (`this.viewport.width`), and
 * what a class with members of its own inherits from an installed one, and one given out as a constant. Nor whether a missing object fails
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
  /**
   * Whether the component this tag names surely calls, in its first render, what it is given as this prop, and
   * nothing catches what goes wrong in it. `isAsync`: whether what it is given is.
   */
  callsProp(tag: ts.JsxTagNameExpression, name: string, isAsync: boolean): boolean;
  /** Whether it shows what that answers, or what is at `path` in it. */
  showsAnswerOf(tag: ts.JsxTagNameExpression, name: string, path: readonly string[]): boolean;
  /** The functions of this class that components in its own first render surely call: `<Table row={this.row} />`. */
  handedIn(cls: ts.ClassDeclaration): readonly Start[];
  /** Whether one of those is given this function and shows what it answers. */
  showsHanded(cls: ts.ClassDeclaration, fn: ts.Node, path: readonly string[]): boolean;
  /** Every place that surely builds an installed component or hook: a tag, a `this.use`, or an `extends`. */
  installed: ReadonlyMap<ts.Node, Installed>;
  /** What building this class surely builds, wherever the class itself may be. */
  builtBy(cls: ts.ClassDeclaration): Built;
  /** Whether this class surely puts its children on the page. */
  showsChildren(cls: ts.ClassDeclaration): boolean;
  /** What a rule has reported: two classes over one base run the same line. */
  reported: Set<ts.Node>;
}

/** What a piece of markup, or a class, surely builds by itself, and the markup it sends. */
export interface Built {
  classes: ReadonlySet<ts.ClassDeclaration>;
  installed: ReadonlyMap<ts.Node, Installed>;
  sent: ReadonlySet<ts.Node>;
}

/** `Built`, while it is being read. */
interface Building {
  classes: Set<ts.ClassDeclaration>;
  installed: Map<ts.Node, Installed>;
  sent: Set<ts.Node>;
  /** A table may name itself while it is being written. */
  tables: Set<ts.Node>;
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
  const starts: readonly Start[] =
    half === "render"
      ? [...renderIn(chain), ...resolve.firstRender().handedIn(cls)]
      : half === "field"
        ? fieldsIn(cls, chain, resolve)
        : lifecyclesIn(chain, resolve);
  for (const start of starts) walkFrom(cls, start, resolve, (node, through) => visit(node, through, start));
}

function walkFrom(
  cls: ts.ClassDeclaration,
  { body, name, through = [name], isOwn = true }: Start,
  resolve: Resolver,
  visit: (node: ts.Node, through: readonly string[], insideTheClass: boolean) => "skip" | void,
): void {
  walkRenders(cls, {
    resolve,
    from: [{ body, through, isOwn }],
    runs: invokedOnTheSpot,
    visit(node, way, insideTheClass) {
      if (ts.isTypeNode(node) || onlyDefined(node) || onABranch(node)) return "skip";
      return visit(node, way, insideTheClass);
    },
  });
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
  /** The way here, where that is more than the name. */
  through?: readonly string[];
  /** Whether `this` is the component. It is, but for a function that is not one of the class. */
  isOwn?: boolean;
  /** Whether what a component calls here is on the page: not where it calls it and drops the answer. */
  isShown?: () => boolean;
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

/**
 * The installed class this one extends, where neither it nor a class between them writes anything of its own. Any
 * member may replace the one that reads the browser, and the package's graph does not say which one that is.
 */
function installedBase(cls: ts.ClassDeclaration, resolve: Resolver): ts.Expression | undefined {
  const chain = [cls, ...heritage(cls, resolve)];
  const clause = chain.at(-1)?.heritageClauses?.find((one) => one.token === ts.SyntaxKind.ExtendsKeyword);
  const base = clause?.types[0]?.expression;
  // Ramonda's own `Component` and `Hook` read nothing.
  return base === undefined || resolve.coreName(base) !== undefined || chain.some((one) => one.members.length > 0)
    ? undefined
    : base;
}

/** The installed component a tag names, or one this program only gives another name: `class MyGrid extends Grid {}`. */
export function installedAs(tag: ts.Node, resolve: Resolver): Installed | undefined {
  const installed = resolve.installed(tag);
  if (installed !== undefined) return installed;
  const cls = classNamed(tag, resolve);
  return cls && installedUnder(cls, resolve);
}

/** The installed component this class only gives another name. */
export function installedUnder(cls: ts.ClassDeclaration, resolve: Resolver): Installed | undefined {
  const base = installedBase(cls, resolve);
  return base && resolve.installed(base);
}

/** The class a tag or a `this.use` names, when there is source to read it from. */
export function classNamed(name: ts.Node, resolve: Resolver): ts.ClassDeclaration | undefined {
  const seen = new Set<ts.Node>();
  for (let at: ts.Node | undefined = name; at !== undefined && !seen.has(at); ) {
    seen.add(at);
    const declared: readonly ts.Declaration[] = resolve(at)?.declarations ?? [];
    const cls = declared.find(
      (one): one is ts.ClassDeclaration => ts.isClassDeclaration(one) && !one.getSourceFile().isDeclarationFile,
    );
    if (cls !== undefined) return cls;
    at = declared.map(givenOut).find((one) => one !== undefined);
  }
  return undefined;
}

/** The class a constant only gives another type or name: `const Link = LinkImpl as unknown as Typed`. */
export function givenOut(declared: ts.Node): ts.Identifier | undefined {
  if (!ts.isVariableDeclaration(declared) || (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) === 0) return;
  const held = declared.initializer && unwrap(declared.initializer);
  return held !== undefined && ts.isIdentifier(held) ? held : undefined;
}

/**
 * Whether what this expression answers goes on the page where it stands: handed back, or a child of an
 * element. Not when it is put in a variable or a prop, handed to a call, or only asked about.
 */
export function inPlace(node: ts.Node): boolean {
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

export function isMarkup(node: ts.Node): node is ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment {
  return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
}

/** `this.header`, which may be a getter that answers markup. */
function isOwnMember(node: ts.Node): boolean {
  return ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword;
}

/** `this.props.children`, or a local holding it. */
export function isChildren(node: ts.Node, resolve: Resolver): boolean {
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
  let held = unwrap(heldIn(unwrap(node), resolve));
  // A constant may hold another constant.
  for (let hop = 0; ts.isIdentifier(held) && hop < 8; hop++) held = unwrap(heldIn(held, resolve));
  if (ts.isIdentifier(held)) {
    // `const { props } = this`
    const taken = resolve(held)?.declarations?.[0];
    if (taken === undefined || !ts.isBindingElement(taken) || taken.dotDotDotToken !== undefined) return false;
    const from = taken.parent.parent;
    return (
      (taken.propertyName ?? taken.name).getText() === "props" &&
      ts.isVariableDeclaration(from) &&
      from.initializer?.kind === ts.SyntaxKind.ThisKeyword
    );
  }
  return isOwnMember(held) && ts.isPropertyAccessExpression(held) && held.name.text === "props";
}

/** Every class a server render surely builds, and the markup it surely sends. */
export function firstRenderOf(sources: readonly ts.SourceFile[], resolve: Resolver): FirstRender {
  const nothing = (): Building => ({ classes: new Set(), installed: new Map(), sent: new Set(), tables: new Set() });

  /** `site` builds the class this names, of this program or of an installed package. */
  const build = (name: ts.Node, site: ts.Node, into: Building): void => {
    // Of a package installed as source the graph is asked first, as no rule runs over its files.
    const installed = resolve.installed(name);
    const cls = installed === undefined ? classNamed(name, resolve) : undefined;
    if (installed !== undefined) into.installed.set(site, installed);
    if (cls !== undefined) into.classes.add(cls);
  };

  /** A call or a member whose answer is asked about or put away, and is on the page where that is. */
  const isPutAway = (node: ts.Node): boolean =>
    (isMarkup(node) || ts.isCallExpression(node) || isOwnMember(node)) && !inPlace(node);

  const showsChildren = new Map<ts.ClassDeclaration, boolean>();
  /** Whether a wrapper surely puts its children on the page. An installed one's graph says, and Ramonda's own do. */
  const passesChildren = (tag: ts.JsxTagNameExpression): boolean => {
    const isHost = ts.isIdentifier(tag) && /^[a-z]/.test(tag.text);
    if (isHost) return true;
    if (resolve.installed(tag)?.node.firstRender?.showsChildren === true) return true;
    const cls = classNamed(tag, resolve);
    if (cls === undefined) return resolve.coreName(tag) !== undefined || resolve.fromPackage(tag, "@ramonda/router");
    return showsItsChildren(cls);
  };
  const showsItsChildren = (cls: ts.ClassDeclaration): boolean => {
    const known = showsChildren.get(cls);
    if (known !== undefined) return known;
    const base = installedBase(cls, resolve);
    if (base !== undefined) return resolve.installed(base)?.node.firstRender?.showsChildren === true;
    // Answered before it is read, for a wrapper that wraps itself.
    showsChildren.set(cls, false);
    let found = false;
    walkFirstRender(cls, "render", resolve, (node, _through, { isShown }) => {
      if (isShown?.() === false || isPutAway(node) || keptByAComponent(node)) return "skip";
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
  const show = (node: ts.Node, into: Building): "skip" | void => {
    if (keptByAComponent(node)) return "skip";
    if (isMarkup(node)) into.sent.add(node);
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
    build(node.tagName, node, into);
    if (!resolve.fromPackage(node.tagName, "@ramonda/router", "RouteOutlet")) return;
    for (const attribute of node.attributes.properties) {
      if (!ts.isJsxAttribute(attribute) || attribute.name.getText() !== "routes") continue;
      const table = attribute.initializer;
      if (table !== undefined && ts.isJsxExpression(table) && table.expression !== undefined) {
        readTable(table.expression, into);
      }
    }
  };

  /** What a server entry is handed, or one route of a table: the tags in it, on no branch. */
  const readTree = (node: ts.Node, into: Building): void => {
    if (onlyDefined(node) || onABranch(node) || show(node, into) === "skip") return;
    ts.forEachChild(node, (child) => readTree(child, into));
  };

  /** `createRoutes(moduleRoutes, { "/": <Home /> })`: each part's own routes. */
  const readTable = (table: ts.Expression, into: Building): void => {
    const held = heldIn(table, resolve);
    if (!ts.isCallExpression(held) || into.tables.has(held)) return;
    into.tables.add(held);
    if (!resolve.fromPackage(held.expression, "@ramonda/router", "createRoutes")) return;
    for (const part of held.arguments) {
      const routes = heldIn(part, resolve);
      if (ts.isObjectLiteralExpression(routes)) readTree(routes, into);
      else readTable(part, into);
    }
  };

  const builds = new Map<ts.ClassDeclaration, Built>();
  const builtBy = (cls: ts.ClassDeclaration): Built => {
    const known = builds.get(cls);
    if (known !== undefined) return known;
    const into = nothing();
    builds.set(cls, into);
    const base = installedBase(cls, resolve);
    const installed = base === undefined ? undefined : resolve.installed(base);
    if (base !== undefined && installed !== undefined) into.installed.set(base, installed);
    walkFirstRender(cls, "field", resolve, (node) => {
      if (ts.isCallExpression(node) && isThisUse(node) && node.arguments[0] !== undefined) {
        build(hookNamed(node.arguments[0]), node, into);
      }
    });
    walkFirstRender(cls, "render", resolve, (node, _through, { isShown }) => {
      if (isShown?.() === false || isPutAway(node)) return "skip";
      return show(node, into);
    });
    return into;
  };

  /** Read when it is first asked for: what a component is handed is asked of the answer this is part of. */
  let read: Building | undefined;
  const page = (): Building => {
    if (read !== undefined) return read;
    read = nothing();
    readPage(read);
    return read;
  };
  const readPage = (page: Building): void => {
    for (const file of sources) {
      (function look(node: ts.Node): void {
        if (ts.isCallExpression(node)) {
          const core = resolve.coreName(node.expression);
          const first = node.arguments[0];
          if (first !== undefined && core !== undefined && SERVER_ENTRIES.has(core)) {
            readTree(heldIn(first, resolve), page);
          }
          if (first !== undefined && resolve.fromPackage(node.expression, "@ramonda/router/server", "defineServer")) {
            readTable(first, page);
          }
        }
        ts.forEachChild(node, look);
      })(file);
    }

    // A set is walked in the order it was added to, with what is added on the way.
    for (const cls of page.classes) {
      const { classes, installed, sent } = builtBy(cls);
      for (const one of classes) page.classes.add(one);
      for (const [site, one] of installed) page.installed.set(site, one);
      for (const one of sent) page.sent.add(one);
    }
  };

  /** Each function handed over, with every place that is given it. */
  const handed = new Map<ts.ClassDeclaration, { starts: Start[]; to: Map<ts.Node, Given[]> }>();
  const handedOf = (cls: ts.ClassDeclaration): { starts: Start[]; to: Map<ts.Node, Given[]> } => {
    const known = handed.get(cls);
    if (known !== undefined) return known;
    const found: { starts: Start[]; to: Map<ts.Node, Given[]> } = { starts: [], to: new Map() };
    // Answered before it is read, for two components that hand each other to themselves.
    handed.set(cls, found);
    const own = [cls, ...heritage(cls, resolve)];
    // A set is walked in the order it was added to, with what is added on the way.
    const toRead = new Set(renderIn(own));
    for (const start of toRead) {
      walkFrom(cls, start, resolve, (node, _through, insideTheClass) => {
        if (isPutAway(node) || keptByAComponent(node)) return "skip";
        if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
        for (const given of givenTo(node)) {
          const fn = theFunctionIn(given, own, insideTheClass, resolve);
          if (fn === undefined || !first.callsProp(given.tag, given.as, isAsyncBody(fn.body))) continue;
          let one = found.starts.find(({ body }) => body === fn.body);
          if (one === undefined) {
            const name = installedAs(given.tag, resolve)?.node.name ?? classNamed(given.tag, resolve)?.name?.text;
            one = {
              ...fn,
              through: [`${name ?? "?"}.render`, fn.name],
              isShown: () => isHandedToBeShown(cls, fn.body, AS_MARKUP),
            };
            found.starts.push(one);
            found.to.set(fn.body, []);
          }
          found.to.get(fn.body)?.push(given);
          // The markup of one nobody shows builds nothing, so it hands nothing over either.
          if (first.showsAnswerOf(given.tag, given.as, AS_MARKUP)) toRead.add(one);
        }
      });
    }
    return found;
  };

  const isHandedToBeShown = (cls: ts.ClassDeclaration, body: ts.Node, path: readonly string[]): boolean =>
    (handedOf(cls).to.get(body) ?? []).some(({ tag, as }) => first.showsAnswerOf(tag, as, path));

  const once = askedOnce();
  const shownValues = new Map<ts.ClassDeclaration, ShownValues>();
  const first: FirstRender = {
    builds: (cls) => ts.isClassDeclaration(cls) && page().classes.has(cls),
    sends: (element) => page().sent.has(element),
    get installed() {
      return page().installed;
    },
    builtBy,
    showsChildren: showsItsChildren,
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
    callsProp(tag, name, isAsync) {
      const installed = installedAs(tag, resolve);
      // What a package does with a promise its graph does not say.
      if (installed !== undefined) return !isAsync && installed.node.firstRender?.calls?.includes(name) === true;
      const cls = resolve.coreName(tag) === undefined ? classNamed(tag, resolve) : undefined;
      return cls !== undefined && first.shownIn(cls).callsProp(name, isAsync);
    },
    showsAnswerOf(tag, name, path) {
      const installed = installedAs(tag, resolve);
      if (installed !== undefined) {
        const { showsAnswerOf, placesAnswerOf } = installed.node.firstRender ?? {};
        if (path.length === 0) return showsAnswerOf?.includes(name) === true;
        // Put there as it is, a list is there with all that is in it. Which part of an object is the graph does not say.
        const isOfTheWhole = path.every((one, at) => /^\d+$/.test(one) || (at === path.length - 1 && isAsMarkup(path)));
        return isOfTheWhole && placesAnswerOf?.includes(name) === true;
      }
      const cls = resolve.coreName(tag) === undefined ? classNamed(tag, resolve) : undefined;
      return cls !== undefined && first.shownIn(cls).showsAnswerOf(name, path);
    },
    handedIn: (cls) => handedOf(cls).starts,
    showsHanded: (cls, fn, path) =>
      ts.isFunctionLike(fn) && "body" in fn && isHandedToBeShown(cls, fn.body as ts.Node, path),
    reported: new Set(),
  };
  return first;
}

function isAsyncBody(body: ts.Node): boolean {
  return ts.isFunctionLike(body.parent) && isAsync(body.parent);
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
