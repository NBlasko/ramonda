import ts from "typescript";
import { positionOf } from "../syntax";
import type { ModuleRule } from "./rule";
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
  file: string;
  line: number;
  column: number;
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
        if (kind !== undefined) found.push({ kind, shape, ...positionOf(node) });
      }
      ts.forEachChild(node, look);
    })(file);

    return found;
  },
} as const satisfies ModuleRule<ComponentWithoutANameIssue>;
