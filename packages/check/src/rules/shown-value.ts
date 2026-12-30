import ts from "typescript";
import { invokedOnTheSpot, isStatic, isThisUse, memberName } from "../syntax";
import { type FirstRender, walkFirstRender } from "./first-render";
import { heritage } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * Where a value read in the first render ends up: on the page, or nowhere a reader sees before the browser.
 *
 * Asked of a VALUE and not of the line it is read on. `const width = window.innerWidth` shows nothing by
 * itself, and what it is used for may stand on a branch, in a handler, or in a prop its component keeps
 * for a drag. So the walk goes from the read outwards, and through every name the value is put under: a
 * local, a field, what a method, a getter or a helper answers, and a prop, into the component given it.
 *
 * Only a way followed all the way to the markup counts. What it cannot follow — a prop of an installed
 * component, a hook's props, a value pushed into an array — it does not call shown, so a rule asking stays
 * quiet there.
 */
export interface ShownValues {
  /** Whether what this expression answers is surely part of what the first render shows. */
  shows(node: ts.Node): boolean;
  /** Whether the first render shows what this prop was given. */
  showsProp(name: string): boolean;
  /** Whether the first render shows what this field's initializer gave it. */
  showsField(name: string): boolean;
  /** Whether an error here surely goes no further than a `catch`, in this function or around every call to it. */
  isCaught(node: ts.Node): boolean;
}

export function shownValuesOf(
  cls: ts.ClassDeclaration,
  resolve: Resolver,
  first: FirstRender,
  crosses: (field: ts.PropertyDeclaration) => boolean,
): ShownValues {
  /** Every place the first render names something, by the name: a local or a helper, a member, a prop. */
  const names = new Map<string, ts.Identifier[]>();
  const members = new Map<string, ts.Node[]>();
  const props = new Map<string, ts.Node[]>();
  const statics = new Map<string, ts.Node[]>();
  const chain: readonly ts.Node[] = [cls, ...heritage(cls, resolve)];
  /** The declaration that gives each field its value: the nearest one, as the walk goes base-last. */
  const fields = new Map<string, ts.PropertyDeclaration>();

  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      add(names, node.text, node);
      return;
    }
    const taken = takenFrom(node);
    if (taken === undefined) return;
    if (isThis(taken.owner)) add(members, taken.name, node);
    else if (isOwnProps(taken.owner)) add(props, taken.name, node);
    else if (ts.isIdentifier(taken.owner) && chain.includes(resolve(taken.owner)?.declarations?.[0] ?? node)) {
      add(statics, taken.name, node);
    }
  };
  walkFirstRender(cls, "render", resolve, collect);
  walkFirstRender(cls, "field", resolve, (node, _through, { field }) => {
    if (field !== undefined) fields.set(memberName(field) ?? "", field);
    collect(node);
  });

  /** The places that name this declaration, other than the declaration itself. */
  const usesOf = (declared: ts.NamedDeclaration): ts.Identifier[] => {
    const name = declared.name;
    if (name === undefined || !ts.isIdentifier(name)) return [];
    return (names.get(name.text) ?? []).filter(
      (use) => use !== name && (resolve(use)?.declarations?.includes(declared as ts.Declaration) ?? false),
    );
  };

  /** The calls the first render makes to this function, or the reads of a getter. `undefined` for the render. */
  const callsOf = (fn: ts.Node): ts.Node[] | undefined => {
    if (ts.isGetAccessorDeclaration(fn)) return members.get(memberName(fn) ?? "") ?? [];
    if (ts.isMethodDeclaration(fn)) {
      const name = memberName(fn) ?? "";
      if (name === "render") return undefined;
      return ((isStatic(fn) ? statics : members).get(name) ?? []).flatMap(calledAt);
    }
    // `measure = () => …`, called as a method is.
    if (ts.isPropertyDeclaration(fn.parent)) {
      return ((isStatic(fn.parent) ? statics : members).get(memberName(fn.parent) ?? "") ?? []).flatMap(calledAt);
    }
    if (ts.isFunctionDeclaration(fn)) return usesOf(fn).flatMap(calledAt);
    if (ts.isVariableDeclaration(fn.parent)) return usesOf(fn.parent).flatMap(calledAt);
    return [];
  };

  /** What is being answered now, so a value that feeds itself is not followed for ever. */
  const asking = new Set<ts.Node | string>();
  const once = (about: ts.Node | string, answer: () => boolean): boolean => {
    if (asking.has(about)) return false;
    asking.add(about);
    const said = answer();
    asking.delete(about);
    return said;
  };

  /** `key`: the property of the object put there that the value is in, where it is in one. */
  const showsLocal = (name: ts.BindingName, key?: string): boolean => {
    if (!ts.isIdentifier(name)) {
      return name.elements.some(
        (element) => ts.isBindingElement(element) && mayTake(element, key) && showsLocal(element.name),
      );
    }
    const declared = name.parent as ts.VariableDeclaration | ts.BindingElement;
    return once(declared, () => usesOf(declared).some((use) => showsUse(use, key)));
  };

  const showsMember = (name: string, key?: string): boolean => {
    const field = fields.get(name);
    if (field === undefined || crosses(field)) return false;
    return once(field, () => (members.get(name) ?? []).some((use) => showsUse(use, key)));
  };

  /** One use of a name that holds the value, or an object with the value under `key`. */
  const showsUse = (use: ts.Node, key: string | undefined): boolean => {
    if (key === undefined) return shows(use);
    const parent = use.parent;
    if (ts.isVariableDeclaration(parent) && parent.initializer === use) return showsLocal(parent.name, key);
    const taken = takenFrom(parent);
    return taken !== undefined && taken.owner === use && taken.name !== key ? false : shows(use);
  };

  /** `x = value`: whoever reads `x` next has it. */
  const showsTarget = (target: ts.Expression, key?: string): boolean => {
    if (ts.isIdentifier(target)) {
      const declared = resolve(target)?.declarations?.[0];
      return declared !== undefined && ts.isVariableDeclaration(declared) && showsLocal(declared.name, key);
    }
    const taken = takenFrom(target);
    return taken !== undefined && isThis(taken.owner) && showsMember(taken.name, key);
  };

  const showsAnswerOf = (fn: ts.Node): boolean =>
    once(fn, () => {
      const calls = callsOf(fn);
      return calls === undefined || calls.some(shows);
    });

  /** Whether a branch of this hands back something shown, or writes it: then the condition chooses it. */
  const decides = (statement: ts.Node): boolean =>
    ts.forEachChild(statement, function look(node): true | undefined {
      if (ts.isFunctionLike(node)) return undefined;
      if (ts.isReturnStatement(node) && node.expression !== undefined && showsReturn(node)) return true;
      if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind) && showsTarget(node.left)) return true;
      return ts.forEachChild(node, look);
    }) ?? false;

  const showsReturn = (statement: ts.ReturnStatement): boolean => {
    const fn = functionAround(statement);
    return fn !== undefined && (isCalledHere(fn) ? shows(fn) : showsAnswerOf(fn));
  };

  function shows(node: ts.Node): boolean {
    // `const { innerWidth } = window`: the read is the name it is bound to.
    if (ts.isBindingElement(node)) return showsLocal(node.name);

    let key: string | undefined;
    let at = node;
    while (at.parent !== undefined) {
      const parent = at.parent;
      if (ts.isVariableDeclaration(parent)) return showsLocal(parent.name, key);
      if (ts.isPropertyDeclaration(parent)) {
        const name = memberName(parent) ?? "";
        return fields.get(name) === parent && !isHook(parent) && showsMember(name, key);
      }
      if (ts.isReturnStatement(parent)) return showsReturn(parent);
      if (ts.isArrowFunction(parent)) {
        if (!isCalledHere(parent)) return showsAnswerOf(parent);
        at = parent;
        continue;
      }
      // Which of the two is shown is decided by it.
      if (ts.isIfStatement(parent) || ts.isSwitchStatement(parent)) return decides(parent);
      if (ts.isStatement(parent)) return false;
      if (ts.isBinaryExpression(parent) && isAssignment(parent.operatorToken.kind)) {
        return at === parent.right && showsTarget(parent.left, key);
      }
      // `window.innerWidth > 900 && this.isClient`: both sides answer the right half's `false`.
      if (isAnd(parent) && at === parent.left && startsFalse(parent.right)) return false;
      if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) key = parent.name.getText();
      else if (!holdsWhole(parent)) key = undefined;
      if (ts.isJsxAttribute(parent) || ts.isJsxSpreadAttribute(parent)) return showsAttribute(parent);
      if (first.keepsToItself(at)) return false;
      at = parent;
    }
    return false;
  }

  const showsAttribute = (attribute: ts.JsxAttribute | ts.JsxSpreadAttribute): boolean => {
    const tag = attribute.parent.parent;
    const name = ts.isJsxAttribute(attribute) ? attribute.name.getText() : undefined;
    const isHost = ts.isIdentifier(tag.tagName) && /^[a-z]/.test(tag.tagName.text);
    const isInTheHtml = isHost
      ? name === undefined || !/^(on|ref$|key$)/.test(name)
      : name !== undefined && first.showsProp(tag.tagName, name);
    return isInTheHtml && shows(ts.isJsxSelfClosingElement(tag) ? tag : tag.parent);
  };

  /** A field this class starts at `false` or nothing: the documented `isClient`. */
  const startsFalse = (node: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(node)) return startsFalse(node.expression);
    if (isAnd(node)) return startsFalse(node.left) || startsFalse(node.right);
    const taken = takenFrom(node);
    const start = taken !== undefined && isThis(taken.owner) ? fields.get(taken.name)?.initializer : undefined;
    return start?.kind === ts.SyntaxKind.FalseKeyword || start?.kind === ts.SyntaxKind.NullKeyword;
  };

  const isCaught = (node: ts.Node): boolean => {
    for (let at = node; at.parent !== undefined; at = at.parent) {
      if (ts.isTryStatement(at.parent) && at === at.parent.tryBlock && at.parent.catchClause !== undefined) return true;
      if (!ts.isFunctionLike(at) || isCalledHere(at)) continue;
      const fn = at;
      return once(fn, () => {
        const calls = callsOf(fn);
        return calls !== undefined && calls.length > 0 && calls.every(isCaught);
      });
    }
    return false;
  };

  return {
    shows,
    isCaught,
    showsField: showsMember,
    showsProp: (name) => once(`props.${name}`, () => (props.get(name) ?? []).some(shows)),
  };
}

function add<T>(to: Map<string, T[]>, name: string, node: T): void {
  const known = to.get(name);
  if (known === undefined) to.set(name, [node]);
  else known.push(node);
}

/** `owner.name`, `owner["name"]`, or the `name` of `const { name } = owner`. */
function takenFrom(node: ts.Node): { owner: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { owner: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node)) {
    const key = node.argumentExpression;
    return ts.isStringLiteralLike(key) ? { owner: node.expression, name: key.text } : undefined;
  }
  if (!ts.isBindingElement(node) || node.dotDotDotToken !== undefined) return undefined;
  const declared = node.parent.parent;
  const name = node.propertyName ?? node.name;
  if (!ts.isVariableDeclaration(declared) || declared.initializer === undefined) return undefined;
  return ts.isIdentifier(name) ? { owner: declared.initializer, name: name.text } : undefined;
}

function isThis(node: ts.Node): boolean {
  return node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword;
}

function isOwnProps(node: ts.Node): boolean {
  return ts.isPropertyAccessExpression(node) && isThis(node.expression) && node.name.text === "props";
}

function isHook(field: ts.PropertyDeclaration): boolean {
  return field.initializer !== undefined && ts.isCallExpression(field.initializer) && isThisUse(field.initializer);
}

/** The call this name is what is called by, and nothing where it is only handed on. */
function calledAt(name: ts.Node): ts.Node[] {
  return ts.isCallExpression(name.parent) && name.parent.expression === name ? [name.parent] : [];
}

function isCalledHere(fn: ts.Node): boolean {
  return (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && invokedOnTheSpot(fn);
}

function functionAround(node: ts.Node): ts.Node | undefined {
  let at: ts.Node | undefined = node.parent;
  while (at !== undefined && !ts.isFunctionLike(at)) at = at.parent;
  return at;
}

/** Whether this binding takes the property the value is under, or all that is left. */
function mayTake(element: ts.BindingElement, key: string | undefined): boolean {
  if (key === undefined || element.dotDotDotToken !== undefined) return true;
  return (element.propertyName ?? element.name).getText() === key;
}

/** An object with the value in it, handed on as it is. */
function holdsWhole(node: ts.Node): boolean {
  return ts.isObjectLiteralExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node);
}

function isAnd(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
}

function isAssignment(operator: ts.SyntaxKind): boolean {
  return operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
}
