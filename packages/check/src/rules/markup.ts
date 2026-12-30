import ts from "typescript";
import type { NodeMarkup } from "../graph";
import { memberName } from "../syntax";
import { coreElementTag } from "./coreElements";
import { isNothing, openingOf, tagOf } from "./element";
import { classNamed, isChildren, isOwnProps } from "./first-render";
import { NOT_INSIDE_ITSELF, enclosingElement } from "./html";
import { heritage } from "./render-reach";
import type { JsxElementLike, Resolver } from "./rule";

/**
 * What a component's markup is to the markup around it: the tags it surely gives, and the ones its children stand
 * in. HTML allows an element by where it stands, and a component adds nothing of its own to the page, so
 * `<a><NavLink /></a>` is a link in a link though neither file shows two.
 *
 * ## What is sure
 *
 * A tag every way through the render gives. `if (this.open) return <tr className="open" />; return <tr />` gives a
 * `<tr>`, and `href ? <a /> : <button />` gives neither, as the app may never ask for the link.
 *
 * A render that gives a `<tr>` or nothing gives a `<tr>`: wherever a row may not stand it is wrong each time it
 * shows. That holds for the whole of what is given and not for a part of it: beside other markup, or deeper in it,
 * the app may use the component without that part. A list gives its row or nothing, and what is in the row counts
 * as in it, for nobody writes a list to stay empty.
 *
 * Where the children stand is another question, and a branch does not matter to it: shown, they are there. It is
 * answered when every mention of them in the class was met on the way, and all of them stand in the same tags.
 *
 * ## What it does not follow
 *
 * Markup handed over in a prop, what a function outside the class answers, a `let`, and children passed on in a
 * spread. Each is a miss and not a wrong report. What a package's component gives of another package is written
 * into its graph as it was when it was built.
 */
export type ReadMarkup = (tag: ts.JsxTagNameExpression) => NodeMarkup | undefined;

/** The tags one piece of markup surely gives. */
interface Given {
  outermost: ReadonlySet<string>;
  /** Those anywhere in it that may not stand in one of their own kind. */
  inside: ReadonlySet<string>;
  /** It may also give nothing at all. */
  mayBeNothing: boolean;
}

/** Something is given, and what is not known. */
const UNKNOWN: Given = { outermost: new Set(), inside: new Set(), mayBeNothing: false };
/** `null`, `false`, and a render that returns nothing. */
const NOTHING: Given = { ...UNKNOWN, mayBeNothing: true };

/** Everything given side by side. */
function both(all: readonly Given[]): Given {
  const parts = all.filter((one) => one !== NOTHING);
  const [only] = parts;
  if (only === undefined) return NOTHING;
  if (parts.length === 1) return only;
  return {
    outermost: new Set(parts.flatMap((one) => (one.mayBeNothing ? [] : [...one.outermost]))),
    inside: new Set(parts.flatMap((one) => [...one.inside])),
    mayBeNothing: parts.every((one) => one.mayBeNothing),
  };
}

/** What is given whichever of these it comes to. */
function either(all: readonly Given[]): Given {
  const [first, ...rest] = all.filter((one) => one !== NOTHING);
  if (first === undefined) return NOTHING;
  const mayBeNothing = all.some((one) => one.mayBeNothing);
  const inAll = (of: "outermost" | "inside"): Set<string> =>
    new Set([...first[of]].filter((tag) => rest.every((one) => one[of].has(tag))));
  return { outermost: inAll("outermost"), inside: all.includes(NOTHING) ? new Set() : inAll("inside"), mayBeNothing };
}

/** Reads each class once a run. */
export function markupReader(resolve: Resolver): {
  ofTag: ReadMarkup;
  ofClass(cls: ts.ClassDeclaration): NodeMarkup | undefined;
} {
  const known = new Map<ts.ClassDeclaration, NodeMarkup | undefined>();

  const ofTag: ReadMarkup = (tag) => {
    const element = coreElementTag(tag, resolve);
    if (element !== undefined) return { outermost: [element], around: [element] };
    const written = resolve.installed(tag)?.node.markup;
    if (written !== undefined) return written;
    const cls = classNamed(tag, resolve);
    return cls === undefined ? undefined : ofClass(cls);
  };

  const ofClass = (cls: ts.ClassDeclaration): NodeMarkup | undefined => {
    if (known.has(cls)) return known.get(cls);
    // Answered before it is read, for a component that renders itself.
    known.set(cls, undefined);
    const said = read(cls);
    known.set(cls, said);
    return said;
  };

  function read(cls: ts.ClassDeclaration): NodeMarkup | undefined {
    const chain = [cls, ...heritage(cls, resolve)];
    const memberCalled = (name: string): ts.ClassElement | undefined => {
      for (const one of chain) {
        const found = one.members.find((member) => memberName(member) === name);
        if (found !== undefined) return found;
      }
      return undefined;
    };

    const met = new Set<ts.Node>();
    /** Each place the children were met in: the tags around them, or `undefined` for one inside what is not known. */
    const places: (readonly string[] | undefined)[] = [];
    const open = new Set<ts.Node>();

    type Above = readonly string[] | undefined;

    /** What a function answers, unless it is being read already. */
    const answered = (fn: ts.Node | undefined, above: Above): Given => {
      if (fn === undefined || open.has(fn)) return UNKNOWN;
      const body = (fn as ts.FunctionLikeDeclaration).body;
      if (body === undefined) return UNKNOWN;
      open.add(fn);
      const given = ts.isBlock(body) ? returned(body, above) : place(body, above);
      open.delete(fn);
      return given;
    };

    const returned = (body: ts.Block, above: Above): Given => {
      const ways: Given[] = [];
      (function look(node: ts.Node): void {
        if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
        if (ts.isReturnStatement(node)) ways.push(node.expression ? place(node.expression, above) : NOTHING);
        else ts.forEachChild(node, look);
      })(body);
      const last = body.statements.at(-1);
      const mayRunOut = last === undefined || !(ts.isReturnStatement(last) || ts.isThrowStatement(last));
      return either(mayRunOut ? [...ways, NOTHING] : ways);
    };

    /** What is given where this stands, and on the way every place the children are shown in. */
    const place = (node: ts.Node, above: Above): Given => {
      if (isChildren(node, resolve)) {
        met.add(node);
        places.push(above);
        return UNKNOWN;
      }
      if (ts.isJsxText(node)) return node.text.trim() === "" ? NOTHING : UNKNOWN;
      if (node.kind === ts.SyntaxKind.FalseKeyword || (ts.isExpression(node) && isNothing(node))) return NOTHING;
      if (ts.isJsxFragment(node)) return both(node.children.map((child) => place(child, above)));
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) return element(node, above);
      if (ts.isJsxExpression(node)) return node.expression ? place(node.expression, above) : NOTHING;
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) {
        return place(node.expression, above);
      }
      if (ts.isArrayLiteralExpression(node)) return both(node.elements.map((one) => place(one, above)));
      if (ts.isConditionalExpression(node)) {
        return either([place(node.whenTrue, above), place(node.whenFalse, above)]);
      }
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return either([place(node.right, above), NOTHING]);
        if (operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken) {
          return either([place(node.left, above), place(node.right, above)]);
        }
        return UNKNOWN;
      }
      if (ts.isCallExpression(node)) return called(node, above);
      if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) {
        const member = memberCalled(node.name.text);
        return member !== undefined && ts.isGetAccessorDeclaration(member) ? answered(member, above) : UNKNOWN;
      }
      if (ts.isIdentifier(node)) {
        const declared = resolve(node)?.declarations?.[0];
        const isConst =
          declared !== undefined &&
          ts.isVariableDeclaration(declared) &&
          (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0;
        if (!isConst || declared.initializer === undefined || open.has(declared)) return UNKNOWN;
        open.add(declared);
        const given = place(declared.initializer, above);
        open.delete(declared);
        return given;
      }
      return UNKNOWN;
    };

    /** `this.head()`, `rows.map(row)` or `list(rows, row)`. */
    const called = (call: ts.CallExpression, above: Above): Given => {
      const callee = call.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.expression.kind === ts.SyntaxKind.ThisKeyword) {
        return answered(functionOf(memberCalled(callee.name.text)), above);
      }
      const isMap = ts.isPropertyAccessExpression(callee) && callee.name.text === "map";
      const row = isMap ? call.arguments[0] : resolve.coreName(callee) === "list" ? call.arguments[1] : undefined;
      if (row === undefined) return UNKNOWN;
      const isOwn = ts.isPropertyAccessExpression(row) && row.expression.kind === ts.SyntaxKind.ThisKeyword;
      const isWritten = ts.isArrowFunction(row) || ts.isFunctionExpression(row);
      const given = answered(isOwn ? functionOf(memberCalled(row.name.text)) : isWritten ? row : undefined, above);
      return given === NOTHING ? NOTHING : { ...given, mayBeNothing: true };
    };

    const element = (node: JsxElementLike, above: Above): Given => {
      const children = ts.isJsxElement(node) ? node.children : [];
      const tag = tagOf(node);
      if (tag !== undefined) {
        const inner = both(children.map((child) => place(child, above && [...above, tag])));
        const own = NOT_INSIDE_ITSELF.has(tag) ? [tag] : [];
        return { outermost: new Set([tag]), inside: new Set([...own, ...inner.inside]), mayBeNothing: false };
      }
      const markup = ofTag(openingOf(node).tagName);
      const around = markup?.around;
      const inner = both(children.map((child) => place(child, above && around && [...above, ...around])));
      const isShown = children.length > 0 && !resolve.firstRender().keepsToItself(children[0]!);
      const own: Given = {
        outermost: new Set(markup?.outermost),
        inside: new Set(markup?.inside),
        mayBeNothing: markup?.mayBeNothing === true,
      };
      if (!isShown || around === undefined) return own;
      const isAllThereIs = around.length === 0 && own.outermost.size === 0;
      const { outermost, mayBeNothing } = isAllThereIs ? inner : own;
      return { outermost, inside: new Set([...own.inside, ...inner.inside]), mayBeNothing };
    };

    const render = memberCalled("render");
    if (render === undefined) return undefined;
    const { outermost, inside, mayBeNothing } = answered(functionOf(render), []);
    const [first, ...others] = places;
    const isOnePlace =
      first !== undefined && others.every((one) => one !== undefined && one.join(" ") === first.join(" "));
    const around = isOnePlace && mentionsOfChildren(chain).every((node) => met.has(node)) ? first : undefined;
    if (outermost.size === 0 && inside.size === 0 && around === undefined) return undefined;
    return {
      ...(outermost.size > 0 ? { outermost: [...outermost].sort() } : {}),
      ...(outermost.size > 0 && mayBeNothing ? { mayBeNothing } : {}),
      ...(inside.size > 0 ? { inside: [...inside].sort() } : {}),
      ...(around === undefined ? {} : { around: [...around] }),
    };
  }

  /**
   * Whether this hands the children on with the rest of the props: `<a {...this.props} />`, `field(this.props)` or
   * `const { href, ...rest } = this.props`. Not beside children written out, which replace the ones in a spread.
   */
  function handsAllOn(props: ts.Expression): boolean {
    const parent = props.parent;
    if (ts.isPropertyAccessExpression(parent)) return false;
    if (ts.isElementAccessExpression(parent) && ts.isStringLiteralLike(parent.argumentExpression)) {
      return parent.argumentExpression.text === "children";
    }
    if (ts.isVariableDeclaration(parent)) {
      if (!ts.isObjectBindingPattern(parent.name)) return false;
      const { elements } = parent.name;
      const takesChildren = elements.some((one) => (one.propertyName ?? one.name).getText() === "children");
      return !takesChildren && elements.some((one) => one.dotDotDotToken !== undefined);
    }
    // A constructor that sets them: `this.props = props`.
    if (ts.isBinaryExpression(parent) && parent.left === props) return false;
    if (!ts.isJsxSpreadAttribute(parent)) return true;
    const element = parent.parent.parent.parent;
    return !ts.isJsxElement(element) || element.children.every((one) => ts.isJsxText(one) && one.text.trim() === "");
  }

  /** Every place a class names its children, but where it only gives them another name. */
  function mentionsOfChildren(chain: readonly ts.ClassLikeDeclaration[]): ts.Node[] {
    const found: ts.Node[] = [];
    const look = (node: ts.Node): void => {
      if (ts.isBindingElement(node)) return;
      if (isChildren(node, resolve)) {
        const parent = node.parent;
        if (!ts.isVariableDeclaration(parent)) found.push(node);
        return;
      }
      if (ts.isExpression(node) && isOwnProps(node, resolve) && handsAllOn(node)) found.push(node);
      ts.forEachChild(node, look);
    };
    for (const one of chain) look(one);
    return found;
  }

  return { ofTag, ofClass };
}

/** A method, or the function a field holds. */
function functionOf(member: ts.ClassElement | undefined): ts.Node | undefined {
  if (member === undefined) return undefined;
  if (ts.isMethodDeclaration(member)) return member;
  const held = ts.isPropertyDeclaration(member) ? member.initializer : undefined;
  return held !== undefined && (ts.isArrowFunction(held) || ts.isFunctionExpression(held)) ? held : undefined;
}

/** A tag an element stands in, and the component that puts it there, when the source does not show it. */
export interface Around {
  tag: string;
  by?: string;
}

/**
 * The tags this element stands in, nearest first, through every component whose markup is known. Ends at one whose
 * is not, and where the element is handed back to somebody else.
 */
export function* tagsAround(element: JsxElementLike, resolve: Resolver): Generator<Around> {
  for (let at = enclosingElement(element); at !== undefined; at = enclosingElement(at)) {
    const tag = tagOf(at);
    if (tag !== undefined) {
      yield { tag };
      continue;
    }
    const named = openingOf(at).tagName;
    const around = resolve.markupOf(named)?.around;
    if (around === undefined) return;
    for (const one of [...around].reverse()) yield { tag: one, by: named.getText() };
  }
}
