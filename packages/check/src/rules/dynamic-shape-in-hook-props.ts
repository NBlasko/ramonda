import ts from "typescript";
import { argumentsOf, hookNamed, isLocalRead, isThisUse, positionOf } from "../syntax";
import type { Rule } from "./rule";

/**
 * A shape in a hook's props callback that hides which of the owner's members it reads — `arguments`,
 * `super`, a computed key in a destructure of the owner, a class written there, the owner held whole
 * by a local.
 *
 * `fresh-object-in-hook-props`, `function-built-in-hook-props` and `clock-read-while-rendering` ask
 * which of the owner's members a callback uses. Every one of these shapes has a plain way to write the
 * same thing, and each turned a review round into a new branch of that question: four rounds on
 * aliases alone (`const s = self`, `[self][0]`, `c ? self : other`), then `super`, `arguments`, a key
 * computed at run time, a member name or a decorator of a class built in the callback. So the shapes
 * are refused, and the set the readers have to follow stays closed.
 *
 * ## What is refused, and what to write instead
 *
 * - **`arguments`** in a `function` callback — name the parameter.
 * - **`super`** — call through `this`, or give the base's member its own name.
 * - **A computed key in a destructure** of the parameter or of something taken off the owner —
 *   `{ [key]: value }`. Name the member, or read it as `self[key]`.
 * - **A class written in the callback** — declare it in the module.
 * - **The owner held whole by a local** — `const s = self`, `const [s] = [self]`, `s = c ? self :
 *   other` — use the parameter or `this` itself. A destructure of the owner, `const { save } = self`,
 *   names what it takes and is not refused.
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
  shape: "arguments" | "super" | "computed key" | "class" | "alias";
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
  alias: "use the parameter or `this` itself",
};

export const dynamicShapeInHookProps = {
  id: "dynamic-shape-in-hook-props",

  report: {
    severity: "error",
    reportedWhen:
      "a hook's props callback uses `arguments`, `super`, a computed key in a destructure of the owner, a class written there, or a local that holds the owner whole — shapes that hide which members it reads, each with a plain way to write it",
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
      "    const s = self; s.tick   →  self.tick\n\n" +
      "A destructure of the owner, `const { save } = self`, names what it takes and is fine.\n\n",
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
      const isOwn = (node: ts.Node): boolean => {
        for (let at = node.parent; at !== undefined && at !== callback; at = at.parent) {
          if ((ts.isFunctionLike(at) && !ts.isArrowFunction(at)) || ts.isClassLike(at)) return false;
        }
        return true;
      };
      /** The owner itself: an own `this`, or the parameter that names it. */
      const isOwner = (node: ts.Node): boolean =>
        (node.kind === ts.SyntaxKind.ThisKeyword && isOwn(node)) ||
        (ts.isIdentifier(node) &&
          isLocalRead(node) &&
          (resolve(node)?.declarations?.some((one) => named.includes(one as ts.ParameterDeclaration)) ?? false));
      const mentionsOwner = (node: ts.Node): boolean => {
        let mentions = false;
        (function look(at: ts.Node): void {
          if (mentions) return;
          if (isOwner(at) || (at.kind === ts.SyntaxKind.SuperKeyword && isOwn(at))) mentions = true;
          else ts.forEachChild(at, look);
        })(node);
        return mentions;
      };
      /**
       * Whether the owner, used here, is held whole by a local: its value flows — through parentheses,
       * casts, a branch, `??`/`||`/`&&`, or a literal — into a local, or is assigned to one. Straight into
       * a destructure, it is named member by member instead.
       */
      const heldWhole = (use: ts.Node): boolean => {
        let inLiteral = false;
        let at = use;
        for (;;) {
          const around = at.parent;
          if (
            ts.isParenthesizedExpression(around) ||
            ts.isAsExpression(around) ||
            ts.isSatisfiesExpression(around) ||
            ts.isNonNullExpression(around) ||
            ts.isTypeAssertionExpression(around) ||
            (ts.isConditionalExpression(around) && at !== around.condition) ||
            (ts.isBinaryExpression(around) &&
              (around.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
                around.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                around.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                (around.operatorToken.kind === ts.SyntaxKind.CommaToken && at === around.right)))
          ) {
            at = around;
            continue;
          }
          if (
            ts.isArrayLiteralExpression(around) ||
            ts.isSpreadElement(around) ||
            ts.isObjectLiteralExpression(around) ||
            (ts.isPropertyAssignment(around) && around.initializer === at) ||
            ts.isShorthandPropertyAssignment(around)
          ) {
            // A literal handed to the hook is the bag, not a local.
            inLiteral = true;
            at = around;
            continue;
          }
          if (ts.isVariableDeclaration(around) && around.initializer === at) {
            return ts.isIdentifier(around.name) || inLiteral;
          }
          return (
            ts.isBinaryExpression(around) &&
            around.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            around.right === at
          );
        }
      };
      /** Whether a destructure takes from the owner: the parameter's own, or a local's whose source uses it. */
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
          ts.isVariableDeclaration(holder) && holder.initializer !== undefined && mentionsOwner(holder.initializer)
        );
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
        } else if (isOwner(node) && heldWhole(node)) {
          report("alias", node.parent);
        }
        ts.forEachChild(node, look);
        // The parameters too: a computed key in the parameter's destructure.
      })(callback);
    }

    return found;
  },
} as const satisfies Rule<DynamicShapeInHookPropsIssue>;
