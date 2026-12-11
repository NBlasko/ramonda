import ts from "typescript";
import { argumentsOf, hookNamed, isLocalRead, isThisUse, positionOf } from "../syntax";
import { unwrap } from "./follow-value";
import { chosenFrom, returnedObjects } from "./fresh-object-in-hook-props";
import { ownerThisIn, propsCallbackOf } from "./props-callback";
import type { Rule } from "./rule";

/**
 * A shape in a hook's props callback that hides which of the owner's members it reads — the owner
 * handed on whole, `arguments`, `super`, a computed key in a destructure of the owner, a class written
 * there.
 *
 * `fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` ask
 * which of the owner's members a callback uses. Every one of these shapes has a plain way to write the
 * same thing, and each turned a review round into a new branch of that question: four rounds on
 * aliases alone (`const s = self`, `[self][0]`, `c ? self : other`), then `super`, `arguments`, a key
 * computed at run time, a member name or a decorator of a class built in the callback. A list of what
 * is refused was chased the same way (twenty-third review). So the owner's uses are a list of what is
 * ALLOWED, closed by definition, and everything else is refused.
 *
 * ## Where the owner may appear
 *
 * `this` or the callback's parameter only as `self.member` or `self[key]`, as the source of a declared
 * destructure with named keys and no rest copy — the parameter's own, or `const { save } = self` — or
 * as a value in the
 * props the callback returns, written there: `form: this` publishes the owner and reads nothing (the
 * form package's provider does). Anywhere else it is
 * handed on whole — `const s = self`, `[self]`, `labelOf(self)`, `labelOf({ owner: self })`, `{ ...self }`, a
 * default, a `for … of` — and refused: read the members it needs, `labelOf(self.tick)`. A type that
 * names it, `typeof self.load`, runs nothing and is not refused.
 *
 * ## What else is refused, and what to write instead
 *
 * - **`arguments`** in a `function` callback — name the parameter.
 * - **`super`** — give the base's member its own name and call it through `this`; `this.label()` calls an override.
 * - **A computed key in a destructure of the owner itself** — the parameter's top level, or `const
 *   { [key]: value } = self`. Name the member, or read it as `self[key]`. One nested under a member,
 *   `{ props: { [key]: value } }`, reads that member and is not refused, as `const { [key]: value } =
 *   self.props` is not.
 * - **A class written in the callback** — declare it in the module.
 * - **`this` or `super` where it is not the owner** — in a `function` callback, or one written
 *   outside the class. The runtime calls the callback as a plain function, so only an arrow written
 *   in the class, or a method handed as `this.build`, which core binds, sees the instance; anywhere
 *   else `this` is undefined. Use the parameter.
 * - **A getter or a setter in an object written in the callback** — it runs on a read or a write of
 *   its key, wherever that is, so which of them run while the callback does is a question of every
 *   use. A getter at the top of the props the callback returns is allowed: core reads it inside
 *   `use()` (measured), and every rule counts it as run. Make the others methods of the class.
 * - **`this` or `super` in the getter at the top of the props** — core reads it inside `use()`, and
 *   its `this` reaches the other members, which no rule follows from there. Call the other function
 *   by name, or make the getter a method of the class. A method of a local object may use `this`: a
 *   call of any of its members already counts them all as run. A handler gets its `this` from whoever
 *   calls it.
 * - **An iterator in an object written in the callback** — `*[Symbol.iterator]() { … }`. It runs on
 *   a spread, a `for…of`, a destructure or `Array.from`, wherever the object goes, and `[...o]` in the
 *   props was read as only handed over (measured). Write a generator function and call it by name:
 *   `[...ticks()]`.
 *
 * The last three were cut out of the run model `fresh-object-in-hook-props` shares (`runModelOf`): seven
 * review rounds on fix/hook-props-followups found faults in nothing but these shapes — a setter written
 * by a destructure, a `this` method copied in by a spread — and a refusal is a closed answer where the
 * model never was.
 *
 * Everywhere in the callback, a function in the props included: the rule asks about the shape, not
 * about when it runs.
 */
export interface DynamicShapeInHookPropsIssue {
  /** The class writing the `use`. */
  component: string;
  /** The hook, as written. */
  hook: string;
  /** Which shape. */
  shape: "arguments" | "super" | "computed key" | "class" | "value" | "this" | "accessor" | "object this" | "iterator";
  /** What is written there. */
  written: string;
  file: string;
  line: number;
  column: number;
}

const INSTEAD: Record<DynamicShapeInHookPropsIssue["shape"], string> = {
  arguments: "name the parameter",
  super: "give the base's member its own name and call it through `this`",
  "computed key": "name the member, or read it as `self[key]`",
  class: "declare the class in the module",
  value: "read the members it needs, as `self.tick`",
  this: "only an arrow written in the class, or a method, has the owner for `this`; use the parameter",
  accessor: "make it a method of the class, and hand it over or call it",
  "object this": "call the other function by name, or make the getter a method of the class",
  iterator: "write a generator function and call it by name, as `[...ticks()]`",
};

export const dynamicShapeInHookProps = {
  id: "dynamic-shape-in-hook-props",

  report: {
    severity: "error",
    reportedWhen:
      "a hook's props callback uses the owner other than as `self.member`, `self[key]` or the source of a destructure with named keys, or uses `arguments`, `super`, a computed key in a destructure of the owner, a class written there, a getter or setter in an object written there (but a getter at the top of the props), `this` or `super` in the getter at the top of the props, or an iterator in an object written there — shapes that hide which members it reads or what runs, each with a plain way to write it",
    heading: (found) => `${found.length} shape(s) in a hook's props that hide what is read:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}>'s props for ${issue.hook}: ${issue.shape} \`${issue.written}\` — ${INSTEAD[issue.shape]}.`,
    ],
    advice:
      "A hook's props callback runs again when something it read moves, and the checker reads which of\n" +
      "the owner's members it uses to know when. These shapes hide that, and each has a plain way to\n" +
      "say the same thing:\n\n" +
      "    arguments[0].tick        →  self.tick\n" +
      "    super.label()            →  this.baseLabel()  (the base's member, named)\n" +
      "    const { [k]: v } = self  →  const v = self[k]\n" +
      "    class Row { … }          →  declared in the module\n" +
      "    const s = self; s.tick   →  self.tick\n" +
      "    labelOf(self)            →  labelOf(self.tick)\n" +
      "    { get v() { … } }        →  a method of the class\n" +
      "    { at() { this.now() } }  →  a method of the class, or now() by name\n\n" +
      "The owner may appear as `self.member`, `self[key]`, the source of a destructure with named\n" +
      "keys, `const { save } = self`, or a value in the props the callback returns, `form: this`.\n" +
      "Anywhere else it is handed on whole, and what is read off it is out of sight.\n\n",
  },

  read(cls, { self, resolve }) {
    const found: DynamicShapeInHookPropsIssue[] = [];

    for (const member of cls.members) {
      if (!ts.isPropertyDeclaration(member)) continue;
      const call = member.initializer;
      if (call === undefined || !ts.isCallExpression(call) || !isThisUse(call)) continue;
      if (call.arguments.length < 2) continue;
      const callback = propsCallbackOf(call.arguments[1], cls, resolve);
      if (callback === undefined) continue;

      const hook = hookNamed(call.arguments[0]).getText();
      const report = (shape: DynamicShapeInHookPropsIssue["shape"], at: ts.Node): void => {
        const text = at.getText().replace(/\s+/g, " ");
        const written = text.length <= 32 ? text : `${text.slice(0, 29)}…`;
        found.push({ component: self.name, hook, shape, written, ...positionOf(at) });
      };
      const parameters = argumentsOf(callback);
      /** Only an arrow (or a bound `function`) written in the class has the owner for `this`. */
      const thisIsOwner = ownerThisIn(callback, cls);
      const named = parameters.flatMap((one) => (ts.isIdentifier(one.name) ? [one] : []));

      /** Whether `this`, `super` or `arguments` here is the callback's: nothing of its own between. */
      // A method's computed name, and a decorator, are evaluated where the object or class is built, in
      // the callback: the same exceptions `isOwnThis` in fresh-object-in-hook-props makes (twenty-fourth
      // review).
      const isOwn = (node: ts.Node): boolean => {
        let before: ts.Node | undefined;
        for (
          let child: ts.Node = node, at = node.parent;
          at !== undefined && at !== callback;
          before = child, child = at, at = at.parent
        ) {
          if (ts.isFunctionLike(at) && !ts.isArrowFunction(at)) {
            if (("name" in at && at.name === child) || ts.isDecorator(child)) continue;
            return false;
          }
          if (ts.isClassLike(at)) {
            if (ts.isHeritageClause(child) || ts.isDecorator(child)) continue;
            if (ts.isClassElement(child) && before !== undefined && (child.name === before || ts.isDecorator(before)))
              continue;
            return false;
          }
        }
        return true;
      };
      /** The owner itself: an own `this`, or the parameter that names it. */
      const isOwner = (node: ts.Node): boolean =>
        (node.kind === ts.SyntaxKind.ThisKeyword && thisIsOwner && isOwn(node)) ||
        (ts.isIdentifier(node) &&
          isLocalRead(node) &&
          (resolve(node)?.declarations?.some((one) => named.includes(one as ts.ParameterDeclaration)) ?? false));
      /**
       * Where the owner may appear: `self.member`, `self[key]`, or the source of a destructure — the
       * parameter's own, or `const { save } = self` (its computed keys are refused as such). Through
       * parentheses and casts. Every other place hands the owner on WHOLE, and is refused: a list of
       * what is allowed is closed, where a list of what is refused never was (twenty-third review).
       */
      const allowedUse = (use: ts.Node): boolean => {
        let at = use;
        while (
          ts.isParenthesizedExpression(at.parent) ||
          ts.isAsExpression(at.parent) ||
          ts.isSatisfiesExpression(at.parent) ||
          ts.isNonNullExpression(at.parent) ||
          ts.isTypeAssertionExpression(at.parent)
        ) {
          at = at.parent;
        }
        const around = at.parent;
        if (
          (ts.isPropertyAccessExpression(around) || ts.isElementAccessExpression(around)) &&
          around.expression === at
        ) {
          return true;
        }
        if (ts.isVariableDeclaration(around) && around.initializer === at && !ts.isIdentifier(around.name)) return true;
        // A value in the props the callback returns, as it is: the hook gets the owner, the callback reads
        // nothing — a provider publishing its owner, `form: this` (the form package does). Chosen by a
        // branch too, `owner: c ? self : undefined`, as `fresh-object-in-hook-props` reads it (thirty-
        // first review).
        const value = chosenFrom(at);
        const holder = value.parent;
        return (
          ((ts.isPropertyAssignment(holder) && holder.initializer === value) ||
            (ts.isShorthandPropertyAssignment(holder) && value === at)) &&
          isReturned(holder.parent)
        );
      };
      /**
       * Whether an object literal is the props the callback returns — the one `fresh-object-in-hook-props`
       * takes for them: written at the return, an arm of a branch or of `??`/`||`/`&&`, through
       * `Object.freeze`, or a `const` or `let` whose one use is the return (twenty-sixth review: two
       * rules gave one bag two answers).
       */
      const bags = returnedObjects(callback, resolve);
      const isReturned = (literal: ts.Node): boolean => bags.includes(literal);
      /**
       * Whether a destructure is the owner's OWN — the parameter's top level, or `const { … } = self` —
       * not one nested under a member it takes: a computed key or a rest copy is refused only there.
       * Under `props`, `{ props: { [k]: v } }` reads as `const { [k]: v } = self.props` does (twenty-
       * fifth review: three spellings of one read got two answers).
       */
      const isOwnersOwn = (pattern: ts.BindingPattern): boolean => {
        const holder = pattern.parent;
        if (ts.isParameter(holder)) return parameters.includes(holder);
        return (
          ts.isVariableDeclaration(holder) && holder.initializer !== undefined && isOwner(unwrap(holder.initializer))
        );
      };
      /** A type is not run: `typeof self.load` names the owner and hands it nowhere. */
      const inType = (node: ts.Node): boolean => {
        for (let at = node.parent; at !== undefined && at !== callback; at = at.parent) {
          if (ts.isTypeNode(at) && !ts.isExpressionWithTypeArguments(at)) return true;
        }
        return false;
      };

      /** The function a `this` belongs to, when it is one written in the callback and not an arrow. */
      // A method's computed name and a decorator are evaluated outside it, as `isOwn` has them.
      const ownFunctionOf = (node: ts.Node): ts.Node | undefined => {
        for (
          let child: ts.Node = node, at = node.parent;
          at !== undefined && at !== callback;
          child = at, at = at.parent
        ) {
          if (ts.isClassLike(at)) return undefined;
          if (ts.isFunctionLike(at) && !ts.isArrowFunction(at)) {
            if (("name" in at && at.name === child) || ts.isDecorator(child)) continue;
            return at;
          }
        }
        return undefined;
      };

      /**
       * The getter at the top of the props: core reads it inside `use()`, and its `this` is the props
       * object, so it runs whichever sibling it reaches — which no rule follows. Only that one. A method
       * anywhere else needs nothing: a call of any member of a local object already counts them all as
       * run, and a method or `function` in the props, or a handler map, runs later, with whatever `this`
       * its caller gives it (rounds 3–5 of fix/router-lock-and-shapes).
       */
      const isPropsGetter = (fn: ts.Node): boolean =>
        ts.isGetAccessorDeclaration(fn) && ts.isObjectLiteralExpression(fn.parent) && isReturned(fn.parent);
      /** Each getter is reported once, at its first `this`. */
      const reportedMethods = new Set<ts.Node>();
      /** Each key's accessors are reported once, by the object they sit in and the key. */
      const reportedAccessors = new Set<string>();
      /** An accessor refused as `accessor`: in an object written in the callback, but a getter at the top of the props. */
      const refusedAccessor = (fn: ts.Node): fn is ts.AccessorDeclaration =>
        ts.isAccessor(fn) &&
        ts.isObjectLiteralExpression(fn.parent) &&
        !(ts.isGetAccessorDeclaration(fn) && isReturned(fn.parent));

      /** `[Symbol.iterator]` or `[Symbol.asyncIterator]` in an object literal, as a method or a value. */
      const isIterator = (
        node: ts.Node,
      ): node is (ts.MethodDeclaration | ts.PropertyAssignment) & { name: ts.ComputedPropertyName } =>
        (ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node)) &&
        ts.isObjectLiteralExpression(node.parent) &&
        ts.isComputedPropertyName(node.name) &&
        ts.isPropertyAccessExpression(node.name.expression) &&
        ts.isIdentifier(node.name.expression.expression) &&
        node.name.expression.expression.text === "Symbol" &&
        (node.name.expression.name.text === "iterator" || node.name.expression.name.text === "asyncIterator");

      (function look(node: ts.Node): void {
        if (ts.isClassLike(node)) {
          report("class", node.name ?? node);
          return;
        }
        // A getter and a setter of one key are one shape, reported once (round 9).
        if (refusedAccessor(node) && !reportedAccessors.has(`${node.parent.pos}:${node.name.getText()}`)) {
          reportedAccessors.add(`${node.parent.pos}:${node.name.getText()}`);
          report("accessor", node.name);
        }
        if (isIterator(node)) report("iterator", node.name);
        // `super` too: with a `__proto__` in the props it reaches another object's members (round 8).
        const owning =
          (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword) && !inType(node)
            ? ownFunctionOf(node)
            : undefined;
        if (owning !== undefined && isPropsGetter(owning) && !reportedMethods.has(owning)) {
          reportedMethods.add(owning);
          // `this.x` quoted whole; a bare `this` as itself (round 1 of fix/router-lock-and-shapes).
          const access =
            (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) &&
            node.parent.expression === node;
          report("object this", access ? node.parent : node);
        }
        if (
          (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword) &&
          !thisIsOwner &&
          isOwn(node)
        ) {
          // Not the owner: in a module it is undefined, and the first read off it throws (twenty-sixth
          // review).
          report("this", node.kind === ts.SyntaxKind.ThisKeyword ? node.parent : node);
        } else if (node.kind === ts.SyntaxKind.SuperKeyword && isOwn(node)) report("super", node.parent);
        else if (
          ts.isIdentifier(node) &&
          node.text === "arguments" &&
          !ts.isArrowFunction(callback) &&
          isOwn(node) &&
          isLocalRead(node) &&
          (resolve(node)?.declarations ?? []).length === 0
        ) {
          report("arguments", ts.isElementAccessExpression(node.parent) ? node.parent : node);
        } else if (
          ts.isBindingElement(node) &&
          node.propertyName !== undefined &&
          ts.isComputedPropertyName(node.propertyName) &&
          isOwnersOwn(node.parent)
        ) {
          report("computed key", node);
        } else if (
          // A rest copy of the owner hands every member on whole; an array destructure reads it by
          // position (twenty-fourth review).
          (ts.isBindingElement(node) && node.dotDotDotToken !== undefined && isOwnersOwn(node.parent)) ||
          (ts.isArrayBindingPattern(node) && isOwnersOwn(node))
        ) {
          report("value", node);
        } else if (isOwner(node) && !inType(node) && !allowedUse(node)) {
          report("value", node.parent);
        }
        ts.forEachChild(node, look);
        // The parameters too: a computed key in the parameter's destructure.
      })(callback);
    }

    return found;
  },
} as const satisfies Rule<DynamicShapeInHookPropsIssue>;
