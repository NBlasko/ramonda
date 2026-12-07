import ts from "typescript";
import { importedFromCore } from "./core-import";
import { memberName, positionOf } from "../syntax";
import { freshnessOf, shorten } from "./follow-value";
import { hasDecorator } from "./render-reach";
import type { Rule } from "./rule";

/**
 * `list()` handed an array that is built on every render — `list(r.filter(…), this.cell)`.
 *
 * `list()` reads its items as a value it keeps: handed a new array each time, it sees a changed list on
 * every render, and a development build reports `RMD020` the first time it renders twice. Found by the
 * third trial: inside a row method the checker said nothing, and a test's first render failed on it.
 *
 * The array is recognised the way every rule here recognises a built value (`freshnessOf`): a literal, an
 * array method that builds (`filter`, `map`, `slice`, …) on what the type says is an array, a fallback
 * that builds (`?? []`), a local one line up, a helper that builds one. Core's `list` is recognised by
 * what the module exports, so an alias is caught and an app's own function of that name is not.
 *
 * **Silent in a `@compute` or a `@memoized` member**: there the array is built once and kept, which is
 * the fix. A module constant is built once too, and `freshnessOf` does not follow one. So is a field's
 * initializer, which runs once when the component is made — found by review; a function the field
 * holds runs again, and is read.
 */
export interface FreshArrayToListIssue {
  component: string;
  /** The member the call is in — `render`, or a row method. */
  method: string;
  /** What was handed over, as written. */
  written: string;
  file: string;
  line: number;
  column: number;
}

export const freshArrayToList = {
  id: "fresh-array-to-list",

  report: {
    severity: "error",
    reportedWhen: "`list()` is handed an array built on every render — a literal, `.filter()`, `.map()`, `?? []`",
    alsoReportedAs: "RMD020",
    heading: (found) => `${found.length} list(s) handed an array built on every render:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}>.${issue.method} hands \`list()\` \`${issue.written}\` — a new array each time it runs.`,
    ],
    advice:
      "`list()` keeps the items it is handed and compares them on the next render; a new array is a\n" +
      "changed list every time. Build it once and hand the same one over until it really changes:\n\n" +
      "    @compute get visible() {\n" +
      "      return this.props.items.filter((item) => item.shown);\n" +
      "    }\n\n" +
      "    render() {\n" +
      "      return <ul>{list(this.visible, this.row)}</ul>;\n" +
      "    }\n\n" +
      "A row method's array is the same: compute it per item where the data is, or keep it in the item.",
  },

  read(cls, { self, resolve, resolveLocal, resolveStep }) {
    const found: FreshArrayToListIssue[] = [];
    for (const member of cls.members) {
      if (hasDecorator(member, "compute", resolve) || hasDecorator(member, "memoized", resolve)) continue;
      const method = memberName(member);
      if (method === undefined) continue;

      // A field's initializer runs once, when the component is made, so a list built there is built
      // once. Only a function the field holds — an arrow written as a field — runs again.
      const runsOnce = ts.isPropertyDeclaration(member);
      ts.forEachChild(member, function visit(node, inFunction = !runsOnce) {
        if (
          inFunction &&
          ts.isCallExpression(node) &&
          // A name or a namespace's property — `core.list`, `ui.list` — which `importedFromCore` reads.
          importedFromCore(node.expression, resolveLocal, resolveStep, "list")
        ) {
          const items = node.arguments[0];
          const built = items === undefined ? undefined : freshnessOf(items, resolve, 0);
          if (items !== undefined && built?.kind === "array") {
            found.push({ component: self.name, method, written: shorten(items), ...positionOf(items) });
          }
        }
        const into = inFunction || ts.isFunctionLike(node);
        ts.forEachChild(node, (child) => visit(child, into));
      });
    }
    return found;
  },
} as const satisfies Rule<FreshArrayToListIssue>;
