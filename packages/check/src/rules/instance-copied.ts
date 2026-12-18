import ts from "typescript";
import { positionOf } from "../syntax";
import { classChain } from "./formTable";
import { isThePlatforms } from "./globals";
import { hasDecorator } from "./render-reach";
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
 * `Object.defineProperty(this, "items", { enumerable: false })` edits the decorator's accessor and keeps the field; with
 * the build it makes an own property that hides the getter, measured reading `undefined` and throwing on a write.
 *
 * An operation on one named property — `delete this.timer`, `Object.hasOwn(this, "timer")`, `defineProperty` — is
 * reported when the name is a `@state` field of the instance's class or a class it extends, or when the name or the
 * class cannot be read from the syntax: on a plain field it answers the same with the build and without.
 *
 * Read where it can be proven, from the syntax: `this`, inside the class, outside any `function` or nested class that
 * binds its own; a hook held in a field, `this.form`, since `form = this.use(…)` is the only place one is made
 * (`hook-used-outside-a-field`); and a `const` written in the class that holds one of those — `const self = this`,
 * `const form = this.form`, `const { form } = this`. What `JSON.stringify` and `structuredClone` are given is read
 * through the array and object literals written there, since they walk into them. A `let`, a parameter, a value from
 * props, a ref or another module, and an instance handed to a function of the app's or a library's, are not read:
 * that needs the value's type, which this package does not read.
 */
export interface InstanceCopiedIssue {
  /** The component or hook. */
  component: string;
  /** How it is copied, read, or changed around its setters. */
  kind: "spread" | "rest" | "assign" | "clone" | "stringify" | "own" | "for-in" | "delete" | "define";
  /** The instance, as written: `this`, `this.form`, `self`. */
  of: string;
  file: string;
  line: number;
  column: number;
}

const HOW: Record<InstanceCopiedIssue["kind"], (of: string) => string> = {
  spread: (of) => `spreads \`${of}\``,
  rest: (of) => `takes the rest of \`${of}\` apart`,
  assign: (of) => `copies \`${of}\` with \`Object.assign\``,
  clone: (of) => `clones \`${of}\` with \`structuredClone\``,
  stringify: (of) => `writes \`${of}\` out with \`JSON.stringify\``,
  own: (of) => `reads the own properties of \`${of}\``,
  "for-in": (of) => `walks the own properties of \`${of}\` with \`for…in\``,
  delete: (of) => `deletes an own property of \`${of}\``,
  define: (of) => `defines an own property on \`${of}\``,
};

const WHY = {
  copy: "the copy carries the framework's fields, and shares its state.",
  read: "with the build, its `@state` fields are not among its own properties.",
  delete: "with the build a `@state` field is not its own property, and the delete does nothing.",
  define: "with the build a `@state` field is not its own property, so this makes one that hides the field.",
} as const;
const WHY_OF: Record<InstanceCopiedIssue["kind"], keyof typeof WHY> = {
  spread: "copy",
  rest: "copy",
  assign: "copy",
  clone: "copy",
  stringify: "read",
  own: "read",
  "for-in": "read",
  delete: "delete",
  define: "define",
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
/** The calls that define an own property, which with the build hides a `@state` field's getter on the class. */
const DEFINES = new Map<string, ReadonlySet<string>>([
  ["Object", new Set(["defineProperty", "defineProperties"])],
  ["Reflect", new Set(["defineProperty"])],
]);
/** Of those and the defining ones, the calls about one property, named by their second argument. */
const KEYED = new Set(["getOwnPropertyDescriptor", "hasOwn", "defineProperty", "deleteProperty"]);
/** `Object.prototype`'s methods that ask about an own property, called on the instance or through `.call`. */
const ASKS = new Set(["hasOwnProperty", "propertyIsEnumerable"]);

export const instanceCopied = {
  id: "instance-copied",
  // Core's own context `Provider` and `Consumer` define a getter per key on the instance: that is how a context is
  // read, and the code that implements it is where the defining has to happen. Measured: the only two reports in
  // every app of this repository, before this line.
  exempt: "@ramonda/core/",

  report: {
    /**
     * An ERROR: the copy carries the framework's fields, and with the build shares the original's state; a read of the
     * own properties leaves out every `@state` field the build writes.
     */
    severity: "error",
    reportedWhen:
      "a component or hook copies itself or a hook it holds — `{...this}`, `<Row {...this.form} />`, `const { props, ...rest } = this`, `Object.assign(…, this)`, `structuredClone(this)` — or reads, deletes or defines their own properties: `JSON.stringify(this)`, `Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `getOwnPropertyDescriptors`, `getOwnPropertySymbols`, `getOwnPropertyDescriptor`, `hasOwn` and `Reflect.ownKeys`, `getOwnPropertyDescriptor`, `deleteProperty` over `this`, `this.hasOwnProperty`, `this.propertyIsEnumerable`, `Object.defineProperty`, `defineProperties`, `Reflect.defineProperty`, `for…in this`, `delete this.field`; for `JSON.stringify` and `structuredClone`, also `this` inside an array or object literal given to them; one that names a single property, only when the name is a `@state` field or not a literal",
    heading: (found) => `${found.length} component(s) or hook(s) that copy an instance or read its own properties:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}> ${HOW[issue.kind](issue.of)}: ${WHY[WHY_OF[issue.kind]]}`,
    ],
    advice:
      "Name the fields to copy or send. That reads each by its name, as a `@state` field is read:\n\n" +
      "    const saved = { items: this.items, total: this.total };",
  },

  read(cls, { self, resolve }) {
    const found: InstanceCopiedIssue[] = [];

    // `(this)`, `this as never`, `<any>this`, `this!`, `this satisfies object`: the expression inside.
    const unwrap = (node: ts.Node): ts.Node => {
      while (
        ts.isParenthesizedExpression(node) ||
        ts.isAsExpression(node) ||
        ts.isTypeAssertionExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isSatisfiesExpression(node)
      )
        node = node.expression;
      return node;
    };
    const isThis = (node: ts.Node) => unwrap(node).kind === ts.SyntaxKind.ThisKeyword;

    // Whether `node` sits where `this` is this class's instance: in an instance member, outside every `function`,
    // object-literal method and nested class, which bind a `this` of their own. An arrow keeps the instance's.
    const inTheInstance = (node: ts.Node): boolean => {
      for (let at = node.parent; at !== undefined; at = at.parent) {
        if (at.parent === cls) {
          if (ts.isClassStaticBlockDeclaration(at)) return false;
          const modifiers = ts.canHaveModifiers(at) ? ts.getModifiers(at) : undefined;
          return !modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword);
        }
        if ((ts.isFunctionLike(at) && !ts.isArrowFunction(at)) || ts.isClassLike(at)) return false;
      }
      return false;
    };

    // A hook held in a field: `form = this.use(Form, …)`, the only place one is made (`hook-used-outside-a-field`).
    const isHookField = (declaration: ts.Declaration | undefined): boolean => {
      if (declaration === undefined || !ts.isPropertyDeclaration(declaration) || declaration.initializer === undefined)
        return false;
      const made = unwrap(declaration.initializer);
      return (
        ts.isCallExpression(made) &&
        ts.isPropertyAccessExpression(made.expression) &&
        made.expression.name.text === "use" &&
        made.expression.expression.kind === ts.SyntaxKind.ThisKeyword
      );
    };
    // The field of this name, declared on this class or a class it extends.
    const fieldNamed = (name: string): ts.Declaration | undefined => {
      let at: ts.ClassLikeDeclaration | undefined = cls;
      for (let depth = 0; at !== undefined && depth < 32; depth++) {
        const own = at.members.find(
          (member) => ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name) && member.name.text === name,
        );
        if (own !== undefined) return own;
        const base: ts.ExpressionWithTypeArguments | undefined = at.heritageClauses?.find(
          (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
        )?.types[0];
        const declared: ts.Declaration | undefined =
          base === undefined ? undefined : resolve(base.expression)?.valueDeclaration;
        at = declared !== undefined && ts.isClassLike(declared) ? declared : undefined;
      }
      return undefined;
    };

    /**
     * An instance, when `node` is one this rule can prove: `this`; a hook in a field, `this.form` or `this["form"]`;
     * or a `const` that holds one of those — `const self = this`, `const form = this.form`, `const { form } = this`.
     * A `let`, a parameter, a value from props or from another module is not read: that needs its type.
     */
    const isInstance = (node: ts.Node | undefined, depth = 0): boolean => {
      if (node === undefined || depth > 8) return false;
      const at = unwrap(node);
      if (at.kind === ts.SyntaxKind.ThisKeyword) return true;
      if ((ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) && isThis(at.expression)) {
        const name = ts.isPropertyAccessExpression(at) ? at.name : at.argumentExpression;
        return isHookField(resolve(name)?.valueDeclaration);
      }
      if (!ts.isIdentifier(at)) return false;
      const declaration = resolve(at)?.valueDeclaration;
      if (declaration === undefined || !inTheInstance(declaration)) return false;
      if (ts.isVariableDeclaration(declaration))
        return (
          ts.isIdentifier(declaration.name) && isConst(declaration) && isInstance(declaration.initializer, depth + 1)
        );
      if (ts.isBindingElement(declaration) && declaration.dotDotDotToken === undefined) {
        const pattern = declaration.parent;
        const holder = pattern.parent;
        const key = declaration.propertyName ?? declaration.name;
        return (
          ts.isObjectBindingPattern(pattern) &&
          ts.isVariableDeclaration(holder) &&
          isConst(holder) &&
          holder.initializer !== undefined &&
          isThis(holder.initializer) &&
          ts.isIdentifier(key) &&
          isHookField(fieldNamed(key.text))
        );
      }
      return false;
    };
    const isConst = (declaration: ts.VariableDeclaration) =>
      ts.isVariableDeclarationList(declaration.parent) && (declaration.parent.flags & ts.NodeFlags.Const) !== 0;

    // The class a hook field holds an instance of — `form = this.use(Form)` holds a `Form` — when the name resolves to
    // a class declaration, or a `const` holding a class expression.
    const hookClass = (declaration: ts.Declaration | undefined): ts.ClassLikeDeclaration | undefined => {
      if (declaration === undefined || !ts.isPropertyDeclaration(declaration) || declaration.initializer === undefined)
        return undefined;
      const made = unwrap(declaration.initializer);
      const named = ts.isCallExpression(made) ? made.arguments[0] : undefined;
      let held: ts.Node | undefined = named === undefined ? undefined : resolve(named)?.declarations?.[0];
      if (held !== undefined && ts.isVariableDeclaration(held) && held.initializer !== undefined)
        held = unwrap(held.initializer);
      return held !== undefined && ts.isClassLike(held) ? held : undefined;
    };
    // The class of an instance `isInstance` proved: `this`'s is this class, a hook field's the class it holds.
    const classOfInstance = (node: ts.Node, depth = 0): ts.ClassLikeDeclaration | undefined => {
      if (depth > 8) return undefined;
      const at = unwrap(node);
      if (at.kind === ts.SyntaxKind.ThisKeyword) return cls;
      if (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at))
        return hookClass(
          resolve(ts.isPropertyAccessExpression(at) ? at.name : at.argumentExpression)?.valueDeclaration,
        );
      const declaration = ts.isIdentifier(at) ? resolve(at)?.valueDeclaration : undefined;
      if (declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined)
        return classOfInstance(declaration.initializer, depth + 1);
      if (declaration !== undefined && ts.isBindingElement(declaration)) {
        const key = declaration.propertyName ?? declaration.name;
        return ts.isIdentifier(key) ? hookClass(fieldNamed(key.text)) : undefined;
      }
      return undefined;
    };
    // The property a key names, when it is written as a literal: `"items"`, `` `items` ``, `0`.
    const keyText = (key: ts.Node | undefined): string | undefined => {
      if (key === undefined) return undefined;
      const at = unwrap(key);
      if (ts.isIdentifier(at) && ts.isPropertyAccessExpression(at.parent) && at.parent.name === at) return at.text;
      return ts.isStringLiteral(at) || ts.isNoSubstitutionTemplateLiteral(at) || ts.isNumericLiteral(at)
        ? at.text
        : undefined;
    };
    /**
     * Whether an operation on one property of an instance can be on a `@state` field: the key names one, declared on
     * the instance's class or a class it extends — or the key, or the class, cannot be read from the syntax. On a
     * plain field `delete this.timer` and `Object.hasOwn(this, "timer")` answer the same with the build and without.
     */
    const mayBeState = (instance: ts.Node, key: ts.Node | undefined): boolean => {
      const name = keyText(key);
      const of = classOfInstance(instance);
      if (name === undefined || of === undefined) return true;
      return classChain(of, resolve).some((declaring) =>
        declaring.members.some(
          (member) =>
            ts.isPropertyDeclaration(member) &&
            (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) &&
            member.name.text === name &&
            hasDecorator(member, "state", resolve),
        ),
      );
    };
    // `Object.defineProperties(this, { items: … })`: whether any key it defines can be a `@state` field.
    const definesState = (instance: ts.Node, properties: ts.Node | undefined): boolean => {
      const at = properties === undefined ? undefined : unwrap(properties);
      if (at === undefined || !ts.isObjectLiteralExpression(at)) return true;
      return at.properties.some((property) => {
        if (ts.isSpreadAssignment(property) || property.name === undefined) return true;
        const name = property.name;
        if (ts.isComputedPropertyName(name)) return mayBeState(instance, name.expression);
        return mayBeState(instance, ts.isIdentifier(name) ? ts.factory.createStringLiteral(name.text) : name);
      });
    };

    // The instance in a value, or in the array and object literals written there — what a walk into the value reaches.
    const instanceIn = (node: ts.Node | undefined): ts.Node | undefined => {
      if (node === undefined) return undefined;
      if (isInstance(node)) return node;
      const at = unwrap(node);
      if (ts.isArrayLiteralExpression(at)) return at.elements.map(instanceIn).find((inner) => inner !== undefined);
      if (ts.isObjectLiteralExpression(at))
        return at.properties
          .map((property) => (ts.isPropertyAssignment(property) ? instanceIn(property.initializer) : undefined))
          .find((inner) => inner !== undefined);
      return undefined;
    };

    const report = (kind: InstanceCopiedIssue["kind"], at: ts.Node, instance: ts.Node) =>
      found.push({ component: self.name, kind, of: unwrap(instance).getText(), ...positionOf(at) });

    const look = (node: ts.Node): void => {
      if ((ts.isFunctionLike(node) && !ts.isArrowFunction(node)) || ts.isClassLike(node)) return;
      if ((ts.isSpreadAssignment(node) || ts.isJsxSpreadAttribute(node)) && isInstance(node.expression))
        report("spread", node, node.expression);
      // `const { props, ...rest } = this`, and `({ ...rest } = this)`.
      if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.name.elements.some((element) => element.dotDotDotToken !== undefined) &&
        node.initializer !== undefined &&
        isInstance(node.initializer)
      )
        report("rest", node, node.initializer);
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isObjectLiteralExpression(unwrap(node.left)) &&
        (unwrap(node.left) as ts.ObjectLiteralExpression).properties.some(ts.isSpreadAssignment) &&
        isInstance(node.right)
      )
        report("rest", node, node.right);
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const first = node.arguments[0];
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "assign" &&
          isThePlatforms(callee.expression, "Object", resolve)
        ) {
          const source = node.arguments.slice(1).find((argument) => isInstance(argument));
          if (source !== undefined) report("assign", node, source);
        }
        const cloned = isThePlatforms(callee, "structuredClone", resolve) ? instanceIn(first) : undefined;
        if (cloned !== undefined) report("clone", node, cloned);
        const written =
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "stringify" &&
          isThePlatforms(callee.expression, "JSON", resolve)
            ? instanceIn(first)
            : undefined;
        if (written !== undefined) report("stringify", node, written);
        if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && isInstance(first)) {
          const on = callee.expression.text;
          const name = callee.name.text;
          if (isThePlatforms(callee.expression, on, resolve)) {
            const key = node.arguments[1];
            if (OWN.get(on)?.has(name) && (!KEYED.has(name) || mayBeState(first, key))) report("own", node, first);
            if (
              DEFINES.get(on)?.has(name) &&
              (name === "defineProperties" ? definesState(first, key) : mayBeState(first, key))
            )
              report("define", node, first);
            if (on === "Reflect" && name === "deleteProperty" && mayBeState(first, key)) report("delete", node, first);
          }
        }
        // `this.hasOwnProperty("items")`, and `Object.prototype.hasOwnProperty.call(this, "items")` by any route.
        if (ts.isPropertyAccessExpression(callee)) {
          if (ASKS.has(callee.name.text) && isInstance(callee.expression) && mayBeState(callee.expression, first))
            report("own", node, callee.expression);
          if (
            (callee.name.text === "call" || callee.name.text === "apply") &&
            ts.isPropertyAccessExpression(callee.expression) &&
            ASKS.has(callee.expression.name.text) &&
            isInstance(first)
          ) {
            // `.call(this, "items")`, `.apply(this, ["items"])`.
            const given = node.arguments[1] === undefined ? undefined : unwrap(node.arguments[1]);
            const key =
              callee.name.text === "call"
                ? given
                : given !== undefined && ts.isArrayLiteralExpression(given)
                  ? given.elements[0]
                  : undefined;
            if (mayBeState(first, key)) report("own", node, first);
          }
        }
      }
      if (ts.isForInStatement(node) && isInstance(node.expression)) report("for-in", node, node.expression);
      if (
        ts.isDeleteExpression(node) &&
        (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression)) &&
        isInstance(node.expression.expression) &&
        mayBeState(
          node.expression.expression,
          ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression.argumentExpression,
        )
      )
        report("delete", node, node.expression.expression);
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
