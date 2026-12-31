import ts from "typescript";
import { positionOf } from "../syntax";
import { type Half, walkFirstRender } from "./first-render";
import { isTheGlobal } from "./globals";
import { namesThePlatform } from "./platform";
import type { Resolver, Rule } from "./rule";
import type { ShownValues } from "./shown-value";

/**
 * Something only a browser knows — the window's size, what is in `localStorage`, the reader's language —
 * read by code the first render surely runs, in a project that renders on a server.
 *
 * ## Why nothing else says it
 *
 * Nine faults were planted in an app with a test for every page. `window.innerWidth` in a render passed
 * every one of them: the build, the app's own tests, and a test that renders each page on the server and
 * hydrates it. In a test the server half has jsdom's `window` too, so both sides read the same number. On
 * a real server it is `undefined`, and the reader's page is built from that.
 *
 * ## What the server answers, measured with `installDom` on Node 26
 *
 * `window` and `document` are objects, so `typeof window !== "undefined"` holds and guards nothing. On
 * them, `localStorage`, `innerWidth`, `matchMedia`, `screen` and the rest of `ABSENT` are `undefined`,
 * and all but the storage pair throw a `ReferenceError` written bare, that pair too before Node 25. So are
 * `navigator.language` and the rest of `navigator`, but for a `userAgent` of a browser nobody is using.
 *
 * ## Where it stays quiet
 *
 * On any branch, and in a component only a branch shows — see `first-render.ts`: that is the documented
 * way to show a thing only a browser knows. And where the read does not throw and its value is not surely
 * shown — see `shown-value.ts`: the browser runs the same line again, so a click handler finds the right
 * value. One the first render does show is the mismatch, `?? 800` or a `catch` beside it or not: each side
 * shows its own answer.
 */
export interface BrowserReadInTheFirstRenderIssue {
  /** The component or hook. */
  component: string;
  /** What was read — `window.innerWidth`, `localStorage`, `navigator.language`. */
  read: string;
  /** Whether a server has no such thing, rather than an answer of its own. */
  absent: boolean;
  /** Whether a field's initializer reads it, the render, or a lifecycle the server runs too. */
  half: Half;
  /** How the first render got there: the field or `render`, then each helper. */
  through: readonly string[];
  file: string;
  line: number;
  column: number;
}

/** On `window` in a browser, and `undefined` there during a server render. */
const ABSENT: ReadonlySet<string> = new Set([
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "matchMedia",
  "innerWidth",
  "innerHeight",
  "outerWidth",
  "outerHeight",
  "scrollX",
  "scrollY",
  "pageXOffset",
  "pageYOffset",
  "devicePixelRatio",
  "screen",
  "visualViewport",
]);

/** On `document` in a browser, and `undefined` there during a server render. */
const ABSENT_ON_DOCUMENT: ReadonlySet<string> = new Set(["cookie", "referrer", "visibilityState", "hidden"]);

interface Read {
  read: string;
  absent: boolean;
}

/** `window` itself, or `navigator` or `document` — bare, or read off `window`. */
function ownerOf(node: ts.Expression, resolve: Resolver): "window" | "document" | "navigator" | undefined {
  const at = unwrapped(node);
  if (ts.isIdentifier(at)) {
    if (at.text === "navigator") return namesThePlatform(at, resolve) ? "navigator" : undefined;
    if (!isTheGlobal(at, resolve)) return undefined;
    return at.text === "document" ? "document" : "window";
  }
  if (!ts.isPropertyAccessExpression(at) || ownerOf(at.expression, resolve) !== "window") return undefined;
  const name = at.name.text;
  return name === "document" || name === "navigator" ? name : undefined;
}

export function unwrapped(node: ts.Expression): ts.Expression {
  let at = node;
  while (ts.isParenthesizedExpression(at) || ts.isNonNullExpression(at) || ts.isAsExpression(at)) at = at.expression;
  return at;
}

/** Whether a server has this member of that owner, or an answer of its own. `undefined` for the rest. */
function judged(owner: "window" | "document" | "navigator" | undefined, member: string): boolean | undefined {
  // Measured: `userAgent` is the one a server answers, with a browser nobody is using.
  if (owner === "navigator") return member !== "userAgent";
  if (owner === "window" && ABSENT.has(member)) return true;
  if (owner === "document" && ABSENT_ON_DOCUMENT.has(member)) return true;
  return undefined;
}

/** What this node reads from the browser, written any of the ways a member of a global is. */
export function browserRead(node: ts.Node, resolve: Resolver): Read | undefined {
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const member = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : undefined;
    if (member === undefined) return undefined;
    const absent = judged(ownerOf(node.expression, resolve), member);
    return absent === undefined ? undefined : { read: node.getText(), absent };
  }

  // `"matchMedia" in window`
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword) {
    if (!ts.isStringLiteralLike(node.left) || judged(ownerOf(node.right, resolve), node.left.text) !== true)
      return undefined;
    return { read: node.getText(), absent: true };
  }

  // `const { innerWidth } = window`
  if (ts.isBindingElement(node) && node.dotDotDotToken === undefined) {
    const declared = node.parent.parent;
    if (!ts.isVariableDeclaration(declared) || declared.initializer === undefined) return undefined;
    const named = node.propertyName ?? node.name;
    if (!ts.isIdentifier(named)) return undefined;
    const absent = judged(ownerOf(declared.initializer, resolve), named.text);
    return absent === undefined ? undefined : { read: `{ ${named.text} } = ${declared.initializer.getText()}`, absent };
  }

  if (ts.isIdentifier(node) && ABSENT.has(node.text) && isBareRead(node) && namesThePlatform(node, resolve)) {
    return { read: node.text, absent: true };
  }
  return undefined;
}

/** A name standing for its value, rather than naming a member, an attribute or a declaration. */
function isBareRead(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node;
  if (
    ts.isBindingElement(parent) ||
    ts.isVariableDeclaration(parent) ||
    ts.isParameter(parent) ||
    ts.isPropertyDeclaration(parent)
  ) {
    return parent.initializer === node;
  }
  return !ts.isJsxAttribute(parent) && !ts.isClassElement(parent) && !ts.isObjectLiteralElement(parent)
    ? true
    : ts.isShorthandPropertyAssignment(parent);
}

/** `document.cookie = …` */
function isWritten(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
}

/** Whether a server render throws at this read, rather than going on with `undefined`. */
function throwsThere({ absent }: Read, node: ts.Node, values: ShownValues): boolean {
  if (!absent) return false;
  // Bare, the name itself is what is missing: a `ReferenceError`, whatever is done with it.
  if (ts.isIdentifier(node) || (!ts.isBindingElement(node) && needsAValue(node))) return !values.isCaught(node);
  // `const { screen: { width } } = window`
  if (ts.isBindingElement(node) && !ts.isIdentifier(node.name)) {
    return node.initializer === undefined && !values.isCaught(node);
  }
  return values.failsLater(node, needsAValue);
}

/** Whether `undefined` standing here throws: a member read off it, called, spread or destructured. */
function needsAValue(node: ts.Node): boolean {
  let at = node;
  while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent) || ts.isNonNullExpression(at.parent)) {
    at = at.parent;
  }
  const parent = at.parent;
  if (ts.isVariableDeclaration(parent)) return parent.initializer === at && !ts.isIdentifier(parent.name);
  if (ts.isSpreadElement(parent)) return true;
  if (ts.isForOfStatement(parent)) return parent.expression === at;
  return (
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) || ts.isCallExpression(parent)) &&
    parent.expression === at &&
    parent.questionDotToken === undefined
  );
}

export const browserReadInTheFirstRender = {
  id: "browser-read-in-the-first-render",
  needsServerRendering: true,

  report: {
    severity: "error",
    reportedWhen:
      "`localStorage`, `window.innerWidth`, `matchMedia`, `navigator.language` or another thing only a browser knows is read by code the first render surely runs, on no branch, a function handed as a prop to a component that surely calls it among it, in a project that renders on a server, where the read throws there — in a field, a render, or a `@created` or `@mounted` with no `env` — or the first render shows what it answers",
    alsoReportedAs: "RMD007",
    heading: (found) => `${found.length} read(s) of the browser in the first render, which a server runs too:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}> reads \`${issue.read}\` — reached by ${issue.through.join(" → ")}. ` +
        (issue.absent ? "A server has no such thing." : "On a server this is not the reader's browser."),
    ],
    advice:
      "The first render runs on the server, and there it answers `undefined`, throws, or describes a\n" +
      "browser nobody is using. Read it once the page is in a browser, and keep it in `@state`:\n\n" +
      "    @state wide = false;\n" +
      '    @mounted({ env: "client" }) measure() { this.wide = window.innerWidth > 900; }\n\n' +
      "A default beside the read — `?? 800`, a `catch` — keeps the server from throwing, and the two sides\n" +
      "still show two things. A value the first render does not show may be read from the browser, where that does not throw.\n\n" +
      '`typeof window !== "undefined"` does not help: a server render has a `window`, with none of this\n' +
      "on it.\n\n" +
      "`Table.render → row` is a function handed over as a prop, `<Table row={this.row} />`, which `Table`\n" +
      "calls in its first render.\n\n" +
      "A component shown only once such a field is set — `this.isClient ? <Chart /> : <Skeleton />` —\n" +
      "never renders on the server, and may read the browser wherever it likes.\n\n",
  },

  read(cls, { self, resolve }) {
    const first = resolve.firstRender();
    if (!first.builds(cls)) return [];
    return readsInTheFirstRender(cls, resolve, first.reported).map(({ node, ...read }) => ({
      component: self.name,
      ...read,
      ...positionOf(node),
    }));
  },
} as const satisfies Rule<BrowserReadInTheFirstRenderIssue>;

/** One read the rule is about, and the node to point at. */
interface FoundRead extends Read, Pick<BrowserReadInTheFirstRenderIssue, "half" | "through"> {
  node: ts.Node;
}

/** What the first render of this class reads from the browser, apart from what is in `reported` already. */
export function readsInTheFirstRender(
  cls: ts.ClassDeclaration,
  resolve: Resolver,
  reported: Set<ts.Node>,
): FoundRead[] {
  const found: FoundRead[] = [];
  const readIn = (half: Half): void =>
    walkFirstRender(cls, half, resolve, (node, through, { isBefore }) => {
      const read = browserRead(node, resolve);
      if (read === undefined) return;
      if (isWritten(node) || reported.has(node)) return "skip";
      const values = resolve.firstRender().shownIn(cls);
      // `typeof localStorage` never throws, and each side has its own answer to it.
      const isAsked = ts.isTypeOfExpression(node.parent);
      if (isAsked && !read.absent) return "skip";
      // A helper two fields call is reported for the one that is shown.
      const isShown =
        (half !== "lifecycle" || isBefore === true) &&
        values.shows(isAsked ? node.parent : node) &&
        (half !== "field" || values.showsField(through[0] ?? ""));
      if (isShown || (!isAsked && throwsThere(read, node, values))) {
        reported.add(node);
        found.push({ node, ...read, half, through: [...through] });
      }
      return "skip";
    });
  readIn("render");
  readIn("field");
  readIn("lifecycle");
  return found;
}
