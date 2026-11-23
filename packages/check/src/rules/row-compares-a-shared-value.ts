import ts from "typescript";
import { memberName, positionOf } from "../syntax";
import type { ModuleRule } from "./rule";
import { importedFromCore } from "./core-import";
import { hasDecorator, heritage } from "./render-reach";

/**
 * A `list()` row that compares its own key with one value of the component.
 *
 * ```tsx
 * class Table extends Component {
 *   @state selected = 0;
 *   row(row: Row) {
 *     return <tr className={this.selected === row.id ? "danger" : ""}>…</tr>;
 *   }
 *   render() { return <tbody>{list(this.rows, this.row)}</tbody>; }
 * }
 * ```
 *
 * Every row reads `selected`, so every row runs again when it changes — a thousand rows for a click
 * that changes the answer of two. `Active` gives each row a signal of its own key instead, and a move
 * from `a` to `b` runs the rows of `a` and `b`. Measured in js-framework-benchmark (select, a row as a
 * method, Ryzen 5 2500U, Chrome 152): 20.9 → 9.1 ms of script.
 *
 * ## What it reads
 *
 * An equality — `===`, `!==`, `==`, `!=`, and a `switch` with its `case`s — with the row on one side
 * and the component on the other:
 *
 * - **the row**: an expression naming the callback's parameter, or a local made from it
 *   (`const id = row.id`);
 * - **the component**: a chain off `this` with no call in it — `this.selected`, `this.selected?.id`,
 *   `this.props.current` — whose first member is something a change of can run the row: `@state`,
 *   `@compute`, a getter, `props`, or a hook (`this.route.path`, a hook's own state).
 *
 * The row is followed into a method of the same class it is handed to: `this.isSelected(row.id)`
 * whose body compares its parameter is the same comparison.
 *
 * ## What it leaves alone, and why
 *
 * - **A comparison the row does not take part in** (`this.mode === "edit"`): one answer for every row.
 * - **Both sides from the row** (`row.done === true`): nothing shared to move.
 * - **A plain field or `@persist`**: no read of it is recorded, so a change runs nothing either way —
 *   `row-reads-a-plain-field` speaks for that.
 * - **`<`, `>`, `.has()`, `.includes()`**: `Active` answers equality, and a rule with no right answer
 *   is not a rule.
 * - **A function written inside the row** — a handler runs on a click, not on a render.
 */
export interface RowComparesASharedValueIssue {
  /** The callback is a method of the class, or written inline at the `list()` call. */
  kind: "method" | "inline";
  /** The class the row belongs to. */
  component: string;
  /** The member used as the row callback, or `(inline)`. */
  callback: string;
  /** The member holding the comparison, when it is not the callback itself. */
  through: string;
  /** The component's side, as written: `this.selected`. */
  value: string;
  /** The row's side, as written: `row.id`. */
  key: string;
  /** Whether the comparison is a negation, so the advice says `!this.active.is(…)`. */
  negated: boolean;
  file: string;
  line: number;
  column: number;
}

const EQUALITY: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

const NEGATED: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/** Parentheses, `!`, `as` and `satisfies` around an expression, which change nothing it is compared by. */
function bare(node: ts.Expression): ts.Expression {
  let at = node;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isNonNullExpression(at) ||
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at)
  ) {
    at = at.expression;
  }
  return at;
}

/** The first member a chain off `this` reads — `selected` in `this.selected?.id` — or undefined. */
function thisRoot(node: ts.Expression): string | undefined {
  let at = bare(node);
  for (;;) {
    if (ts.isPropertyAccessExpression(at)) {
      const inner = bare(at.expression);
      if (inner.kind === ts.SyntaxKind.ThisKeyword) return ts.isIdentifier(at.name) ? at.name.text : undefined;
      at = inner;
      continue;
    }
    if (ts.isElementAccessExpression(at) && ts.isStringLiteralLike(at.argumentExpression)) {
      const inner = bare(at.expression);
      if (inner.kind === ts.SyntaxKind.ThisKeyword) return at.argumentExpression.text;
      at = inner;
      continue;
    }
    return undefined;
  }
}

/** Whether an expression names one of the row's bindings anywhere in it. */
function namesTheRow(node: ts.Node, row: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(node)) {
    const parent = node.parent;
    // `x.id`'s `id` and `{ id: … }`'s `id` are names of properties, not bindings.
    if (parent !== undefined && ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
    if (parent !== undefined && ts.isPropertyAssignment(parent) && parent.name === node) return false;
    return row.has(node.text);
  }
  if (ts.isFunctionLike(node)) return false;
  return ts.forEachChild(node, (child) => namesTheRow(child, row) || undefined) === true;
}

/** Every name a binding pattern binds: `row`, or `id` and `label` in `{ id, label }`. */
function boundNames(name: ts.BindingName, into: Set<string>): void {
  if (ts.isIdentifier(name)) {
    into.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) boundNames(element.name, into);
  }
}

/** The body of a member that can be called: a method, or a field holding an arrow or a function. */
function callable(
  member: ts.ClassElement,
): ts.MethodDeclaration | ts.ArrowFunction | ts.FunctionExpression | undefined {
  if (ts.isMethodDeclaration(member)) return member;
  if (ts.isPropertyDeclaration(member) && member.initializer !== undefined) {
    const value = bare(member.initializer);
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value;
  }
  return undefined;
}

export const rowComparesASharedValue = {
  id: "row-compares-a-shared-value",

  report: {
    severity: "error",
    reportedWhen:
      "a `list()` row compares its key with one value of the component, so every row runs again when that value changes — `Active` runs the two whose answer changed",
    heading: (found) => `${found.length} row(s) comparing their key with one value of the component:`,
    lines: (issue) => {
      const is = `${issue.negated ? "!" : ""}this.active.is(${issue.key})`;
      const where = issue.through === issue.callback ? issue.callback : `${issue.callback} → ${issue.through}`;
      const lines = [
        `  ${issue.file}:${issue.line}:${issue.column}`,
        `    <${issue.component}>.${where} compares \`${issue.value}\` with \`${issue.key}\`: every row reads`,
        `    \`${issue.value}\`, so every row runs again when it changes.`,
        `    Write \`private active = this.use(Active, () => ({ value: ${issue.value} }))\` and \`${is}\`.`,
      ];
      if (issue.kind === "inline") {
        lines.push(
          "    And make the row a method — `list(this.rows, this.row)`: an inline callback is a new function",
          "    on every render, so every row is built again whatever it reads.",
        );
      }
      return lines;
    },
    advice:
      "A row runs again when something it READ changes. A row comparing `this.selected === row.id`\n" +
      "reads `selected`, so a click that moves the selection runs every row — and only two of them\n" +
      "answer differently.\n\n" +
      "`Active` holds the value, and each row reads a signal of its own key:\n\n" +
      "    @state selected = 0;\n" +
      "    private active = this.use(Active, () => ({ value: this.selected }));\n\n" +
      "    row(row: Row) {\n" +
      '      return <tr className={this.active.is(row.id) ? "danger" : ""}>…</tr>;\n' +
      "    }\n\n" +
      "`this.active.is(row.id)` is `this.selected === row.id`. A move from `a` to `b` changes the\n" +
      "signals of `a` and `b`, and those two rows run.\n\n" +
      "`value` is whatever the callback returns: a `@state`, a `@compute`, a prop, a hook's state,\n" +
      "`this.selected?.id`. One `Active` holds one value; two values are two hooks.\n\n" +
      "The row is a METHOD — `list(this.rows, this.row)`. `Active` hands its new value over by running\n" +
      "the owner's `render()` once, and a method keeps the list's rows; an inline callback is a new\n" +
      "function on every render, so every row is built again.\n",
  },

  read(file, context) {
    const found: RowComparesASharedValueIssue[] = [];

    const visitClass = (cls: ts.ClassDeclaration): void => {
      // This class and its bases, nearest first — a base's member is the component's member.
      const members = new Map<string, ts.ClassElement>();
      for (const declaring of [cls, ...heritage(cls, context.resolve)]) {
        for (const member of declaring.members) {
          const name = memberName(member);
          if (name !== undefined && !members.has(name)) members.set(name, member);
        }
      }

      /** Whether a change of `this.<name>` can run a row that read it. */
      const moves = (name: string): boolean => {
        if (name === "props") return true;
        const member = members.get(name);
        if (member === undefined) return false;
        if (ts.isGetAccessorDeclaration(member)) return true;
        if (hasDecorator(member, "state", context.resolve) || hasDecorator(member, "compute", context.resolve)) {
          return true;
        }
        // A hook: what is read off it is the hook's own state or props.
        if (ts.isPropertyDeclaration(member) && member.initializer !== undefined) {
          const value = bare(member.initializer);
          if (
            ts.isCallExpression(value) &&
            ts.isPropertyAccessExpression(value.expression) &&
            value.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
            value.expression.name.text === "use"
          ) {
            return true;
          }
        }
        return false;
      };

      /** `this.<chain>` whose first member moves, and in which the row takes no part. */
      const shared = (node: ts.Expression, row: ReadonlySet<string>): boolean => {
        const root = thisRoot(node);
        return root !== undefined && moves(root) && !namesTheRow(node, row);
      };

      const component = cls.name?.text ?? "(anonymous)";
      // One report per comparison, however many `list()` calls hand the same row to it.
      const reported = new Set<ts.Node>();

      const walk = (
        body: ts.Node,
        params: readonly ts.ParameterDeclaration[],
        rowAt: ReadonlySet<number>,
        kind: RowComparesASharedValueIssue["kind"],
        callback: string,
        through: string,
        seen: Set<string>,
      ): void => {
        const row = new Set<string>();
        params.forEach((param, at) => {
          if (rowAt.has(at)) boundNames(param.name, row);
        });
        if (row.size === 0) return;

        const report = (value: ts.Expression, key: ts.Expression, negated: boolean, at: ts.Node): void => {
          if (reported.has(at)) return;
          reported.add(at);
          found.push({
            kind,
            component,
            callback,
            through,
            value: bare(value).getText(),
            key: bare(key).getText(),
            negated,
            ...positionOf(at),
          });
        };

        const compare = (left: ts.Expression, right: ts.Expression, negated: boolean, at: ts.Node): void => {
          if (shared(left, row) && namesTheRow(right, row)) report(left, right, negated, at);
          else if (shared(right, row) && namesTheRow(left, row)) report(right, left, negated, at);
        };

        (function look(node: ts.Node): void {
          // A function written inside the row runs later — a handler on a click — not on a render.
          if (node !== body && ts.isFunctionLike(node)) return;

          // A local made from the row is the row: `const id = row.id`.
          if (ts.isVariableDeclaration(node) && node.initializer !== undefined && namesTheRow(node.initializer, row)) {
            boundNames(node.name, row);
          }

          if (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind)) {
            compare(node.left, node.right, NEGATED.has(node.operatorToken.kind), node);
          }

          if (ts.isSwitchStatement(node)) {
            for (const clause of node.caseBlock.clauses) {
              if (ts.isCaseClause(clause)) compare(node.expression, clause.expression, false, clause);
            }
          }

          // The row handed to a method of this class: its parameters at those places are the row there.
          if (
            ts.isCallExpression(node) &&
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.expression.kind === ts.SyntaxKind.ThisKeyword
          ) {
            const name = node.expression.name.text;
            const member = members.get(name);
            const signature = member === undefined ? undefined : callable(member);
            if (signature?.body !== undefined) {
              const at = new Set<number>();
              node.arguments.forEach((argument, index) => {
                if (namesTheRow(argument, row)) at.add(index);
              });
              const visit = `${name}:${[...at].join(",")}`;
              if (at.size > 0 && !seen.has(visit)) {
                seen.add(visit);
                walk(signature.body, signature.parameters, at, kind, callback, name, seen);
              }
            }
          }

          ts.forEachChild(node, look);
        })(body);
      };

      (function look(node: ts.Node): void {
        if (
          ts.isCallExpression(node) &&
          importedFromCore(node.expression, context.resolveLocal, context.resolveStep, "list")
        ) {
          const builder = node.arguments[1] === undefined ? undefined : bare(node.arguments[1]);
          if (builder !== undefined) {
            if (
              ts.isPropertyAccessExpression(builder) &&
              builder.expression.kind === ts.SyntaxKind.ThisKeyword &&
              ts.isIdentifier(builder.name)
            ) {
              const name = builder.name.text;
              const member = members.get(name);
              const signature = member === undefined ? undefined : callable(member);
              if (signature?.body !== undefined) {
                walk(signature.body, signature.parameters, new Set([0]), "method", name, name, new Set([`${name}:0`]));
              }
            } else if (ts.isArrowFunction(builder) || ts.isFunctionExpression(builder)) {
              walk(builder.body, builder.parameters, new Set([0]), "inline", "(inline)", "(inline)", new Set());
            }
          }
        }
        ts.forEachChild(node, look);
      })(cls);
    };

    (function look(node: ts.Node): void {
      if (ts.isClassDeclaration(node)) visitClass(node);
      ts.forEachChild(node, look);
    })(file);

    return found;
  },
} as const satisfies ModuleRule<RowComparesASharedValueIssue>;
