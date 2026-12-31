import ts from "typescript";
import { isStatic, writesUnder } from "../syntax";
import { classNamed, installedAs, isOwnProps, onABranch } from "./first-render";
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
 * A prop called in a render, a `@compute` or anything they reach: `this.props.row()`, by way of a local, a
 * destructure or a `??`, or handed to a list. And one handed on, `<Inner row={this.props.row} />`, to a component
 * that does. On the other side a method, a static, a module's function, an arrow in the tag, and a function one of
 * those answers with.
 *
 * ## What it says nothing about
 *
 * An installed component whose package's graph does not say what it calls. A prop a spread written after it may
 * replace. A prop a component reads by a getter or a method of its own. A hook that calls what it is handed. Markup
 * kept in a field. A callback given to a function that may keep it: `this.when(() => this.props.row())`.
 *
 * ## What it takes for the function handed over that is not
 *
 * A field replaced by `Object.assign(this, { row })` before the render, or a static replaced in another file.
 */
export interface FunctionProps {
  /** Every function of this class that a component calls while it renders, and the way to it. */
  handedTo(cls: ts.ClassLikeDeclaration): readonly HandedOver[];
  /** The props this class calls while it renders. */
  calledBy(cls: ts.ClassLikeDeclaration): string[];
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

/** A prop given to a component. */
export interface Given {
  tag: ts.JsxTagNameExpression;
  as: string;
  value: ts.Expression;
}

/** A function a prop may be. */
export interface Fn {
  name: string;
  body: ts.Node;
  isOwn: boolean;
}

/** What is known of one prop of one component: the way to its call, or who waits for one to be found. */
interface PropCall {
  way?: readonly string[];
  waiting: ((way: readonly string[]) => void)[];
}

let functionsRead = 0;

/** For the test that each is read once: a count is the same on a busy machine, and a time is not. */
export function functionsReadSoFar(): number {
  return functionsRead;
}

/**
 * Reads every component's render once, and then every function found to run in one. A prop is found to be called at
 * most once, and what waits for that is told then, so a long chain of components costs what its length does, and two
 * that hand a prop to each other end.
 */
export function functionPropsOf(sources: readonly ts.SourceFile[], resolve: Resolver): FunctionProps {
  const calls = new Map<ts.ClassLikeDeclaration, Map<string, PropCall>>();
  const handed = new Map<ts.ClassLikeDeclaration, Map<ts.Node, HandedOver>>();
  const toRead: { cls: ts.ClassLikeDeclaration; from: HandedOver }[] = [];

  const callOf = (cls: ts.ClassLikeDeclaration, prop: string): PropCall => {
    let props = calls.get(cls);
    if (props === undefined) calls.set(cls, (props = new Map()));
    let call = props.get(prop);
    if (call === undefined) props.set(prop, (call = { waiting: [] }));
    return call;
  };

  const isCalled = (cls: ts.ClassLikeDeclaration, prop: string, way: readonly string[]): void => {
    const call = callOf(cls, prop);
    if (call.way !== undefined) return;
    call.way = way;
    for (const tell of call.waiting.splice(0)) tell(way);
  };

  /** Tells of the way to the call of this prop, now or once it is found. */
  const whenCalled = ({ tag, as }: Given, tell: (way: readonly string[]) => void): void => {
    const core = resolve.coreName(tag);
    if (core !== undefined) {
      if (CORE_CALLS.get(core)?.includes(as)) tell([`${core}.render`]);
      return;
    }
    const installed = installedAs(tag, resolve);
    if (installed !== undefined) {
      if (installed.node.calls?.includes(as)) tell([`${installed.node.name ?? tag.getText()}.render`]);
      return;
    }
    const cls = classNamed(tag, resolve);
    if (cls === undefined) return;
    const call = callOf(cls, as);
    if (call.way !== undefined) tell(call.way);
    else call.waiting.push(tell);
  };

  const read = (cls: ts.ClassLikeDeclaration, from: HandedOver, own: readonly ts.ClassLikeDeclaration[]): void => {
    functionsRead++;
    walkRenders(cls, {
      resolve,
      from: [from],
      visit(node, through, insideTheClass) {
        // `onclick={debounce(() => this.props.save())}`: a walk for a fault of the component's own takes that for
        // now, and here it would be told of another component, which is right.
        if (isHandedToACall(node) && !callsItNow(node.parent, resolve)) return "skip";
        if (ts.isCallExpression(node) && insideTheClass) {
          const run = callsItNow(node, resolve) ? [node.expression, ...runBy(node, resolve)] : [node.expression];
          for (const one of run) for (const prop of propsIn(one, resolve)) isCalled(cls, prop, through);
        }
        if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
        for (const given of givenTo(node)) {
          if (insideTheClass) {
            for (const prop of propsIn(given.value, resolve)) {
              whenCalled(given, (way) => isCalled(cls, prop, [...through, ...way]));
            }
          }
          for (const fn of functionsIn(given, own, insideTheClass, resolve)) {
            whenCalled(given, (way) => {
              let known = handed.get(cls);
              if (known === undefined) handed.set(cls, (known = new Map()));
              if (known.has(fn.body)) return;
              const from = { body: fn.body, through: [...way, fn.name], isOwn: fn.isOwn };
              known.set(fn.body, from);
              toRead.push({ cls, from });
            });
          }
        }
      },
    });
  };

  for (const cls of sources.flatMap(componentsIn)) {
    for (const from of rendersOf(cls, resolve)) toRead.push({ cls, from });
  }
  for (const { cls, from } of toRead) read(cls, from, [cls, ...heritage(cls, resolve)]);

  return {
    calledBy: (cls) =>
      [...(calls.get(cls) ?? [])].flatMap(([prop, { way }]) => (way === undefined ? [] : [prop])).sort(),
    // What a base hands over by itself is told of the base, unless this class puts something of its own in it.
    handedTo: (cls) => {
      const bases = heritage(cls, resolve);
      return [...(handed.get(cls)?.values() ?? [])].filter(
        ({ body }) => !bases.some((base) => handed.get(base)?.has(body) && !callsAnOverride(body, cls, base, resolve)),
      );
    },
  };
}

/** Whether this body, the base's, reaches a member that is another one in this class. */
function callsAnOverride(
  body: ts.Node,
  cls: ts.ClassLikeDeclaration,
  base: ts.ClassLikeDeclaration,
  resolve: Resolver,
): boolean {
  const ofClass = [cls, ...heritage(cls, resolve)];
  const ofBase = [base, ...heritage(base, resolve)];
  const seen = new Set<ts.Node>();
  const look = (node: ts.Node): boolean => {
    if (seen.has(node)) return false;
    seen.add(node);
    if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) {
      const member = nearest(ofBase, node.name.text);
      if (member !== nearest(ofClass, node.name.text) || (member !== undefined && look(member))) return true;
    }
    // `const { size } = this`
    if (ts.isBindingElement(node) && isTakenFromThis(node.parent.parent)) {
      const name = (node.propertyName ?? node.name).getText();
      if (nearest(ofBase, name) !== nearest(ofClass, name)) return true;
    }
    return ts.forEachChild(node, (child) => look(child) || undefined) ?? false;
  };
  return look(body);
}

function componentsIn(file: ts.SourceFile): ts.ClassDeclaration[] {
  const found: ts.ClassDeclaration[] = [];
  const look = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.heritageClauses !== undefined) found.push(node);
    ts.forEachChild(node, look);
  };
  look(file);
  return found;
}

/** Where the renders of a class begin, a base's too: the `render` that runs, and every `@compute` nothing replaces. */
function rendersOf(cls: ts.ClassLikeDeclaration, resolve: Resolver): HandedOver[] {
  const own = [cls, ...heritage(cls, resolve)];
  return own
    .flatMap((one) => entryPoints(one, resolve))
    .flatMap(({ member, name }) => {
      const body = ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) ? member.body : undefined;
      return body === undefined || nearest(own, name) !== member
        ? []
        : [{ body, through: [`${cls.name?.text ?? "?"}.${name}`], isOwn: true }];
    });
}

/** What a call that runs its functions is handed, without the rows: `list(rows, row)`, `Array.from(rows, row)`. */
function runBy(call: ts.CallExpression, resolve: Resolver): readonly ts.Expression[] {
  const isOfRows = resolve.coreName(call.expression) === "list" || call.expression.getText() === "Array.from";
  return isOfRows ? call.arguments.slice(1) : call.arguments;
}

function isHandedToACall(node: ts.Node): node is ts.Node & { parent: ts.CallExpression } {
  return (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isCallExpression(node.parent) &&
    node.parent.expression !== node
  );
}

/** The props written on a component's tag that nothing after them may replace. */
export function givenTo(element: ts.JsxOpeningElement | ts.JsxSelfClosingElement): Given[] {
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

/** Every value this may be, on any branch, through the constants that hold it. */
function valuesOf(value: ts.Expression, resolve: Resolver): ts.Expression[] {
  const found: ts.Expression[] = [];
  const seen = new Set<ts.Node>();
  const look = (expression: ts.Expression): void => {
    const held = unwrap(expression);
    if (seen.has(held)) return;
    seen.add(held);
    if (ts.isConditionalExpression(held)) {
      look(held.whenTrue);
      look(held.whenFalse);
    } else if (ts.isBinaryExpression(held)) {
      const operator = held.operatorToken.kind;
      const isEither = operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken;
      if (isEither) look(held.left);
      // The left of an `&&` comes through only where it is no function.
      if (isEither || operator === ts.SyntaxKind.AmpersandAmpersandToken) look(held.right);
    } else {
      const constant = ts.isIdentifier(held) ? constantOf(resolve(held)?.declarations?.[0]) : undefined;
      if (constant === undefined) found.push(held);
      else look(constant);
    }
  };
  look(value);
  return found;
}

/** Whether a condition chooses what this is. */
function isOneOfSome(value: ts.Expression, resolve: Resolver): boolean {
  const seen = new Set<ts.Node>();
  for (let held = unwrap(value); ; ) {
    if (seen.has(held) || ts.isConditionalExpression(held) || ts.isBinaryExpression(held)) return true;
    seen.add(held);
    const constant = ts.isIdentifier(held) ? constantOf(resolve(held)?.declarations?.[0]) : undefined;
    if (constant === undefined) return false;
    held = constant;
  }
}

/** The one function a prop is surely given: chosen by no condition, in the tag or in what it is answered by. */
export function theFunctionIn(
  given: Given,
  own: readonly ts.ClassLikeDeclaration[],
  insideTheClass: boolean,
  resolve: Resolver,
): Fn | undefined {
  let isChosen = false;
  const [fn] = functionsIn(given, own, insideTheClass, resolve, () => {
    isChosen = true;
  });
  return isChosen ? undefined : fn;
}

/** What a `const` holds, a function apart: that is known by the name of the constant. */
function constantOf(declared: ts.Node | undefined): ts.Expression | undefined {
  if (declared === undefined || !ts.isVariableDeclaration(declared) || declared.initializer === undefined) return;
  if ((ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) === 0) return;
  const held = unwrap(declared.initializer);
  return ts.isArrowFunction(held) || ts.isFunctionExpression(held) ? undefined : held;
}

/** The props this may be: `this.props.row`, `props.row`, or a local that holds one. */
function propsIn(expression: ts.Expression, resolve: Resolver): string[] {
  return valuesOf(expression, resolve).flatMap((read) => {
    if (ts.isPropertyAccessExpression(read)) return isOwnProps(read.expression, resolve) ? [read.name.text] : [];
    if (ts.isElementAccessExpression(read)) {
      const key = read.argumentExpression;
      return ts.isStringLiteralLike(key) && isOwnProps(read.expression, resolve) ? [key.text] : [];
    }
    const taken = takenFrom(read, resolve);
    return taken !== undefined && isProps(taken.from, resolve) ? [taken.name] : [];
  });
}

/** `const { row } = this.props`: the name it has there, and what it is taken from. */
function takenFrom(
  read: ts.Expression,
  resolve: Resolver,
): { name: string; from: ts.VariableDeclaration | ts.BindingElement | ts.ParameterDeclaration } | undefined {
  const declared = ts.isIdentifier(read) ? resolve(read)?.declarations?.[0] : undefined;
  if (declared === undefined || !ts.isBindingElement(declared) || declared.dotDotDotToken !== undefined) return;
  const name = declared.propertyName ?? declared.name;
  return ts.isIdentifier(name) ? { name: name.text, from: declared.parent.parent } : undefined;
}

/** Whether what a destructure takes apart is the props: `= this.props`, or `{ props: { … } } = this`. */
function isProps(
  from: ts.VariableDeclaration | ts.BindingElement | ts.ParameterDeclaration,
  resolve: Resolver,
): boolean {
  if (ts.isVariableDeclaration(from)) return from.initializer !== undefined && isOwnProps(from.initializer, resolve);
  return ts.isBindingElement(from) && from.propertyName?.getText() === "props" && isTakenFromThis(from.parent.parent);
}

function isTakenFromThis(from: ts.Node): boolean {
  return ts.isVariableDeclaration(from) && from.initializer?.kind === ts.SyntaxKind.ThisKeyword;
}

/**
 * The functions a prop is given, on any branch. `insideTheClass` is whether `this` where the tag is written is the
 * component. `chosen` is told where a condition has a say in which it is.
 */
function functionsIn(
  { as, value }: Given,
  own: readonly ts.ClassLikeDeclaration[],
  insideTheClass: boolean,
  resolve: Resolver,
  chosen: () => void = () => {},
): Fn[] {
  const found: Fn[] = [];
  const seen = new Set<ts.Node>();

  /** What this member is, or answers with: a getter is read here, and what is called here is not called later. */
  const ofMember = (member: ts.ClassElement | undefined, name: string, isOwn: boolean, isCalled: boolean): void => {
    if (member === undefined) return;
    if (ts.isPropertyDeclaration(member) && isFieldWrittenIn(name, own, resolve)) chosen();
    const answers = isCalled ? memberBody(member) : ts.isGetAccessorDeclaration(member) ? member.body : undefined;
    if (answers !== undefined) answeredBy(answers, name, isOwn);
    else if (!isCalled) add(name, memberBody(member), isOwn);
  };

  const add = (name: string, body: ts.Node | undefined, isOwn: boolean): void => {
    if (body !== undefined) found.push({ name, body, isOwn });
  };

  const answeredBy = (body: ts.Node, name: string, isOwn: boolean): void => {
    if (seen.has(body)) return;
    seen.add(body);
    if (!ts.isBlock(body)) {
      look(body as ts.Expression, name, isOwn);
      return;
    }
    const step = (node: ts.Node): void => {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
      if (onABranch(node) && returnsIn(node)) chosen();
      if (ts.isReturnStatement(node) && node.expression !== undefined) look(node.expression, name, isOwn);
      ts.forEachChild(node, step);
    };
    step(body);
  };

  const look = (expression: ts.Expression, name: string, isOwn: boolean): void => {
    if (isOneOfSome(expression, resolve)) chosen();
    for (const one of valuesOf(expression, resolve)) {
      if (ts.isArrowFunction(one) || ts.isFunctionExpression(one)) {
        add(name, one.body, isOwn && ts.isArrowFunction(one));
        continue;
      }
      const isCalled = ts.isCallExpression(one);
      const read = isCalled ? unwrap(one.expression) : one;
      if (ts.isPropertyAccessExpression(read)) {
        // `this.row.bind(this)`
        if (isCalled && read.name.text === "bind") {
          if (seen.has(one)) continue;
          seen.add(one);
          look(read.expression, name, isOwn);
        } else if (read.expression.kind === ts.SyntaxKind.ThisKeyword) {
          if (isOwn) ofMember(nearest(own, read.name.text), read.name.text, true, isCalled);
        } else {
          // `App.row`, `cells.row` of a module.
          const declared = resolve(read)?.declarations?.[0];
          const body = bodyOf(declared);
          if (declared !== undefined && isStaticWritten(declared, read.name.text, resolve)) chosen();
          if (body !== undefined && isCalled) answeredBy(body, read.name.text, false);
          else add(read.name.text, isStaticOrFree(declared) ? body : undefined, false);
        }
        continue;
      }
      if (!ts.isIdentifier(read)) continue;
      const held: ts.Node | undefined = resolve(read)?.declarations?.[0];
      if (held !== undefined && isWrittenAgain(held, resolve)) chosen();
      const taken = takenFrom(read, resolve);
      if (taken !== undefined) {
        if (isOwn && isTakenFromThis(taken.from)) ofMember(nearest(own, taken.name), taken.name, true, isCalled);
        continue;
      }
      const declared = resolve(read)?.declarations?.[0];
      const body = bodyOf(declared);
      if (body === undefined) continue;
      const isStillOwn = isOwn && keepsThis(declared, own);
      if (isCalled) answeredBy(body, read.text, isStillOwn);
      else add(read.text, body, isStillOwn);
    }
  };

  look(value, as, insideTheClass);
  return found;
}

/** `let row = …`, given another anywhere in the function it is in. */
function isWrittenAgain(declared: ts.Node, resolve: Resolver): boolean {
  if (!ts.isVariableDeclaration(declared) && !ts.isBindingElement(declared)) return false;
  if ((ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0) return false;
  let scope: ts.Node = declared;
  while (scope.parent !== undefined && !ts.isFunctionLike(scope)) scope = scope.parent;
  return isWrittenIn(scope, (target) => ts.isIdentifier(target) && resolve(target)?.declarations?.[0] === declared);
}

/** `this.row = …` anywhere in the class, whatever name the component goes by there: `self["row"] = …`. */
function isFieldWrittenIn(name: string, own: readonly ts.ClassLikeDeclaration[], resolve: Resolver): boolean {
  const isTheComponent = (owner: ts.Expression): boolean => {
    if (owner.kind === ts.SyntaxKind.ThisKeyword) return true;
    const declared = ts.isIdentifier(owner) ? resolve(owner)?.declarations?.[0] : undefined;
    return declared !== undefined && isTakenFromThis(declared);
  };
  return own.some((one) =>
    isWrittenIn(one, (target) =>
      ts.isPropertyAccessExpression(target)
        ? target.name.text === name && isTheComponent(target.expression)
        : ts.isElementAccessExpression(target) &&
          isTheComponent(target.expression) &&
          (!ts.isStringLiteralLike(target.argumentExpression) || target.argumentExpression.text === name),
    ),
  );
}

/** `Page.row = …`, in the file the static is of. */
function isStaticWritten(declared: ts.Node, name: string, resolve: Resolver): boolean {
  return (
    ts.isPropertyDeclaration(declared) &&
    isWrittenIn(
      declared.getSourceFile(),
      (target) =>
        ts.isPropertyAccessExpression(target) &&
        target.name.text === name &&
        resolve(target)?.declarations?.[0] === declared,
    )
  );
}

function isWrittenIn(scope: ts.Node, isIt: (target: ts.Expression) => boolean): boolean {
  let isWritten = false;
  writesUnder(scope, false, (target) => {
    isWritten ||= isIt(target);
  });
  return isWritten;
}

function returnsIn(node: ts.Node): boolean {
  if (ts.isReturnStatement(node)) return true;
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  return ts.forEachChild(node, (child) => returnsIn(child) || undefined) ?? false;
}

/** Not a method of some object, whose `this` and whose overrides are not known. */
function isStaticOrFree(declared: ts.Node | undefined): boolean {
  return declared !== undefined && (!ts.isMethodDeclaration(declared) || isStatic(declared));
}
