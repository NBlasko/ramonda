import ts from "typescript";
import { argumentsOf, hookNamed, isLocalRead, isThisUse, positionOf } from "../syntax";
import { unwrap } from "./follow-value";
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
 * handed on whole — `const s = self`, `[self]`, `labelOf(self)`, `owner: self`, `{ ...self }`, a
 * default, a `for … of` — and refused: read the members it needs, `labelOf(self.tick)`. A type that
 * names it, `typeof self.load`, runs nothing and is not refused.
 *
 * ## What else is refused, and what to write instead
 *
 * - **`arguments`** in a `function` callback — name the parameter.
 * - **`super`** — call through `this`, or give the base's member its own name.
 * - **A computed key in a destructure** of the parameter or of something taken off the owner —
 *   `{ [key]: value }`. Name the member, or read it as `self[key]`.
 * - **A class written in the callback** — declare it in the module.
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
  shape: "arguments" | "super" | "computed key" | "class" | "value";
  /** What is written there. */
  written: string;
  file: string;
  line: number;
  column: number;
}

const INSTEAD: Record<DynamicShapeInHookPropsIssue["shape"], string> = {
  arguments: "name the parameter",
  super: "call through `this`",
  "computed key": "name the member, or read it as `self[key]`",
  class: "declare the class in the module",
  value: "read the members it needs, as `self.tick`",
};

export const dynamicShapeInHookProps = {
  id: "dynamic-shape-in-hook-props",

  report: {
    severity: "error",
    reportedWhen:
      "a hook's props callback uses the owner other than as `self.member`, `self[key]` or the source of a destructure with named keys, or uses `arguments`, `super`, a computed key in a destructure of the owner or a class written there — shapes that hide which members it reads, each with a plain way to write it",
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
      "    super.label()            →  this.label()\n" +
      "    const { [k]: v } = self  →  const v = self[k]\n" +
      "    class Row { … }          →  declared in the module\n" +
      "    const s = self; s.tick   →  self.tick\n" +
      "    labelOf(self)            →  labelOf(self.tick)\n\n" +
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
      const callback = call.arguments[1];
      if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) continue;

      const hook = hookNamed(call.arguments[0]).getText();
      const report = (shape: DynamicShapeInHookPropsIssue["shape"], at: ts.Node): void => {
        const text = at.getText().replace(/\s+/g, " ");
        const written = text.length <= 32 ? text : `${text.slice(0, 29)}…`;
        found.push({ component: self.name, hook, shape, written, ...positionOf(at) });
      };
      const parameters = argumentsOf(callback);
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
        (node.kind === ts.SyntaxKind.ThisKeyword && isOwn(node)) ||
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
        // nothing — a provider publishing its owner, `form: this` (the form package does).
        return (
          ((ts.isPropertyAssignment(around) && around.initializer === at) ||
            ts.isShorthandPropertyAssignment(around)) &&
          isReturned(around.parent)
        );
      };
      /** Whether an object literal is what the callback returns, written there. */
      const isReturned = (literal: ts.Node): boolean => {
        let at = literal;
        // Through casts, and an arm of a branch or of `??`/`||`/`&&` — each arm is the props (twenty-fourth
        // review).
        for (;;) {
          const around = at.parent;
          if (
            ts.isParenthesizedExpression(around) ||
            ts.isAsExpression(around) ||
            ts.isSatisfiesExpression(around) ||
            (ts.isConditionalExpression(around) && at !== around.condition) ||
            (ts.isBinaryExpression(around) &&
              (around.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
                around.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                around.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken))
          ) {
            at = around;
            continue;
          }
          break;
        }
        if (at.parent === callback) return true;
        if (!ts.isReturnStatement(at.parent)) return false;
        for (let up = at.parent.parent; up !== undefined; up = up.parent)
          if (ts.isFunctionLike(up)) return up === callback;
        return false;
      };
      /** Whether a destructure takes from the owner itself: the parameter's, or a local's whose source is it. */
      const takesFromOwner = (pattern: ts.BindingPattern): boolean => {
        let at: ts.Node = pattern;
        while (
          ts.isBindingElement(at.parent) ||
          ts.isObjectBindingPattern(at.parent) ||
          ts.isArrayBindingPattern(at.parent)
        ) {
          at = at.parent;
        }
        const holder = at.parent;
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

      (function look(node: ts.Node): void {
        if (ts.isClassLike(node)) {
          report("class", node.name ?? node);
          return;
        }
        if (node.kind === ts.SyntaxKind.SuperKeyword && isOwn(node)) report("super", node.parent);
        else if (
          ts.isIdentifier(node) &&
          node.text === "arguments" &&
          ts.isFunctionExpression(callback) &&
          isOwn(node) &&
          isLocalRead(node) &&
          (resolve(node)?.declarations ?? []).length === 0
        ) {
          report("arguments", ts.isElementAccessExpression(node.parent) ? node.parent : node);
        } else if (
          ts.isBindingElement(node) &&
          node.propertyName !== undefined &&
          ts.isComputedPropertyName(node.propertyName) &&
          takesFromOwner(node.parent)
        ) {
          report("computed key", node);
        } else if (
          // A rest copy of the owner hands every member on whole; an array destructure reads it by
          // position (twenty-fourth review).
          (ts.isBindingElement(node) && node.dotDotDotToken !== undefined && takesFromOwner(node.parent)) ||
          (ts.isArrayBindingPattern(node) && takesFromOwner(node))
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
