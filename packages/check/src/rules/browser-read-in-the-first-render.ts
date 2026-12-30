import ts from "typescript";
import { memberName, positionOf, thisMemberWritten, writesUnder } from "../syntax";
import { type Half, walkFirstRender } from "./first-render";
import { isTheGlobal } from "./globals";
import { namesThePlatform } from "./platform";
import { clientOnlyBecause } from "./lifecycle-env";
import { hasDecorator, heritage } from "./render-reach";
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
 * and all but the storage pair throw a `ReferenceError` written bare, that pair too before Node 25. So are
 * `navigator.language` and the rest of `navigator`, but for a `userAgent` of a browser nobody is using.
 *
 * ## Where it stays quiet
 *
 * On any branch, and in a component only a branch shows — see `first-render.ts`: that is the documented
 * way to show a thing only a browser knows. And in a field whose read does not throw and which the first
 * render does not read: the browser runs the initializer again, so a click handler finds the right value.
 * A field the render does read is the mismatch, `?? 800` or a `catch` beside it or not: each side shows
 * its own answer.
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
  // Measured: `userAgent` is the one a server answers, with a browser nobody is using.
  if (owner === "navigator") return member !== "userAgent";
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

/** `typeof localStorage` asks and reads nothing; `document.cookie = …` writes. */
function onlyAskedOrWritten(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isTypeOfExpression(parent) ||
    (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  );
}

/** The declaration of the local this read is the value of, or is a part of: `const { innerWidth } = window`. */
function heldBy(node: ts.Node): ts.Node | undefined {
  for (let at = node; at !== undefined && !ts.isStatement(at) && !ts.isFunctionLike(at); at = at.parent) {
    if (ts.isBindingElement(at)) return at;
    if (ts.isVariableDeclaration(at)) return ts.isIdentifier(at.name) ? at : undefined;
  }
  return undefined;
}

/** Whether a server render throws at this read, rather than going on with `undefined`. */
function throwsThere({ absent }: Read, node: ts.Node): boolean {
  if (!absent || ts.isBindingElement(node)) return false;
  if (ts.isIdentifier(node)) return true;
  let at = node;
  while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent) || ts.isNonNullExpression(at.parent)) {
    at = at.parent;
  }
  const parent = at.parent;
  return (
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) || ts.isCallExpression(parent)) &&
    parent.expression === at &&
    parent.questionDotToken === undefined
  );
}

/**
 * Whether a field crosses to the browser as the server has it, so both sides show one answer. `@state` and
 * `@persist` are carried in the page, but for a primitive the field's own initializer gave: the browser runs
 * that again. So this is `false` only for a value known to be a primitive, in a class with no server
 * lifecycle that writes the field or calls something that may.
 */
function travels(cls: ts.ClassDeclaration, field: ts.PropertyDeclaration, resolve: Resolver): boolean {
  if (!hasDecorator(field, "state", resolve) && !hasDecorator(field, "persist", resolve)) return false;
  const typed = ts.isIdentifier(field.name) && resolve.holdsOnlyText(field.name);
  if (!typed && !(field.type === undefined && isAPrimitive(field.initializer, resolve))) return true;

  const name = memberName(field);
  return [cls, ...heritage(cls, resolve)].some((one) =>
    one.members.some((member) => {
      if (!hasDecorator(member, "created", resolve) && !hasDecorator(member, "mounted", resolve)) return false;
      if (clientOnlyBecause(member, { resolve }) !== undefined) return false;
      let written = false;
      writesUnder(member, true, (target) => (written ||= thisMemberWritten(target) === name));
      return written || callsOut(member);
    }),
  );
}

/** Whether a call under this hands the component on: `this.fill()`, `fill(this)`. */
function callsOut(member: ts.Node): boolean {
  return (
    ts.forEachChild(member, function look(node): true | undefined {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isPropertyAccessExpression(callee) && callee.expression.kind === ts.SyntaxKind.ThisKeyword) return true;
        if (node.arguments.some((argument) => argument.kind === ts.SyntaxKind.ThisKeyword)) return true;
      }
      return ts.forEachChild(node, look);
    }) ?? false
  );
}

/**
 * A primitive by how it is written, for a read whose type this analyzer does not have — it never loads the
 * DOM library: the read alone, with a primitive for a default, compared, or in a template.
 */
function isAPrimitive(value: ts.Expression | undefined, resolve: Resolver): boolean {
  if (value === undefined) return false;
  const at = unwrapped(value);
  if (ts.isTemplateExpression(at) || ts.isPrefixUnaryExpression(at)) return true;
  if (ts.isBinaryExpression(at)) {
    const operator = at.operatorToken.kind;
    if (operator !== ts.SyntaxKind.QuestionQuestionToken && operator !== ts.SyntaxKind.BarBarToken) return true;
    // On a server the read answers nothing, so the default is the value.
    return resolve.holdsOnlyText(at.right) || isAPrimitive(at.right, resolve);
  }
  return browserRead(at, resolve) !== undefined;
}

export const browserReadInTheFirstRender = {
  id: "browser-read-in-the-first-render",
  needsServerRendering: true,

  report: {
    severity: "error",
    reportedWhen:
      "`localStorage`, `window.innerWidth`, `matchMedia`, `navigator.language` or another thing only a browser knows is read by code the first render surely runs, on no branch, in a project that renders on a server: in a render, or in a field where the read throws there or the render reads the field",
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
      "still show two things. A field the render never reads may read the browser, where that does not throw.\n\n" +
      '`typeof window !== "undefined"` does not help: a server render has a `window`, with none of this\n' +
      "on it.\n\n" +
      "A component shown only once such a field is set — `this.isClient ? <Chart /> : <Skeleton />` —\n" +
      "never renders on the server, and may read the browser wherever it likes.\n\n",
  },

  read(cls, { self, resolve }) {
    const first = resolve.firstRender();
    if (!first.builds(cls)) return [];

    const found: BrowserReadInTheFirstRenderIssue[] = [];
    /** The members of this component its first render shows. */
    const shown = new Set<string>();
    /** A read a local holds, reported where the first render uses the local. */
    const held = new Map<ts.Node, () => void>();

    const readIn = (half: Half): void =>
      walkFirstRender(cls, half, resolve, (node, through, { field }) => {
        if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) {
          if (half === "render" && first.reachesThePage(node)) shown.add(node.name.text);
        }
        if (held.size > 0 && ts.isIdentifier(node) && isBareRead(node) && first.reachesThePage(node)) {
          for (const declared of resolve(node)?.declarations ?? []) held.get(declared)?.();
        }
        const isShown =
          (half === "render" && first.reachesThePage(node)) ||
          (field !== undefined && shown.has(through[0] ?? "") && !travels(cls, field, resolve));
        if (!isShown && ts.isTryStatement(node.parent) && node === node.parent.tryBlock) {
          if (node.parent.catchClause !== undefined) return "skip";
        }
        const read = browserRead(node, resolve);
        if (read === undefined) return;
        if (onlyAskedOrWritten(node) || first.reported.has(node)) return "skip";
        const report = (): void => {
          if (first.reported.has(node)) return;
          first.reported.add(node);
          found.push({ component: self.name, ...read, half, through: [...through], ...positionOf(node) });
        };
        const local = half === "render" ? heldBy(node) : undefined;
        if (throwsThere(read, node) || (isShown && local === undefined)) report();
        else if (isShown && local !== undefined) held.set(local, report);
        return "skip";
      });
    // The render first: what a field holds matters where the render reads it.
    readIn("render");
    readIn("field");
    return found;
  },
} as const satisfies Rule<BrowserReadInTheFirstRenderIssue>;
