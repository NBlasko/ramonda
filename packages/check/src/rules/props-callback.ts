import ts from "typescript";
import { bindsThis, isStatic, memberName } from "../syntax";
import { unwrap } from "./follow-value";
import { heritage } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * A hook's props callback, as every rule that reads one finds it: written at the `use`, or handed by
 * name — a `const` arrow or `function`, a declared function, `function () {…}.bind(this)`, or a method
 * of the class, `this.build`. Two finders answered this differently, and a third read only the one
 * written at the `use`, so which rules saw a callback depended on how it was spelled (twenty-seventh
 * review). One finder now, for every reader.
 */
export type PropsCallback = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration;

/** The callback a `this.use` call's second argument is, or `undefined` when this program cannot name it. */
export function propsCallbackOf(
  argument: ts.Expression | undefined,
  cls: ts.ClassLikeDeclaration,
  resolve: Resolver,
): PropsCallback | undefined {
  if (argument === undefined) return undefined;
  const at = unwrap(argument);
  if (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) return at;
  const bound = boundFunction(at);
  if (bound !== undefined) return bound;
  if (ts.isIdentifier(at)) return projectFunction(at, resolve);
  if (ts.isPropertyAccessExpression(at) && at.expression.kind === ts.SyntaxKind.ThisKeyword) {
    // The nearest declaration of that name — the one an instance has — and of an overloaded method, the
    // implementation. A field holding a function is `arrow-fields`' to refuse.
    const name = at.name.text;
    for (const one of [cls, ...heritage(cls, resolve)]) {
      // Not a static member: `this.build` reaches the instance's (twenty-eighth review).
      const found = one.members.filter((member) => memberName(member) === name && !isStatic(member));
      if (found.length === 0) continue;
      return found.find(
        (each): each is ts.MethodDeclaration => ts.isMethodDeclaration(each) && each.body !== undefined,
      );
    }
  }
  return undefined;
}

/**
 * Whether `this` in the callback is the owner. The runtime calls the callback as a plain function, so
 * one that keeps the `this` around it — an arrow, or a `function` bound to it — sees the instance only
 * when it is written inside the class. A method handed as `this.build` sees it too: core binds every
 * prototype method to the instance before the fields are set (`bindInstanceMethods`; twenty-eighth
 * review) — not a `#private` one, which that does not list. A `function`, or one written in the
 * module: `this` there is undefined, and the first read off it throws (twenty-sixth and twenty-seventh
 * reviews).
 */
export function ownerThisIn(callback: PropsCallback, cls: ts.ClassLikeDeclaration): boolean {
  if (ts.isMethodDeclaration(callback)) return !ts.isPrivateIdentifier(callback.name);
  if (!ts.isArrowFunction(callback) && !(ts.isFunctionExpression(callback) && !bindsThis(callback))) return false;
  for (let at: ts.Node | undefined = callback.parent; at !== undefined; at = at.parent) {
    if (at === cls) return true;
  }
  return false;
}

/**
 * The function a name stands for, when this program declares it. Of an overloaded one, the
 * implementation: the signatures before it have no body to run.
 */
export function projectFunction(
  name: ts.Expression,
  resolve: Resolver,
  boundArguments = false,
): PropsCallback | undefined {
  for (const declaration of resolve(name)?.declarations ?? []) {
    const file = declaration.getSourceFile();
    if (file.isDeclarationFile || file.fileName.includes("node_modules")) return undefined;
    if (ts.isFunctionDeclaration(declaration) && declaration.body !== undefined) return declaration;
    // A `let` or `var` too, by what it is given where it is declared, as `cached-read-of-a-plain-field`
    // always read it (twenty-eighth review).
    if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
      const value = unwrap(declaration.initializer);
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value;
      const bound = boundFunction(value, boundArguments);
      if (bound !== undefined) return bound;
    }
  }
  return undefined;
}

/**
 * The `function` in `function () {…}.bind(this)` — one that runs with the `this` around it. As a props
 * callback, only `.bind(this)`; `boundArguments` lets a function a reader CALLS be bound with arguments
 * too — its `this` is the same, and only what reads `this` asks (`cached-read-of-a-plain-field`).
 */
export function boundFunction(value: ts.Expression, boundArguments = false): ts.FunctionExpression | undefined {
  if (!ts.isCallExpression(value) || !ts.isPropertyAccessExpression(value.expression)) return undefined;
  // Only `.bind(this)`: a bound argument shifts the parameters, and the owner is no longer the first
  // (twenty-ninth review).
  if (value.expression.name.text !== "bind") return undefined;
  if (value.arguments[0]?.kind !== ts.SyntaxKind.ThisKeyword) return undefined;
  if (value.arguments.length !== 1 && !boundArguments) return undefined;
  const fn = unwrap(value.expression.expression);
  return ts.isFunctionExpression(fn) && !bindsThis(fn) ? fn : undefined;
}
