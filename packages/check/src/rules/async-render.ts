import ts from "typescript";
import { positionOf } from "../syntax";
import type { Rule, TextEdit } from "./rule";

/**
 * `async render()` — a render that returns a promise instead of markup.
 *
 * ## Why a rule, when the type system already refuses it
 *
 * Because a type is only a defence while nobody casts it away, and this one is defeated by a single
 * comment. Measured, rather than argued:
 *
 * | written as | `tsc` |
 * |---|---|
 * | `async render()` | **TS2416** — refused |
 * | `render = async () => …` | **TS2416** — refused |
 * | `async render()` under a `@ts-ignore` | **compiles** |
 * | `async render()` on a base class loosened by one cast | **compiles** |
 *
 * Two of the four ship. And what ships is not a graceful failure: the diff is handed a promise
 * where a node belongs, and throws `TypeError: component is not a constructor` from inside
 * `DiffAndMerge` — a stack of framework frames naming neither the component nor `render`. Measured
 * too; that is the exact message.
 *
 * So the type is the first answer, this rule is the second, and `RMD060` is the third for the
 * build that has no types at all. Being refused by a compiler is a reason to check something
 * cheaply, not a reason to leave it unchecked.
 *
 * ## What makes it provable
 *
 * The `async` keyword on a member named `render`, which is syntax. No type is asked and none is
 * needed: there is no `async render()` that is correct, so there is nothing to be quiet about.
 */
export interface AsyncRenderIssue {
  /** The component or hook. */
  component: string;
  /** How it was written, because the two spellings read differently in a report. */
  written: "method" | "field";
  /** Takes `async` away, where nothing is awaited and what is returned is markup already. */
  edit?: TextEdit;
  file: string;
  line: number;
  column: number;
}

/** Whether a member carries the `async` keyword. */
function isAsync(modifiers: ts.NodeArray<ts.ModifierLike> | undefined): boolean {
  return modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) === true;
}

/**
 * `async` taken away, where `render` is the same function without it: it awaits nothing, and every value it
 * returns is written as markup. A returned call may be a promise of its own, and the word gone would only
 * hide it from this rule.
 *
 * Nothing is offered for a declared return type, which says a promise, or below a `@ts-` comment, which
 * would then be the thing left over.
 */
function withoutAsync(member: ts.ClassElement, fn: ts.MethodDeclaration | ts.ArrowFunction | ts.FunctionExpression) {
  const { body } = fn;
  if (ts.isPropertyDeclaration(member) && member.type !== undefined) return undefined;
  if (body === undefined || fn.type !== undefined || fn.asteriskToken !== undefined) return undefined;
  if (!(ts.isBlock(body) ? returnsMarkup(body) : isMarkup(body)) || awaits(body)) return undefined;

  const word = fn.modifiers?.find((one) => one.kind === ts.SyntaxKind.AsyncKeyword);
  if (word === undefined) return undefined;
  const source = member.getSourceFile().text;
  if (source.slice(member.getFullStart(), word.getStart()).includes("@ts-")) return undefined;
  const from = word.getStart();
  const gap = /^\s*/.exec(source.slice(word.getEnd()))?.[0].length ?? 0;
  const to = word.getEnd() + gap;
  if (source.startsWith("/", to)) return undefined;
  return { from, to, text: "", says: "`async` → removed from `render`" } satisfies TextEdit;
}

/** Whether the body awaits, itself rather than in a function inside it. */
function awaits(node: ts.Node): boolean {
  if (ts.isFunctionLike(node)) return false;
  if (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier !== undefined)) return true;
  // `await using x = …`, which the parser keeps as a flag of the list and not as a node.
  if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.AwaitUsing) {
    return true;
  }
  return ts.forEachChild(node, awaits) ?? false;
}

/** Whether every `return` of the body is markup, and there is one. */
function returnsMarkup(body: ts.Block): boolean {
  let some = false;
  const strays = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
    if (ts.isReturnStatement(node)) {
      some = true;
      return node.expression === undefined || !isMarkup(node.expression);
    }
    return ts.forEachChild(node, strays) ?? false;
  };
  return !strays(body) && some;
}

/** Markup or `null` as written, on every side of a condition. */
function isMarkup(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node)) return isMarkup(node.expression);
  if (ts.isConditionalExpression(node)) return isMarkup(node.whenTrue) && isMarkup(node.whenFalse);
  return (
    ts.isJsxElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node) ||
    node.kind === ts.SyntaxKind.NullKeyword
  );
}

export const asyncRender = {
  id: "async-render",

  report: {
    severity: "error",
    reportedWhen: "`render()` is `async`, so it returns a promise where the diff expects markup",
    alsoReportedAs: "RMD060",
    heading: (found) => `${found.length} component(s) whose \`render()\` is async:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}> returns a promise from \`render()\` — nothing it builds is ever rendered.`,
    ],
    advice:
      "`render()` must return markup, not a promise for it. An `async` one returns a `Promise` the\n" +
      "moment it is called, so the diff is handed an object that is not a node and throws from\n" +
      "inside the framework — a `TypeError` naming neither your component nor `render`.\n\n" +
      "Load the data outside the render. `@mounted` (or `@created`) can await it and write the\n" +
      "result into `@state`, leaving `render()` to show whichever state the component is in. Where\n" +
      "the promise itself is the subject, `AsyncLoad` takes it and renders a fallback while it\n" +
      "settles.\n\n" +
      "The type system refuses this too, so reaching it means a `@ts-ignore`, a cast, or a base\n" +
      "class loosened somewhere above — which is exactly why it is worth checking here as well.",
  },

  read(cls, { self }) {
    const found: AsyncRenderIssue[] = [];

    for (const member of cls.members) {
      if (member.name === undefined || !ts.isIdentifier(member.name) || member.name.text !== "render") continue;
      if (
        ts.canHaveModifiers(member) &&
        ts.getModifiers(member)?.some((one) => one.kind === ts.SyntaxKind.StaticKeyword)
      ) {
        continue;
      }

      if (ts.isMethodDeclaration(member) && isAsync(member.modifiers)) {
        const edit = withoutAsync(member, member);
        found.push({ component: self.name, written: "method", ...(edit ? { edit } : {}), ...positionOf(member) });
        continue;
      }

      // `render = async () => …`. A different spelling of the same fault, and the one `tsc` is
      // likelier to be talked out of, since a field's type is inferred from what it is given.
      if (ts.isPropertyDeclaration(member) && member.initializer !== undefined) {
        const written = member.initializer;
        if ((ts.isArrowFunction(written) || ts.isFunctionExpression(written)) && isAsync(written.modifiers)) {
          const edit = withoutAsync(member, written);
          found.push({ component: self.name, written: "field", ...(edit ? { edit } : {}), ...positionOf(member) });
        }
      }
    }

    return found;
  },
} as const satisfies Rule<AsyncRenderIssue>;
