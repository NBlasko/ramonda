import ts from "typescript";
import { memberName } from "../syntax";
import { classNamed, isOwnProps } from "./first-render";
import { unwrap } from "./follow-value";
import { bodyOf, callsItNow, entryPoints, heritage, keepsThis, memberBody, nearest, walkRenders } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * What of a class runs while ANOTHER component renders, because it was handed over as a prop:
 * `<Table row={this.row} />`, where `Table` calls `this.props.row(item)` in its own render.
 *
 * Nothing in the class itself calls `row`, so a walk from its own render never came to it, and a clock read in there
 * or a write of the class's own state was reported by nothing until the page ran. Measured in the runtime: the
 * write is RMD001 and a random read RMD021, both told of the component that called.
 *
 * ## What it follows
 *
 * A prop called in a render, a `@compute` or anything they reach: `this.props.row()`, by way of a local or a
 * destructure, or handed to a list. And one handed on, `<Inner row={this.props.row} />`, to a component that does.
 *
 * ## What it says nothing about
 *
 * An installed component, whose source is not here, but for the two of core's that call theirs. A prop a spread
 * written after it may replace. A hook that calls what it is handed.
 */
export interface FunctionProps {
  /** Every function of this class that a component calls while it renders, and the way to it. */
  handedTo(cls: ts.ClassLikeDeclaration): readonly HandedOver[];
}

export interface HandedOver {
  body: ts.Node;
  through: readonly string[];
  /** Whether `this` in there is the component it is a function of. */
  isOwn: boolean;
}

/** The props core's own components call in their render. */
const CORE_CALLS: ReadonlyMap<string, readonly string[]> = new Map([
  ["ErrorBoundary", ["fallback"]],
  ["AsyncLoad", ["errorFallback"]],
]);

/** What a class does with its props while it renders. */
interface PropUses {
  /** The props it calls, and the way to each call. */
  called: Map<string, readonly string[]>;
  /** The props it hands on. */
  passed: { prop: string; tag: ts.JsxTagNameExpression; as: string }[];
}

/** A component's tag that is given a function, or something that may be one. */
interface Handed {
  tag: ts.JsxTagNameExpression;
  as: string;
  value: ts.Expression;
}

/** The names on the way being asked about, so two components that hand a prop to each other end. */
type Asked = ReadonlySet<string>;

export function functionPropsOf(resolve: Resolver): FunctionProps {
  const usesOf = new Map<ts.ClassLikeDeclaration, PropUses>();
  const tagsOf = new Map<ts.ClassLikeDeclaration, Handed[]>();
  const answers = new Map<ts.ClassLikeDeclaration, readonly HandedOver[]>();
  const ids = new Map<ts.Node, number>();
  const idOf = (node: ts.Node): number => {
    let id = ids.get(node);
    if (id === undefined) ids.set(node, (id = ids.size));
    return id;
  };

  const usesIn = (cls: ts.ClassLikeDeclaration): PropUses => {
    let uses = usesOf.get(cls);
    if (uses === undefined) usesOf.set(cls, (uses = propUses(cls, rendersOf(cls, resolve), resolve)));
    return uses;
  };

  /** The way from the render of what this tag names to its call of this prop. */
  const wayToTheCall = (tag: ts.JsxTagNameExpression, prop: string, asked: Asked): readonly string[] | undefined => {
    const core = resolve.coreName(tag);
    if (core !== undefined) return CORE_CALLS.get(core)?.includes(prop) ? [`${core}.render`] : undefined;
    const cls = classNamed(tag, resolve);
    if (cls === undefined) return undefined;
    const question = `${idOf(cls)} ${prop}`;
    if (asked.has(question)) return undefined;
    return wayIn(cls, prop, new Set([...asked, question]));
  };

  const wayIn = (cls: ts.ClassLikeDeclaration, prop: string, asked: Asked): readonly string[] | undefined => {
    const uses = usesIn(cls);
    const name = cls.name?.text ?? "?";
    const called = uses.called.get(prop);
    if (called !== undefined) return [`${name}.${called[0]}`, ...called.slice(1)];
    for (const one of uses.passed) {
      const way = one.prop === prop ? wayToTheCall(one.tag, one.as, asked) : undefined;
      if (way !== undefined) return [`${name}.render`, ...way];
    }
    // `row() { return this.props.cell(); }`, which it hands to a component of its own.
    for (const one of handed(cls, asked)) {
      const way = one.isOwn ? propUses(cls, [one], resolve).called.get(prop) : undefined;
      if (way !== undefined) return way;
    }
    return undefined;
  };

  const handed = (cls: ts.ClassLikeDeclaration, asked: Asked): HandedOver[] => {
    let tags = tagsOf.get(cls);
    if (tags === undefined) tagsOf.set(cls, (tags = tagsIn(cls, resolve)));
    const found: HandedOver[] = [];
    for (const { tag, as, value } of tags) {
      const functions = functionsIn(value, as, cls, resolve);
      const way = functions.length === 0 ? undefined : wayToTheCall(tag, as, asked);
      if (way === undefined) continue;
      for (const { name, body, isOwn } of functions) found.push({ body, through: [...way, name], isOwn });
    }
    return found;
  };

  return {
    handedTo(cls) {
      let answer = answers.get(cls);
      if (answer === undefined) answers.set(cls, (answer = handed(cls, new Set())));
      return answer;
    },
  };
}

/** Where the renders of a class begin, a base's too: the nearest `render`, and every `@compute`. */
function rendersOf(cls: ts.ClassLikeDeclaration, resolve: Resolver): HandedOver[] {
  const found = new Map<string, HandedOver>();
  for (const one of [cls, ...heritage(cls, resolve)]) {
    for (const { member, name } of entryPoints(one, resolve)) {
      const body = ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) ? member.body : undefined;
      if (body !== undefined && !found.has(name)) found.set(name, { body, through: [name], isOwn: true });
    }
  }
  return [...found.values()];
}

function propUses(cls: ts.ClassLikeDeclaration, from: readonly HandedOver[], resolve: Resolver): PropUses {
  const uses: PropUses = { called: new Map(), passed: [] };
  const call = (prop: string | undefined, through: readonly string[]): void => {
    if (prop !== undefined && !uses.called.has(prop)) uses.called.set(prop, through);
  };
  walkRenders(cls, {
    resolve,
    from,
    visit(node, through, insideTheClass) {
      if (!insideTheClass) return;
      // `onclick={debounce(() => this.props.save())}`: a walk for a fault of the component's own takes that for
      // now, and here it would be told of another component, which is right.
      if (isHandedToACall(node) && !callsItNow(node.parent, resolve)) return "skip";
      if (ts.isCallExpression(node)) {
        call(propRead(node.expression, resolve), through);
        if (callsItNow(node, resolve)) for (const one of node.arguments) call(propRead(one, resolve), through);
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        for (const { tag, as, value } of givenTo(node)) {
          const prop = propRead(value, resolve);
          if (prop !== undefined) uses.passed.push({ prop, tag, as });
        }
      }
    },
  });
  return uses;
}

function isHandedToACall(node: ts.Node): node is ts.Node & { parent: ts.CallExpression } {
  return (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isCallExpression(node.parent) &&
    node.parent.expression !== node
  );
}

/** The prop this reads: `this.props.row`, `props.row`, or a local that holds it. */
function propRead(expression: ts.Expression, resolve: Resolver): string | undefined {
  const read = unwrap(expression);
  if (ts.isPropertyAccessExpression(read)) return isOwnProps(read.expression, resolve) ? read.name.text : undefined;
  if (ts.isElementAccessExpression(read)) {
    const key = read.argumentExpression;
    return ts.isStringLiteralLike(key) && isOwnProps(read.expression, resolve) ? key.text : undefined;
  }
  if (!ts.isIdentifier(read)) return undefined;
  const declared = resolve(read)?.declarations?.[0];
  if (declared === undefined) return undefined;
  if (ts.isBindingElement(declared) && declared.dotDotDotToken === undefined) {
    const from = declared.parent.parent;
    if (!ts.isVariableDeclaration(from) || from.initializer === undefined) return undefined;
    const name = declared.propertyName ?? declared.name;
    return ts.isIdentifier(name) && isOwnProps(from.initializer, resolve) ? name.text : undefined;
  }
  const held = constantOf(declared);
  return held === undefined || ts.isIdentifier(unwrap(held)) ? undefined : propRead(held, resolve);
}

/** What a `const` holds. */
function constantOf(declared: ts.Node): ts.Expression | undefined {
  return ts.isVariableDeclaration(declared) && (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0
    ? declared.initializer
    : undefined;
}

/** The props written on a component's tag that nothing after them may replace. */
function givenTo(element: ts.JsxOpeningElement | ts.JsxSelfClosingElement): Handed[] {
  const tag = element.tagName;
  if (ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)) return [];
  const written = element.attributes.properties;
  const after = written.slice(written.findLastIndex((one) => ts.isJsxSpreadAttribute(one)) + 1);
  return after.flatMap((one) => {
    if (!ts.isJsxAttribute(one) || one.initializer === undefined || !ts.isJsxExpression(one.initializer)) return [];
    const value = one.initializer.expression;
    return value === undefined || !ts.isIdentifier(one.name) ? [] : [{ tag, as: one.name.text, value }];
  });
}

/** Every prop given to a component in this class, and in a base where this class writes what it is given. */
function tagsIn(cls: ts.ClassLikeDeclaration, resolve: Resolver): Handed[] {
  const found: Handed[] = [];
  for (const one of [cls, ...heritage(cls, resolve)]) {
    const look = (node: ts.Node): void => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        for (const given of givenTo(node)) if (one === cls || isWrittenBy(cls, given.value)) found.push(given);
      }
      ts.forEachChild(node, look);
    };
    look(one);
  }
  return found;
}

/** `this.row`, where this class has a `row` of its own. */
function isWrittenBy(cls: ts.ClassLikeDeclaration, value: ts.Expression): boolean {
  const name = ownMember(value);
  return name !== undefined && cls.members.some((member) => memberName(member) === name);
}

function ownMember(value: ts.Expression): string | undefined {
  const read = unwrap(value);
  return ts.isPropertyAccessExpression(read) && read.expression.kind === ts.SyntaxKind.ThisKeyword
    ? read.name.text
    : undefined;
}

/** The functions this may be, on any branch. */
function functionsIn(
  value: ts.Expression,
  as: string,
  cls: ts.ClassLikeDeclaration,
  resolve: Resolver,
): { name: string; body: ts.Node; isOwn: boolean }[] {
  const own = [cls, ...heritage(cls, resolve)];
  const found: { name: string; body: ts.Node; isOwn: boolean }[] = [];
  const seen = new Set<ts.Node>();
  const look = (expression: ts.Expression): void => {
    const held = unwrap(expression);
    if (seen.has(held)) return;
    seen.add(held);
    if (ts.isConditionalExpression(held)) {
      look(held.whenTrue);
      look(held.whenFalse);
      return;
    }
    if (ts.isBinaryExpression(held)) {
      look(held.left);
      look(held.right);
      return;
    }
    if (ts.isArrowFunction(held) || ts.isFunctionExpression(held)) {
      found.push({ name: as, body: held.body, isOwn: ts.isArrowFunction(held) });
      return;
    }
    const member = ownMember(held);
    if (member !== undefined) {
      const body = memberBody(nearest(own, member));
      if (body !== undefined) found.push({ name: member, body, isOwn: true });
      return;
    }
    if (!ts.isIdentifier(held)) return;
    const declared = resolve(held)?.declarations?.[0];
    const body = bodyOf(declared);
    if (body !== undefined) {
      found.push({ name: held.text, body, isOwn: keepsThis(declared, own) });
      return;
    }
    const constant = declared === undefined ? undefined : constantOf(declared);
    if (constant !== undefined) look(constant);
  };
  look(value);
  return found;
}
