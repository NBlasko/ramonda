import ts from "typescript";
import { positionOf } from "../syntax";
import { type Half, walkFirstRender } from "./first-render";
import { isTheGlobal } from "./globals";
import { namesThePlatform } from "./platform";
import type { Resolver, Rule } from "./rule";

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
 * and all but the storage pair throw a `ReferenceError` written bare. `navigator` is there and describes
 * a browser nobody is using.
 *
 * ## Where it stays quiet
 *
 * On any branch, and in a component only a branch shows — see `first-render.ts`: that is the documented
 * way to show a thing only a browser knows. In a field, where the source answers for a server with no
 * such thing: `window.innerWidth ?? 800`, `window.localStorage?.getItem(…)`, a `try` with a `catch`. Not in
 * a render, where that is the mismatch.
 */
export interface BrowserReadInTheFirstRenderIssue {
  /** The component or hook. */
  component: string;
  /** What was read — `window.innerWidth`, `localStorage`, `navigator.language`. */
  read: string;
  /** Whether a server has no such thing, rather than an answer of its own. */
  absent: boolean;
  /** Whether a field's initializer reads it, or the render. */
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

function unwrapped(node: ts.Expression): ts.Expression {
  let at = node;
  while (ts.isParenthesizedExpression(at) || ts.isNonNullExpression(at) || ts.isAsExpression(at)) at = at.expression;
  return at;
}

/** Whether a server has this member of that owner, or an answer of its own. `undefined` for the rest. */
function judged(owner: "window" | "document" | "navigator" | undefined, member: string): boolean | undefined {
  if (owner === "navigator") return false;
  if (owner === "window" && ABSENT.has(member)) return true;
  if (owner === "document" && ABSENT_ON_DOCUMENT.has(member)) return true;
  return undefined;
}

/** What this node reads from the browser, written any of the ways a member of a global is. */
function browserRead(node: ts.Node, resolve: Resolver): Read | undefined {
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
  if (ts.isBindingElement(parent) || ts.isVariableDeclaration(parent) || ts.isParameter(parent)) {
    return parent.initializer === node;
  }
  return !ts.isJsxAttribute(parent) && !ts.isClassElement(parent) && !ts.isObjectLiteralElement(parent)
    ? true
    : ts.isShorthandPropertyAssignment(parent);
}

/** `typeof localStorage` asks and reads nothing; `document.cookie = …` writes. */
function onlyAskedOrWritten(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isTypeOfExpression(parent) ||
    (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  );
}

/** Whether the source says beside the read what to do where there is no such thing. */
function answeredFor(node: ts.Node): boolean {
  // Written bare it throws before anything beside it is read.
  if (ts.isIdentifier(node)) return false;
  let at = node;
  while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent;
  const parent = at.parent;

  if (ts.isBindingElement(at)) return at.initializer !== undefined;
  if (
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) || ts.isCallExpression(parent)) &&
    parent.expression === at
  ) {
    return parent.questionDotToken !== undefined;
  }
  if (ts.isConditionalExpression(parent)) return parent.condition === at;
  if (ts.isIfStatement(parent) || ts.isPrefixUnaryExpression(parent)) return true;
  if (!ts.isBinaryExpression(parent)) return false;

  const operator = parent.operatorToken.kind;
  const [asksWhetherItIsThere, other] = [
    operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      operator === ts.SyntaxKind.EqualsEqualsToken ||
      operator === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      operator === ts.SyntaxKind.ExclamationEqualsToken,
    parent.left === at ? parent.right : parent.left,
  ];
  if (asksWhetherItIsThere) {
    return other.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(other) && other.text === "undefined");
  }
  return (
    parent.left === at &&
    (operator === ts.SyntaxKind.QuestionQuestionToken ||
      operator === ts.SyntaxKind.BarBarToken ||
      operator === ts.SyntaxKind.AmpersandAmpersandToken)
  );
}

export const browserReadInTheFirstRender = {
  id: "browser-read-in-the-first-render",
  needsServerRendering: true,

  report: {
    severity: "error",
    reportedWhen:
      "`localStorage`, `window.innerWidth`, `matchMedia`, `navigator.language` or another thing only a browser knows is read by code the first render surely runs — a render or a field's initializer, on no branch — in a project that renders on a server",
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
      '`typeof window !== "undefined"` does not help: a server render has a `window`, with none of this\n' +
      "on it.\n\n" +
      "A component shown only once such a field is set — `this.isClient ? <Chart /> : <Skeleton />` —\n" +
      "never renders on the server, and may read the browser wherever it likes.\n\n",
  },

  read(cls, { self, resolve }) {
    const part = resolve.inTheFirstRender(cls);
    if (part === undefined) return [];

    const found: BrowserReadInTheFirstRenderIssue[] = [];
    walkFirstRender(cls, part, resolve, (node, through, half) => {
      const read = browserRead(node, resolve);
      if (read === undefined) return;
      if (!onlyAskedOrWritten(node) && !(half === "field" && answeredFor(node))) {
        found.push({ component: self.name, ...read, half, through: [...through], ...positionOf(node) });
      }
      return "skip";
    });
    return found;
  },
} as const satisfies Rule<BrowserReadInTheFirstRenderIssue>;
