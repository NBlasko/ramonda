import ts from "typescript";
import { positionOf } from "../syntax";
import { isThePlatforms } from "./globals";
import type { Rule } from "./rule";

/**
 * A component or hook copying itself — `{...this}`, `Object.assign(copy, this)`, `structuredClone(this)` — or
 * reading or deleting its own properties: `JSON.stringify(this)`, `Object.keys(this)` and the rest of that family,
 * `Object.hasOwn(this, …)`, `for (… in this)`, `delete this.items`.
 *
 * An instance holds the framework's own fields beside the app's, so a copy carries them: measured with no build,
 * `Object.assign(b, a)` between two mounted components left `a` showing what was written to `b`. And a `@state` field
 * is not among the instance's own properties once the build writes it — its getter is on the class and its signal in
 * a slot, which a copy shares, so writing the copy renders the original. There is no use for a copy that the fields
 * named one by one do not serve, and those read the same with the build and without: `{ items: this.items }`.
 *
 * The same holds for a read of the instance's own properties. With the decorator a `@state` field is one of them, so
 * measured with no build `JSON.stringify(this)` gave `{"props":{},"items":[1],"plain":2}`; with the build `items` is
 * not among them, and the same call leaves it out without a word. Named, the fields read the same either way. Measured
 * both ways, every own-property question differs — `Object.hasOwn(this, "items")` is `true` with the decorator and
 * `false` with the build, `getOwnPropertySymbols` lists the build's slot — and `delete this.items` empties the field
 * with the decorator and does nothing with the build. What reads the same both ways is not reported: `"items" in this`,
 * `Reflect.get`, `Reflect.set`, `Object.freeze(this)`.
 *
 * Read where it can be proven: `this` itself, inside the class, outside any `function` or nested class that binds its
 * own. What `JSON.stringify` and `structuredClone` are given is read through the array and object literals written
 * there, since they walk into them: `JSON.stringify({ cart: this })` is reported, and so is `<Row {...this} />`. A
 * copy of an instance held in a variable or a ref is not reported — that needs the value's type, which this package
 * does not read.
 */
export interface InstanceCopiedIssue {
  /** The component or hook. */
  component: string;
  /** How it is copied, or read as a whole. */
  kind: "spread" | "assign" | "clone" | "stringify" | "own" | "for-in" | "delete";
  file: string;
  line: number;
  column: number;
}

const HOW = {
  spread: "spreads itself, `{...this}`",
  assign: "copies itself with `Object.assign`",
  clone: "clones itself with `structuredClone`",
  stringify: "writes itself out with `JSON.stringify`",
  own: "reads its own properties",
  "for-in": "walks its own properties with `for…in`",
  delete: "deletes its own property",
} as const;

const WHY = {
  copy: "the copy carries the framework's fields, and shares its state.",
  read: "with the build, its `@state` fields are not among its own properties.",
  delete: "with the build a `@state` field is not its own property, and the delete does nothing.",
} as const;
const WHY_OF: Record<InstanceCopiedIssue["kind"], keyof typeof WHY> = {
  spread: "copy",
  assign: "copy",
  clone: "copy",
  stringify: "read",
  own: "read",
  "for-in": "read",
  delete: "delete",
};

/**
 * The calls that read an object's own properties, by the object they are called on — each measured to answer
 * differently for a `@state` field the build writes than for one the decorator defines.
 */
const OWN = new Map<string, ReadonlySet<string>>([
  [
    "Object",
    new Set([
      "keys",
      "values",
      "entries",
      "getOwnPropertyNames",
      "getOwnPropertyDescriptors",
      "getOwnPropertySymbols",
      "getOwnPropertyDescriptor",
      "hasOwn",
    ]),
  ],
  ["Reflect", new Set(["ownKeys", "getOwnPropertyDescriptor"])],
]);
/** `Object.prototype`'s methods that ask about an own property, called on the instance or through `.call`. */
const ASKS = new Set(["hasOwnProperty", "propertyIsEnumerable"]);

export const instanceCopied = {
  id: "instance-copied",

  report: {
    /**
     * An ERROR: the copy carries the framework's fields, and with the build shares the original's state; a read of the
     * own properties leaves out every `@state` field the build writes.
     */
    severity: "error",
    reportedWhen:
      "a component or hook copies itself — `{...this}`, `<Row {...this} />`, `Object.assign(…, this)`, `structuredClone(this)` — or reads or deletes its own properties: `JSON.stringify(this)`, `Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `getOwnPropertyDescriptors`, `getOwnPropertySymbols`, `getOwnPropertyDescriptor`, `hasOwn` and `Reflect.ownKeys`, `getOwnPropertyDescriptor`, `deleteProperty` over `this`, `this.hasOwnProperty`, `this.propertyIsEnumerable`, `for…in this`, `delete this.field`; for `JSON.stringify` and `structuredClone`, also `this` inside an array or object literal given to them",
    heading: (found) => `${found.length} component(s) or hook(s) that copy themselves or read their own properties:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}> ${HOW[issue.kind]}: ${WHY[WHY_OF[issue.kind]]}`,
    ],
    advice:
      "Name the fields to copy or send. That reads each by its name, as a `@state` field is read:\n\n" +
      "    const saved = { items: this.items, total: this.total };",
  },

  read(cls, { self, resolve }) {
    const found: InstanceCopiedIssue[] = [];
    const report = (kind: InstanceCopiedIssue["kind"], at: ts.Node) =>
      found.push({ component: self.name, kind, ...positionOf(at) });
    // `(this)`, `this as never`, `<any>this`, `this!`, `this satisfies object`: still the instance.
    const isThis = (node: ts.Node | undefined) => {
      while (
        node !== undefined &&
        (ts.isParenthesizedExpression(node) ||
          ts.isAsExpression(node) ||
          ts.isTypeAssertionExpression(node) ||
          ts.isNonNullExpression(node) ||
          ts.isSatisfiesExpression(node))
      )
        node = node.expression;
      return node?.kind === ts.SyntaxKind.ThisKeyword;
    };

    // `this`, or `this` written inside the array and object literals of a value — what a walk into the value reaches.
    const holdsThis = (node: ts.Node | undefined): boolean => {
      if (node === undefined) return false;
      if (isThis(node)) return true;
      while (
        ts.isParenthesizedExpression(node) ||
        ts.isAsExpression(node) ||
        ts.isTypeAssertionExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isSatisfiesExpression(node)
      )
        node = node.expression;
      if (ts.isArrayLiteralExpression(node)) return node.elements.some(holdsThis);
      if (ts.isObjectLiteralExpression(node))
        return node.properties.some((property) => ts.isPropertyAssignment(property) && holdsThis(property.initializer));
      return false;
    };

    const look = (node: ts.Node): void => {
      // Every function but an arrow binds a `this` of its own — a `function`, and an object literal's
      // method, getter or setter — and so does a nested class. An arrow keeps the instance's.
      if ((ts.isFunctionLike(node) && !ts.isArrowFunction(node)) || ts.isClassLike(node)) return;
      if ((ts.isSpreadAssignment(node) || ts.isJsxSpreadAttribute(node)) && isThis(node.expression))
        report("spread", node);
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "assign" &&
          isThePlatforms(callee.expression, "Object", resolve) &&
          node.arguments.slice(1).some((argument) => isThis(argument))
        )
          report("assign", node);
        if (isThePlatforms(callee, "structuredClone", resolve) && holdsThis(node.arguments[0])) report("clone", node);
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "stringify" &&
          isThePlatforms(callee.expression, "JSON", resolve) &&
          holdsThis(node.arguments[0])
        )
          report("stringify", node);
        if (ts.isPropertyAccessExpression(callee) && isThis(node.arguments[0]) && ts.isIdentifier(callee.expression)) {
          const on = callee.expression.text;
          if (OWN.get(on)?.has(callee.name.text) && isThePlatforms(callee.expression, on, resolve)) report("own", node);
          if (
            on === "Reflect" &&
            callee.name.text === "deleteProperty" &&
            isThePlatforms(callee.expression, on, resolve)
          )
            report("delete", node);
        }
        // `this.hasOwnProperty("items")`, and `Object.prototype.hasOwnProperty.call(this, "items")` by any route.
        if (ts.isPropertyAccessExpression(callee)) {
          if (ASKS.has(callee.name.text) && isThis(callee.expression)) report("own", node);
          if (
            (callee.name.text === "call" || callee.name.text === "apply") &&
            ts.isPropertyAccessExpression(callee.expression) &&
            ASKS.has(callee.expression.name.text) &&
            isThis(node.arguments[0])
          )
            report("own", node);
        }
      }
      if (ts.isForInStatement(node) && isThis(node.expression)) report("for-in", node);
      if (
        ts.isDeleteExpression(node) &&
        (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression)) &&
        isThis(node.expression.expression)
      )
        report("delete", node);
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
