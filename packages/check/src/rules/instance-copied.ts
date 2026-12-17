import ts from "typescript";
import { positionOf } from "../syntax";
import { isThePlatforms } from "./globals";
import type { Rule } from "./rule";

/**
 * A component or hook copying itself — `{...this}`, `Object.assign(copy, this)`, `structuredClone(this)`.
 *
 * An instance holds the framework's own fields beside the app's, so a copy carries them: measured with no build,
 * `Object.assign(b, a)` between two mounted components left `a` showing what was written to `b`. And a `@state` field
 * is not among the instance's own properties once the build writes it — its getter is on the class and its signal in
 * a slot, which a copy shares, so writing the copy renders the original. There is no use for a copy that the fields
 * named one by one do not serve, and those read the same with the build and without: `{ items: this.items }`.
 *
 * Read where it can be proven: `this` itself, inside the class, outside any `function` or nested class that binds its
 * own. A copy of an instance held in a variable or a ref is not reported — that needs the value's type, which this
 * package does not read.
 */
export interface InstanceCopiedIssue {
  /** The component or hook. */
  component: string;
  /** How it is copied. */
  kind: "spread" | "assign" | "clone";
  file: string;
  line: number;
  column: number;
}

const HOW = {
  spread: "spreads itself, `{...this}`",
  assign: "copies itself with `Object.assign`",
  clone: "clones itself with `structuredClone`",
} as const;

export const instanceCopied = {
  id: "instance-copied",

  report: {
    /** An ERROR: the copy carries the framework's fields, and with the build shares the original's state. */
    severity: "error",
    reportedWhen: "a component or hook copies itself — `{...this}`, `Object.assign(…, this)`, `structuredClone(this)`",
    heading: (found) => `${found.length} component(s) or hook(s) that copy themselves:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}> ${HOW[issue.kind]}: the copy carries the framework's fields, and shares its state.`,
    ],
    advice:
      "Name the fields to copy. That reads each by its name, as a `@state` field is read:\n\n" +
      "    const saved = { items: this.items, total: this.total };",
  },

  read(cls, { self, resolve }) {
    const found: InstanceCopiedIssue[] = [];
    const report = (kind: InstanceCopiedIssue["kind"], at: ts.Node) =>
      found.push({ component: self.name, kind, ...positionOf(at) });
    const isThis = (node: ts.Node | undefined) => {
      while (node !== undefined && ts.isParenthesizedExpression(node)) node = node.expression;
      return node?.kind === ts.SyntaxKind.ThisKeyword;
    };

    const look = (node: ts.Node): void => {
      // Every function but an arrow binds a `this` of its own — a `function`, and an object literal's
      // method, getter or setter — and so does a nested class. An arrow keeps the instance's.
      if ((ts.isFunctionLike(node) && !ts.isArrowFunction(node)) || ts.isClassLike(node)) return;
      if (ts.isSpreadAssignment(node) && isThis(node.expression)) report("spread", node);
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "assign" &&
          isThePlatforms(callee.expression, "Object", resolve) &&
          node.arguments.slice(1).some((argument) => isThis(argument))
        )
          report("assign", node);
        if (isThePlatforms(callee, "structuredClone", resolve) && isThis(node.arguments[0])) report("clone", node);
      }
      ts.forEachChild(node, look);
    };
    for (const member of cls.members) {
      // In a static member `this` is the class, not an instance.
      if (ts.isClassStaticBlockDeclaration(member)) continue;
      const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
      if (modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)) continue;
      ts.forEachChild(member, look);
    }
    return found;
  },
} as const satisfies Rule<InstanceCopiedIssue>;
