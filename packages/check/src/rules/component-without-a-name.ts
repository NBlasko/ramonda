import ts from "typescript";
import { positionOf } from "../syntax";
import type { ModuleRule, TextEdit } from "./rule";
import { coreKindOf } from "./core-classes";

/**
 * A component or a hook written as a class with no declaration of its own — `const Card = class extends
 * Component {…}`, or `export default class extends Component {…}`.
 *
 * ## Why it is refused rather than read
 *
 * Every rule about a class reads a class DECLARATION, and the component graph finds a component by the
 * name it declares. A class expression is neither, so all of them were silent on it — the whole check,
 * not one rule (bug list #8). Teaching each of them the other shape was measured: nineteen files and
 * forty-two places assume a declaration, and twenty-seven read its name — for a shape that the docs,
 * the scaffold and three trial apps never wrote once. So the shape is refused, and the report names the
 * one that is read.
 *
 * At runtime the name depends on the shape — measured: `const Card = class …` is named `Card`, an
 * anonymous default export `default`, and a class a function returns `""`, which every diagnostic and
 * the devtools show as "Unknown". The check is the reason; the runtime is a second one for a factory.
 *
 * A class that extends one of core's components or hooks is one — `Component`, `Hook`, `ErrorBoundary`,
 * `Listener` — directly or through bases of the app's own. Any other class written as an expression is
 * not asked.
 */
export interface ComponentWithoutANameIssue {
  /** What core makes of it: a component, or a hook. */
  kind: "component" | "hook";
  /** How it was written. */
  shape: "class-expression" | "anonymous-default";
  /** The declaration, where the `const` already says the name. */
  edit?: TextEdit;
  file: string;
  line: number;
  column: number;
}

/**
 * `const Card = class` as `class Card`, when that is all the `const` does.
 *
 * Only the words before the body are written, so what is in it — a style block, another fault's edit —
 * is not touched. Nothing is offered where the class goes by another name inside, where the name is a type
 * as well, or where a comment would go.
 */
function declared(written: ts.ClassExpression): TextEdit | undefined {
  const { parent } = written;
  if (!ts.isVariableDeclaration(parent) || !ts.isIdentifier(parent.name) || parent.type !== undefined) return undefined;
  const list = parent.parent;
  if (!ts.isVariableDeclarationList(list)) return undefined;
  const statement = list.parent;
  if (!ts.isVariableStatement(statement) || list.declarations.length !== 1) return undefined;
  if ((list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const || written.modifiers !== undefined) {
    return undefined;
  }

  const name = parent.name.text;
  if (written.name !== undefined && written.name.text !== name) return undefined;
  const scope = statement.parent;
  if (!ts.isSourceFile(scope) && !ts.isBlock(scope) && !ts.isModuleBlock(scope)) return undefined;
  if (isATypeToo(written.getSourceFile(), name)) return undefined;

  const from = list.getStart();
  const to = written.name?.getEnd() ?? written.getStart() + "class".length;
  const goes = written.getSourceFile().text.slice(from, to);
  if (goes.includes("/*") || goes.includes("//")) return undefined;
  return { from, to, text: `class ${name}`, says: `\`const ${name} = class\` → \`class ${name}\`` };
}

/**
 * Whether the file has this name as a type: declared, imported, passed on, or only read as one.
 *
 * A `const` is no type and a class is, so the class would meet the declaration, or answer in place of a
 * type from an outer scope or the browser: `(e: Event) => …` beside a component called `Event`.
 *
 * This file only. One that imports the component and has a type of its name fails its type check after the
 * edit, which is where its author reads it.
 */
function isATypeToo(file: ts.SourceFile, name: string): boolean {
  const named = (node: ts.Node | undefined) => node !== undefined && ts.isIdentifier(node) && node.text === name;
  let found = false;
  (function look(node: ts.Node): void {
    if (
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isModuleDeclaration(node) ||
      ts.isTypeParameterDeclaration(node) ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isImportSpecifier(node) ||
      ts.isImportClause(node) ||
      ts.isNamespaceImport(node) ||
      (ts.isExportSpecifier(node) && node.parent.parent.moduleSpecifier !== undefined)
    ) {
      found ||= named(node.name);
    } else if (ts.isTypeReferenceNode(node)) {
      let first = node.typeName;
      while (ts.isQualifiedName(first)) first = first.left;
      found ||= named(first);
    } else if (ts.isExpressionWithTypeArguments(node) && !isExtendedByAClass(node)) {
      found ||= named(node.expression);
    }
    if (!found) ts.forEachChild(node, look);
  })(file);
  return found;
}

/** `class A extends Card` reads the value; `implements Card` and an interface's `extends Card` the type. */
function isExtendedByAClass(node: ts.ExpressionWithTypeArguments): boolean {
  const { parent } = node;
  return ts.isHeritageClause(parent) && parent.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(parent.parent);
}

export const componentWithoutAName = {
  id: "component-without-a-name",

  report: {
    severity: "error",
    reportedWhen:
      "a component or a hook is written as a class expression (`const Card = class extends Component`) or as an `export default class` with no name, which no rule about a class can read",
    heading: (found) => `${found.length} component(s) or hook(s) with no class declaration:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      issue.shape === "anonymous-default"
        ? `    a ${issue.kind} as an \`export default class\` with no name — write \`export default class Name extends …\`.`
        : `    a ${issue.kind} as a class expression — declare it: \`class Name extends …\`.`,
    ],
    advice:
      "`ramonda-check` reads a component through its class declaration: the rules about a class, and the\n" +
      "graph of what renders what, start at `class Name extends Component`. A class expression or an\n" +
      "anonymous default export has none, so nothing in the check would read it — a fault in it would\n" +
      "pass in silence. A class a function returns has no name at runtime either: every diagnostic\n" +
      'calls it "Unknown".\n\n' +
      "Declare it: `export class Card extends Component { … }`, or `export default class Card extends\n" +
      "Component { … }`. A class a function makes is declared there and returned —\n" +
      "`class Made extends Component { … } return Made;` — and is read like any other.\n",
  },

  read(file, context) {
    const found: ComponentWithoutANameIssue[] = [];

    (function look(node: ts.Node): void {
      const shape = ts.isClassExpression(node)
        ? "class-expression"
        : ts.isClassDeclaration(node) && node.name === undefined
          ? "anonymous-default"
          : undefined;
      if (shape !== undefined) {
        const kind = coreKindOf(node as ts.ClassLikeDeclaration, context.resolve);
        if (kind !== undefined) {
          const edit = ts.isClassExpression(node) ? declared(node) : undefined;
          found.push({ kind, shape, ...(edit ? { edit } : {}), ...positionOf(node) });
        }
      }
      ts.forEachChild(node, look);
    })(file);

    return found;
  },
} as const satisfies ModuleRule<ComponentWithoutANameIssue>;
