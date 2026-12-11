import ts from "typescript";
import { argumentsOf, memberName, positionOf } from "../syntax";
import type { ModuleRule } from "./rule";
import { importedFromCore } from "./core-import";
import { coreKindOf } from "./core-classes";
import { hasDecorator, heritage } from "./render-reach";

/**
 * A `list()` row that compares its own key with one value of the component.
 *
 * ```tsx
 * class Table extends Component {
 *   @state selected = 0;
 *   row(row: Row) {
 *     return <tr key={row.id} className={this.selected === row.id ? "danger" : ""}>…</tr>;
 *   }
 *   render() { return <tbody>{list(this.rows, this.row)}</tbody>; }
 * }
 * ```
 *
 * Every row reads `selected`, so every row runs again when it changes — a thousand rows for a click
 * that changes the answer of two. `Active` answers instead: a row asking `this.selection.is(row.id)`
 * listens to its own key alone, and a move from `a` to `b` builds again the rows that asked about `a`
 * and `b`. Measured in js-framework-benchmark (select, a row as a method, Ryzen 5 2500U,
 * Chrome 152): 21.4 → 9.0 ms of script.
 *
 * ## What it reads
 *
 * A strict equality — `===`, `!==`, and a `switch` with its `case`s — with the row on one side
 * and the component on the other:
 *
 * - **the row**: an expression naming the callback's parameter, or a local made from it
 *   (`const id = row.id`);
 * - **the component**: a chain off `this` with no call in it — `this.selected`, `this.selected?.id`,
 *   `this.props.current` — whose first member is something a change of can run the row: `@state`,
 *   `@compute`, `props`, a hook (`this.route.path`, a hook's own state), or a getter that reads one of
 *   them — or a local made from one (`const sel = this.selected`, `const { selected } = this`).
 *
 * The row is followed into a method of the same class it is handed to: `this.isSelected(row.id)`
 * whose body compares its parameter is the same comparison — the body of an overloaded one, and one
 * reached through `super`. Through a `@memoized` one the report says so, and says to ask `is` in the
 * row: a memo reads outside the row's build, so `is` there gains nothing (bug list #7). The row itself
 * is a method handed as `this.row`, `this["row"]` or `this.row.bind(this)`, or an arrow written at the
 * call; a `function` written there is not read, as `list` calls it with no `this`.
 *
 * ## What it reads, and why only that
 *
 * - **A comparison with the row on one side and the component on the other**: the component's side is one
 *   value every row reads; `this.mode === "edit"` gives one answer for every row, and `row.done === true`
 *   reads nothing shared.
 * - **A `@state`, a `@compute`, a prop, a hook's state, a getter over any of them**: what a row's read is
 *   recorded for. A plain field or `@persist` is `row-reads-a-plain-field`'s.
 * - **`===`, `!==` and `switch`**: what `Active` answers. `==`, an order and a set membership are other
 *   questions, each with its own answer.
 * - **A value the row reads no other way**: a row that also shows it, or asks `here.startsWith(…)`, goes
 *   on reading it with `Active` too, so nothing is gained and nothing is reported (see `settle`).
 * - **The row's own build**: a function written inside the row is a handler, and runs on a click —
 *   unless it is handed to an array's own method (`some`, `map`, …), which runs it while the row is built.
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
  /**
   * The `@memoized` member the comparison is reached through, if any: a memo asks what it reads outside the
   * row's build, so `is` there is the plain comparison and every row still runs (bug list #7).
   */
  memoized?: string;
  /** The component's side, as written: `this.selected`. */
  value: string;
  /** The row's side, as written: `row.id`. */
  key: string;
  /** Whether the comparison is a negation, so the advice says `!this.<name>.is(…)`. */
  negated: boolean;
  file: string;
  line: number;
  column: number;
}

/**
 * Strict equality only. `is` answers `===`, so `==` and `!=` have no one right answer here: `"3" == 3`
 * and `null == undefined` would change meaning under the advice.
 */
const EQUALITY: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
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

/** The member read right after the root — `current` in `this.box.current`. */
function afterRoot(node: ts.Expression): string | undefined {
  let at = bare(node);
  let next: string | undefined;
  for (;;) {
    const name = ts.isPropertyAccessExpression(at)
      ? ts.isIdentifier(at.name)
        ? at.name.text
        : undefined
      : ts.isElementAccessExpression(at) && ts.isStringLiteralLike(at.argumentExpression)
        ? at.argumentExpression.text
        : undefined;
    if (name === undefined || !(ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)))
      return undefined;
    const inner = bare(at.expression);
    if (inner.kind === ts.SyntaxKind.ThisKeyword) return next;
    next = name;
    at = inner;
  }
}

type SymbolOf = (node: ts.Node) => ts.Symbol | undefined;

/**
 * Whether an expression names one of the row's bindings anywhere in it — by the binding a name
 * resolves to, so an inner `row` that shadows the parameter is not the row.
 */
function namesTheRow(node: ts.Node, row: ReadonlySet<ts.Symbol>, symbolOf: SymbolOf): boolean {
  if (ts.isIdentifier(node)) {
    const symbol = symbolOf(node);
    return symbol !== undefined && row.has(symbol);
  }
  if (ts.isFunctionLike(node)) return false;
  return ts.forEachChild(node, (child) => namesTheRow(child, row, symbolOf) || undefined) === true;
}

/** Every binding a name binds: `row`, or `id` and `label` in `{ id, label }`. */
function boundNames(name: ts.BindingName, into: Set<ts.Symbol>, symbolOf: SymbolOf): void {
  if (ts.isIdentifier(name)) {
    const symbol = symbolOf(name);
    if (symbol !== undefined) into.add(symbol);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) boundNames(element.name, into, symbolOf);
  }
}

/**
 * What a read of `value` subscribes a row to: the member of the component it starts at — `selected` for
 * `this.selected?.id`, the hook for `this.route.pathname` — or the prop, since each prop is its own.
 */
function signalOf(value: string): string {
  const parts = value.replace(/^this\??\./, "").split(/\??\.|\[/);
  return parts[0] === "props" && parts[1] !== undefined ? `props.${parts[1]}` : (parts[0] ?? value);
}

/** Whether an identifier is the name a declaration binds, rather than a use of it. */
function isTheDeclaredName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    ((ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) || ts.isParameter(parent)) &&
      parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node)
  );
}

/** Array methods that call the function they are handed while they run — so while a row is built. */
const RUNS_NOW = new Set([
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "reduceRight",
  "some",
  "sort",
  "toSorted",
]);

/**
 * The row `list` is handed: a method of the component by name — `this.row`, `this["row"]`,
 * `this.row.bind(this)` (bug list #6) — or the function written there.
 */
function rowMethodOf(builder: ts.Expression): string | ts.Expression {
  let at = builder;
  if (
    ts.isCallExpression(at) &&
    ts.isPropertyAccessExpression(at.expression) &&
    at.expression.name.text === "bind" &&
    at.arguments.length === 1 &&
    bare(at.arguments[0] as ts.Expression).kind === ts.SyntaxKind.ThisKeyword
  ) {
    at = bare(at.expression.expression);
  }
  if (
    ts.isPropertyAccessExpression(at) &&
    at.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isIdentifier(at.name)
  ) {
    return at.name.text;
  }
  if (
    ts.isElementAccessExpression(at) &&
    at.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isStringLiteralLike(at.argumentExpression)
  ) {
    return at.argumentExpression.text;
  }
  return builder;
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
      "a `list()` row compares its key with one value of the component, and reads that value no other way, so every row runs again when that value changes — `Active` runs the two whose answer changed",
    heading: (found) => `${found.length} row(s) comparing their key with one value of the component:`,
    lines: (issue) => {
      const is = `${issue.negated ? "!" : ""}this.<name>.is(${issue.key})`;
      const where = issue.through === issue.callback ? issue.callback : `${issue.callback} → ${issue.through}`;
      const lines = [
        `  ${issue.file}:${issue.line}:${issue.column}`,
        `    <${issue.component}>.${where} compares \`${issue.value}\` with \`${issue.key}\`: every row reads`,
        `    \`${issue.value}\`, so every row runs again when it changes.`,
        `    Write \`private <name> = this.use(Active, () => ({ value: ${issue.value} }))\` and \`${is}\`,`,
        "    with a name of your own for each value the rows compare. `is` takes a key of the value's type:",
        `    when \`${issue.key}\` can hold what \`${issue.value}\`'s type cannot, name a type that holds both —`,
        '    `Active<string>` for a `string` key against `"a" | "b"`, `Active<number | undefined>` for an optional id.',
      ];
      if (issue.memoized !== undefined) {
        lines.push(
          `    But \`${issue.memoized}\` is \`@memoized\`: a memo reads outside the row's build, so \`is\` asked inside it is`,
          `    the plain comparison, and every row still runs. Ask \`${is}\` in the row — or in a helper that is not`,
          `    memoized — and hand the answer to \`${issue.memoized}\`.`,
        );
      }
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
      "`Active` holds the value, and a row asks about its own key:\n\n" +
      "    @state selected = 0;\n" +
      "    private selection = this.use(Active, () => ({ value: this.selected }));\n\n" +
      "    renderRow(item: Row) {\n" +
      '      return <tr key={item.id} className={this.selection.is(item.id) ? "danger" : ""}>…</tr>;\n' +
      "    }\n\n" +
      "`this.selection.is(item.id)` is `this.selected === item.id`. A row asking it while it is built\n" +
      "listens to that key alone, so a move from `a` to `b` builds again the rows that asked about `a`\n" +
      "and `b`. Anywhere else — `render()`, a handler, an effect — it is exactly the comparison.\n\n" +
      "The key is whatever the row asks with: `item.id`, the item itself, a key made of several fields.\n" +
      "`value` is whatever the callback returns: a `@state`, a `@compute`, a prop, a hook's state,\n" +
      "`this.selected?.id`. Two values are two `Active`s.\n\n" +
      "`is` takes a key of the value's type, taken from the callback, so a key that can never equal the\n" +
      "value is a compile error. When the key can hold what the value's type cannot, name a type that\n" +
      "holds both: `this.use(Active<string>, () => ({ value: this.mode }))` for a tab typed `string`\n" +
      'against a `"list" | "grid"` mode, `this.use(Active<number | undefined>, () => ({ value: this.pickedId }))`\n' +
      "for an optional id against a `number`.\n\n" +
      "Not inside a `@memoized` helper. A memo reads outside the row's build, so `is` asked inside it is\n" +
      "the plain comparison — measured on 100 rows, a move ran all 100 with `is` there. Ask it in the row,\n" +
      "or in a helper that is not memoized, and hand the answer on: `this.label(this.selection.is(item.id))`\n" +
      "ran 2.\n\n" +
      "The row is a METHOD — `list(this.rows, this.row)`. Writing the value renders the component, as\n" +
      "any write of its `@state` does; a method keeps the list's rows through that render, and an\n" +
      "inline callback is a new function on every render, so every row is built again.\n",
  },

  read(file, context) {
    const found: RowComparesASharedValueIssue[] = [];
    // One report per comparison, however many `list()` calls hand the same row to it — and however
    // many classes in this file list over it: a base and its subclass inherit one row, and it was
    // reported once under each (bug list #5). Under the first class whose list reaches it.
    const reported = new Set<ts.Node>();

    const visitClass = (cls: ts.ClassDeclaration): void => {
      // This class and its bases, nearest first — a base's member is the component's member.
      const membersOf = (classes: readonly ts.ClassLikeDeclaration[]): Map<string, ts.ClassElement> => {
        const found = new Map<string, ts.ClassElement>();
        for (const declaring of classes) {
          const own = new Map<string, ts.ClassElement>();
          for (const member of declaring.members) {
            const name = memberName(member);
            if (name === undefined || found.has(name)) continue;
            // An overloaded method is its signatures and then its body: the body is the member (bug list #6).
            const held = own.get(name);
            if (held === undefined || (ts.isMethodDeclaration(held) && held.body === undefined)) own.set(name, member);
          }
          for (const [name, member] of own) found.set(name, member);
        }
        return found;
      };
      const bases = heritage(cls, context.resolve);
      const members = membersOf([cls, ...bases]);
      // What `super.<name>` reaches: the bases' members, nearest first (bug list #6).
      const superMembers = membersOf(bases);

      /**
       * Whether a change of `this.<name>` can run a row that read it. A getter can when it reads a member
       * that can — a getter over a plain field or a constant has nothing to change.
       */
      const moves = (name: string, seen: Set<string> = new Set()): boolean => {
        if (name === "props") return true;
        if (seen.has(name)) return false;
        seen.add(name);
        const member = members.get(name);
        if (member === undefined) return false;
        if (ts.isGetAccessorDeclaration(member)) {
          if (hasDecorator(member, "compute", context.resolve)) return true;
          let found = false;
          (function look(node: ts.Node): void {
            if (found) return;
            const root =
              ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ? thisRoot(node) : undefined;
            if (root !== undefined && moves(root, seen)) {
              found = true;
              return;
            }
            ts.forEachChild(node, look);
          })(member.body ?? member);
          return found;
        }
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
      const symbolOf: SymbolOf = (node) => context.resolveLocal(node);

      /**
       * Whether `this.<hook>.<read>` reads a plain field of a hook whose source is here to read.
       *
       * A hook's `@state`, `@compute` and props move; a plain field never does, and comparing one is not
       * a shared value that can change — the advised `Active` over it would never move either, and the
       * runtime reports that as `RMD027`. Bug list #1. A hook this cannot read — a declaration file, a
       * `declare class`, core's own `Active` — keeps the answer it had: it may move.
       */
      const readsAPlainHookField = (root: string, read: string | undefined): boolean => {
        if (read === undefined) return false;
        const member = members.get(root);
        if (member === undefined || !ts.isPropertyDeclaration(member) || member.initializer === undefined) return false;
        const value = bare(member.initializer);
        // A hook, `this.use(…)` — not any call: a `@state` made by `make(Pointer)` moves, whatever
        // `Pointer` holds (found by review).
        if (
          !ts.isCallExpression(value) ||
          value.arguments.length === 0 ||
          !ts.isPropertyAccessExpression(value.expression) ||
          value.expression.expression.kind !== ts.SyntaxKind.ThisKeyword ||
          value.expression.name.text !== "use" ||
          hasDecorator(member, "state", context.resolve)
        ) {
          return false;
        }
        let target: ts.Expression = value.arguments[0] as ts.Expression;
        if (ts.isExpressionWithTypeArguments(target)) target = target.expression;
        const hook = context
          .resolve(target)
          ?.declarations?.find((declaration): declaration is ts.ClassDeclaration => ts.isClassDeclaration(declaration));
        if (hook === undefined) return false;
        for (const declaring of [hook, ...heritage(hook, context.resolve)]) {
          if (
            declaring.getSourceFile().isDeclarationFile ||
            declaring.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)
          ) {
            return false;
          }
          const field = declaring.members.find((candidate) => memberName(candidate) === read);
          if (field === undefined) continue;
          if (!ts.isPropertyDeclaration(field)) return false;
          if (hasDecorator(field, "state", context.resolve) || hasDecorator(field, "compute", context.resolve))
            return false;
          if (field.initializer !== undefined) {
            const held = bare(field.initializer);
            if (
              ts.isCallExpression(held) &&
              ts.isPropertyAccessExpression(held.expression) &&
              held.expression.name.text === "use"
            ) {
              return false;
            }
          }
          return true;
        }
        return false;
      };

      const shared = (node: ts.Expression, row: ReadonlySet<ts.Symbol>): boolean => {
        const root = thisRoot(node);
        return (
          root !== undefined &&
          moves(root) &&
          !readsAPlainHookField(root, afterRoot(node)) &&
          !namesTheRow(node, row, symbolOf)
        );
      };

      const component = cls.name?.text ?? "(anonymous)";

      /**
       * One row's comparisons, and every read of the component it makes, across the methods it is followed
       * into — settled when the row has been walked. See `settle`.
       */
      interface RowReads {
        pending: { issue: RowComparesASharedValueIssue; at: ts.Node }[];
        /** Each value's reads, by what a read subscribes the row to — see `signalOf`. */
        reads: Map<string, ts.Node[]>;
        /** The reads that are one side of a reported comparison. */
        compared: Set<ts.Node>;
      }

      /**
       * A report only when every read of that value in the row is a comparison `Active` answers.
       *
       * A row that also reads it some other way — shows it as text, or asks `here.startsWith(…)` — goes on
       * reading it with `Active` too, so the advice gains nothing (found when the docs site's own sidebar
       * was reported, through a local and `some`). The same reason bug list #7 is about.
       */
      const settle = (row: RowReads): void => {
        for (const { issue, at } of row.pending) {
          const reads = row.reads.get(signalOf(issue.value)) ?? [];
          if (reads.some((read) => !row.compared.has(read))) continue;
          if (reported.has(at)) continue;
          reported.add(at);
          found.push(issue);
        }
      };

      const walk = (
        body: ts.Node,
        params: readonly ts.ParameterDeclaration[],
        rowAt: ReadonlySet<number>,
        kind: RowComparesASharedValueIssue["kind"],
        callback: string,
        through: string,
        seen: Set<string>,
        rowReads: RowReads,
        memo?: string,
      ): void => {
        const row = new Set<ts.Symbol>();
        // A `this` parameter is a type, not an argument: the row is the first REAL one (bug list #6).
        argumentsOf(params).forEach((param, at) => {
          if (rowAt.has(at)) boundNames(param.name, row, symbolOf);
        });
        if (row.size === 0) return;

        /**
         * A local holding a value of the component — `const sel = this.selected`, `const { selected } = this` —
         * stands for it: the row read it to make the local (bug list #6). By the local's binding, to what the
         * report prints.
         */
        const aliases = new Map<ts.Symbol, string>();
        /** What the report prints for a value of the component, or `undefined` when this is not one. */
        const sharedOrAlias = (node: ts.Expression): string | undefined => {
          const plain = bare(node);
          if (ts.isIdentifier(plain)) {
            const symbol = symbolOf(plain);
            return symbol === undefined ? undefined : aliases.get(symbol);
          }
          return shared(node, row) ? plain.getText() : undefined;
        };

        /** Where a local stands for a value: its initializer is not a read of its own, its uses are. */
        const aliasSources = new Set<ts.Node>();

        const report = (value: string, key: ts.Expression, negated: boolean, at: ts.Node, side: ts.Node): void => {
          rowReads.compared.add(side);
          // The same comparison reached again, through a memo this time: the report says the memo's road,
          // which `is` does not help.
          const before = rowReads.pending.find((one) => one.at === at);
          if (before !== undefined) {
            if (memo !== undefined) before.issue.memoized ??= memo;
            return;
          }
          rowReads.pending.push({
            at,
            issue: {
              kind,
              component,
              callback,
              through,
              ...(memo === undefined ? {} : { memoized: memo }),
              value,
              key: bare(key).getText(),
              negated,
              ...positionOf(at),
            },
          });
        };

        const compare = (left: ts.Expression, right: ts.Expression, negated: boolean, at: ts.Node): void => {
          const leftValue = sharedOrAlias(left);
          const rightValue = leftValue === undefined ? sharedOrAlias(right) : undefined;
          if (leftValue !== undefined && namesTheRow(right, row, symbolOf))
            report(leftValue, right, negated, at, bare(left));
          else if (rightValue !== undefined && namesTheRow(left, row, symbolOf))
            report(rightValue, left, negated, at, bare(right));
        };

        (function look(node: ts.Node): void {
          // A function written inside the row runs later — a handler on a click — not on a render. One
          // handed to an array's own method runs NOW, while the row is built, and its parameters are the
          // row's when the array is (bug list #6: `row.tags.some((tag) => tag === this.selected)`).
          if (node !== body && ts.isFunctionLike(node)) {
            const call = node.parent;
            if (
              !(ts.isArrowFunction(node) || ts.isFunctionExpression(node)) ||
              !ts.isCallExpression(call) ||
              !call.arguments.includes(node) ||
              !ts.isPropertyAccessExpression(call.expression) ||
              !RUNS_NOW.has(call.expression.name.text)
            ) {
              return;
            }
            if (namesTheRow(call.expression.expression, row, symbolOf)) {
              for (const param of node.parameters) boundNames(param.name, row, symbolOf);
            }
          }

          // A local made from the row is the row: `const id = row.id`.
          if (
            ts.isVariableDeclaration(node) &&
            node.initializer !== undefined &&
            namesTheRow(node.initializer, row, symbolOf)
          ) {
            boundNames(node.name, row, symbolOf);
          } else if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
            // A local made from a value of the component stands for it — see `aliases`.
            const from = bare(node.initializer);
            if (ts.isIdentifier(node.name) && shared(node.initializer, row)) {
              const symbol = symbolOf(node.name);
              if (symbol !== undefined) aliases.set(symbol, from.getText());
              aliasSources.add(from);
            } else if (
              ts.isObjectBindingPattern(node.name) &&
              (from.kind === ts.SyntaxKind.ThisKeyword || shared(node.initializer, row))
            ) {
              // From `this`, a field is a value of the component when it moves; from a value of the
              // component — `this.props` — every field of it is one (found by review).
              const prefix = from.kind === ts.SyntaxKind.ThisKeyword ? "this" : from.getText();
              aliasSources.add(from);
              for (const element of node.name.elements) {
                const key =
                  element.propertyName !== undefined && ts.isIdentifier(element.propertyName)
                    ? element.propertyName.text
                    : ts.isIdentifier(element.name)
                      ? element.name.text
                      : undefined;
                if (key === undefined || element.dotDotDotToken !== undefined || !ts.isIdentifier(element.name))
                  continue;
                if (prefix === "this" && !moves(key)) continue;
                // `const { current } = this.box` reads the hook's field as `this.box.current` does (bug list #1).
                const root = thisRoot(from);
                if (prefix !== "this" && root !== undefined && readsAPlainHookField(root, afterRoot(from) ?? key))
                  continue;
                const symbol = symbolOf(element.name);
                if (symbol !== undefined) aliases.set(symbol, `${prefix}.${key}`);
              }
            }
          }

          // Every read of a value of the component, the longest chain only — see `settle`.
          if (!aliasSources.has(node)) {
            let value: string | undefined;
            if (ts.isIdentifier(node) && !isTheDeclaredName(node)) {
              const symbol = symbolOf(node);
              value = symbol === undefined ? undefined : aliases.get(symbol);
            } else if (
              (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
              !(
                (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) &&
                node.parent.expression === node
              )
            ) {
              const root = thisRoot(node);
              value = root !== undefined && moves(root) ? node.getText() : undefined;
            }
            if (value !== undefined) {
              const signal = signalOf(value);
              rowReads.reads.set(signal, [...(rowReads.reads.get(signal) ?? []), node]);
            }
          }

          if (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind)) {
            compare(
              node.left,
              node.right,
              node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken,
              node,
            );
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
            (node.expression.expression.kind === ts.SyntaxKind.ThisKeyword ||
              node.expression.expression.kind === ts.SyntaxKind.SuperKeyword)
          ) {
            const name = node.expression.name.text;
            const throughSuper = node.expression.expression.kind === ts.SyntaxKind.SuperKeyword;
            const member = (throughSuper ? superMembers : members).get(name);
            const signature = member === undefined ? undefined : callable(member);
            if (signature?.body !== undefined) {
              const at = new Set<number>();
              node.arguments.forEach((argument, index) => {
                if (namesTheRow(argument, row, symbolOf)) at.add(index);
              });
              // A memo on the way makes it another road to the same method, read again.
              const visit = `${throughSuper ? "super." : ""}${name}:${[...at].join(",")}:${memo ?? ""}`;
              if (at.size > 0 && !seen.has(visit)) {
                seen.add(visit);
                // The first `@memoized` member on the way: what is read past it is read by the memo.
                const memoHere =
                  memo ??
                  ([member, signature].some(
                    (one) => one !== undefined && hasDecorator(one as ts.ClassElement, "memoized", context.resolve),
                  )
                    ? name
                    : undefined);
                walk(signature.body, signature.parameters, at, kind, callback, name, seen, rowReads, memoHere);
              }
            }
          }

          ts.forEachChild(node, look);
        })(body);
      };

      (function look(node: ts.Node): void {
        // A class declared inside this one lists over ITS rows, and is visited as itself (bug list #3).
        if (node !== cls && ts.isClassLike(node)) return;
        if (
          ts.isCallExpression(node) &&
          importedFromCore(node.expression, context.resolveLocal, context.resolveStep, "list")
        ) {
          const builder = node.arguments[1] === undefined ? undefined : rowMethodOf(bare(node.arguments[1]));
          if (builder !== undefined) {
            if (typeof builder === "string") {
              const name = builder;
              const member = members.get(name);
              const signature = member === undefined ? undefined : callable(member);
              if (signature?.body !== undefined) {
                const rowReads: RowReads = { pending: [], reads: new Map(), compared: new Set() };
                walk(
                  signature.body,
                  signature.parameters,
                  new Set([0]),
                  "method",
                  name,
                  name,
                  new Set([`${name}:0`]),
                  rowReads,
                );
                settle(rowReads);
              }
            } else if (ts.isArrowFunction(builder)) {
              // An arrow only: `list` calls a row as a plain function, so a `function` row's `this` is not
              // the component, and nothing it compares is the component's (bug list #4).
              const rowReads: RowReads = { pending: [], reads: new Map(), compared: new Set() };
              walk(
                builder.body,
                builder.parameters,
                new Set([0]),
                "inline",
                "(inline)",
                "(inline)",
                new Set(),
                rowReads,
              );
              settle(rowReads);
            }
          }
        }
        ts.forEachChild(node, look);
      })(cls);
    };

    /**
     * Only a component — see `coreKindOf`. A plain class with a `props` field was reported, with advice
     * that needs `this.use`. Bug list #2.
     */
    const isComponent = (cls: ts.ClassDeclaration): boolean => coreKindOf(cls, context.resolve) === "component";

    (function look(node: ts.Node): void {
      if (ts.isClassDeclaration(node) && isComponent(node)) visitClass(node);
      ts.forEachChild(node, look);
    })(file);

    return found;
  },
} as const satisfies ModuleRule<RowComparesASharedValueIssue>;
