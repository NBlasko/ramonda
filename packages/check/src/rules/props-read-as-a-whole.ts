import ts from "typescript";
import { isStatic, isThisUse, positionOf } from "../syntax";
import { isOwnProps } from "./first-render";
import { unwrap } from "./follow-value";
import { isThePlatforms } from "./globals";
import { heritage } from "./render-reach";
import type { Resolver, Rule } from "./rule";

/**
 * `<div {...this.props}>`, and everything else that asks the props for all they have: `const { tone, ...rest } =
 * this.props`, `Object.keys(this.props)`, `"title" in this.props`.
 *
 * Props are read by name, and the object they are read from holds none of them. Measured in a component given `title`:
 * the spread and the rest put nothing on the element, `Object.keys` answered `[]`, `JSON.stringify` `{}`, `for…in`
 * walked nothing and `"title" in this.props` was `false`, while `this.props.title` was there. The same in a hook. It
 * type-checks, nothing throws, and what the caller wrote is gone.
 *
 * Handing on everything a caller wrote is a real need, and `forwarded(this, [...])` is what does it: `<Box>` around a
 * `<div>` takes any attribute of one. So the report writes that call out, with the names that were taken apart.
 *
 * A group of props given in one, `{...this.props.attrs}`, is an ordinary object and spreads as one.
 *
 * Read from the syntax: `this.props`, a `const` holding it, `const { props } = this`, and the component handed to a
 * hook's props callback, `(self) => ({ ...self.props })`. A function the props are given to is not read, as one that
 * reads them by name is right: `omit(this.props, ["tone"])` is a miss.
 */
export interface PropsReadAsAWholeIssue {
  /** The component or hook. */
  component: string;
  kind: "spread" | "rest" | "assign" | "own" | "for-in" | "in" | "stringify";
  /** The props, as written. */
  of: string;
  /** What to write in its place, and `undefined` in a hook, which `forwarded` does not take. */
  instead?: string;
  file: string;
  line: number;
  column: number;
}

const HOW: Record<PropsReadAsAWholeIssue["kind"], (of: string) => string> = {
  spread: (of) => `spreads \`${of}\`, which spreads nothing`,
  rest: (of) => `takes the rest of \`${of}\`, which is always empty`,
  assign: (of) => `copies \`${of}\` with \`Object.assign\`, which copies nothing`,
  own: (of) => `asks \`${of}\` for its names, and it has none`,
  "for-in": (of) => `walks \`${of}\` with \`for…in\`, which walks nothing`,
  in: (of) => `asks whether a name is in \`${of}\`, which is always \`false\``,
  stringify: (of) => `writes \`${of}\` out with \`JSON.stringify\`, which gives \`{}\``,
};

/** What asks an object for the names it has of its own. */
const OWN = new Map<string, ReadonlySet<string>>([
  ["Object", new Set(["keys", "values", "entries", "getOwnPropertyNames", "hasOwn"])],
  ["Reflect", new Set(["ownKeys", "has"])],
]);

export const propsReadAsAWhole = {
  id: "props-read-as-a-whole",

  report: {
    severity: "error",
    reportedWhen:
      "a component or hook spreads its props or asks for all of them, which gives nothing: `<div {...this.props}>`, " +
      "`const { tone, ...rest } = this.props`, `Object.assign(…, this.props)`, `Object.keys`, `values`, `entries`, " +
      '`JSON.stringify(this.props)`, `for…in this.props`, `"title" in this.props`',
    heading: (found) => `${found.length} place(s) that read the props as a whole, and get nothing:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}> ${HOW[issue.kind](issue.of)}. ${
        issue.instead === undefined ? "Read each prop by its name." : `Write \`${issue.instead}\`.`
      }`,
    ],
    advice:
      "Props are read by name, `this.props.title`, and the object they are read from lists none of them.\n" +
      "Nothing throws: what the caller wrote is not handed on. `forwarded` gives them all, but the ones the\n" +
      "component keeps for itself:\n\n" +
      '    import { Component, forwarded } from "@ramonda/core";\n\n' +
      "    render() {\n" +
      '      return <div {...forwarded(this, ["tone", "children"])}>{this.props.children}</div>;\n' +
      "    }\n\n" +
      "Call it in `render`, which runs again when a prop is added. A hook names what it reads, or takes the\n" +
      "group in one prop: `{...this.props.attrs}` is an ordinary object.\n\n",
  },

  read(cls, { self, resolve }) {
    const found: PropsReadAsAWholeIssue[] = [];
    const isHook = [cls, ...heritage(cls, resolve)].some((one) =>
      one.heritageClauses?.some((clause) => clause.types.some((base) => resolve.coreName(base.expression) === "Hook")),
    );

    const report = (
      kind: PropsReadAsAWholeIssue["kind"],
      at: ts.Node,
      props: ts.Expression,
      instead?: string,
    ): void => {
      // `(self) => ({ ...self.props })`, where the component is `self`, in a hook as well.
      const owner = ownerOf(props);
      const isKnown = !(isHook && owner === "this") && instead !== undefined;
      found.push({
        component: self.name,
        kind,
        of: unwrap(props).getText(),
        ...(isKnown ? { instead: instead.replaceAll("OWNER", owner) } : {}),
        ...positionOf(at),
      });
    };

    const look = (node: ts.Node): void => {
      // A `this` of its own is not this component.
      if ((ts.isFunctionLike(node) && !ts.isArrowFunction(node)) || ts.isClassLike(node)) return;

      if (ts.isJsxSpreadAttribute(node) && isProps(node.expression, resolve)) {
        const opening = node.parent.parent;
        const isAround = ts.isJsxOpeningElement(opening) && opening.parent.children.length > 0;
        report("spread", node, node.expression, `{...forwarded(OWNER, [${isAround ? '"children"' : ""}])}`);
      }
      if (ts.isSpreadAssignment(node) && isProps(node.expression, resolve)) {
        report("spread", node, node.expression, "...forwarded(OWNER, [])");
      }

      if (ts.isVariableDeclaration(node) && node.initializer !== undefined && ts.isObjectBindingPattern(node.name)) {
        const { elements } = node.name;
        const rest = elements.find((one) => one.dotDotDotToken !== undefined);
        if (rest !== undefined && isProps(node.initializer, resolve)) {
          const names = elements.filter((one) => one !== rest).map((one) => (one.propertyName ?? one.name).getText());
          const taken = names.map((name) => (/^["']/.test(name) ? name : `"${name}"`)).join(", ");
          report("rest", rest, node.initializer, `const ${rest.name.getText()} = forwarded(OWNER, [${taken}])`);
        }
      }

      if (ts.isForInStatement(node) && isProps(node.expression, resolve)) {
        report("for-in", node, node.expression, "for (… in forwarded(OWNER, []))");
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
        isProps(node.right, resolve)
      ) {
        const name = unwrap(node.left);
        const isName = ts.isStringLiteralLike(name) && /^[\w$]+$/.test(name.text);
        report(
          "in",
          node,
          node.right,
          isName ? `OWNER.props.${name.text} !== undefined` : `${node.left.getText()} in forwarded(OWNER, [])`,
        );
      }

      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const { expression: on, name } = node.expression;
        const isOn = (what: string): boolean => isThePlatforms(on, what, resolve);
        const props = node.arguments.find((one) => isProps(one, resolve));
        const isFirst = props !== undefined && props === node.arguments[0];
        const isAsked = [...OWN].some(([what, names]) => names.has(name.text) && isOn(what));
        const callee = node.expression.getText();
        if (props !== undefined && name.text === "assign" && isOn("Object") && !isFirst) {
          report("assign", node, props, "forwarded(OWNER, [])");
        } else if (isFirst && isAsked) {
          report("own", node, props, `${callee}(forwarded(OWNER, [])${node.arguments.length > 1 ? ", …" : ""})`);
        } else if (isFirst && name.text === "stringify" && isOn("JSON")) {
          report("stringify", node, props, "JSON.stringify(forwarded(OWNER, []))");
        }
      }
      ts.forEachChild(node, look);
    };

    for (const member of cls.members) {
      if (isStatic(member) || ts.isClassStaticBlockDeclaration(member)) continue;
      ts.forEachChild(member, look);
    }
    return found;
  },
} as const satisfies Rule<PropsReadAsAWholeIssue>;

/** `this.props`, a constant holding it, and `self.props` of a hook's props callback. */
function isProps(written: ts.Expression, resolve: Resolver): boolean {
  if (isOwnProps(written, resolve)) return true;
  const node = unwrap(written);
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text === "props" && isTheOneAsked(node.expression, resolve);
  }
  if (!ts.isIdentifier(node)) return false;
  const declared = resolve(node)?.declarations?.[0];
  if (declared === undefined || !ts.isBindingElement(declared) || declared.dotDotDotToken !== undefined) return false;
  const from = declared.parent.parent;
  if ((declared.propertyName ?? declared.name).getText() !== "props") return false;
  return ts.isVariableDeclaration(from) && from.initializer?.kind === ts.SyntaxKind.ThisKeyword;
}

/** The component a hook's props callback is given: `this.use(Sheet, (self) => ({ … }))`. */
function isTheOneAsked(node: ts.Expression, resolve: Resolver): boolean {
  if (!ts.isIdentifier(node)) return false;
  const declared = resolve(node)?.declarations?.[0];
  if (declared === undefined || !ts.isParameter(declared)) return false;
  const callback = declared.parent;
  let at: ts.Node = callback;
  while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent;
  const call = at.parent;
  return (
    ts.isCallExpression(call) && isThisUse(call) && call.arguments[1] === at && callback.parameters[0] === declared
  );
}

function ownerOf(props: ts.Expression): string {
  const node = unwrap(props);
  return ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) ? node.expression.text : "this";
}
