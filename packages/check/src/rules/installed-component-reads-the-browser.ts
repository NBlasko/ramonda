import ts from "typescript";
import { positionOf } from "../syntax";
import type { ProjectRule } from "./rule";

/**
 * An installed package's component on a page a server renders, whose first render reads something only a
 * browser knows.
 *
 * The other half of `browser-read-in-the-first-render`. Inside a package that read is no fault: a chart may be
 * made for the browser alone, and the package does not know where it will be used. The app knows, and has a
 * `.d.ts` that says nothing of it. So the package's graph carries what its first render surely reads
 * (`GraphNode.firstRender`), and this reports it where the APP puts the component on the page.
 *
 * Quiet where the app shows it on a branch, which is the way to show such a component, and where the graph is
 * of an older run and does not say: that is a note of the run instead.
 */
export interface InstalledComponentReadsTheBrowserIssue {
  /** The component or hook, as its package names it. */
  component: string;
  /** Whether the app mounts it with a tag or with `this.use`. */
  kind: "component" | "hook";
  /** What is read, as the package wrote it. */
  read: string;
  /** Whether a server has no such thing, rather than an answer of its own. */
  absent: boolean;
  /** Where in the package the read is. */
  readAt: string;
  /** The components on the way to it, from the one the app writes. */
  through: readonly string[];
  /** How many reads more there are behind this one. */
  others: number;
  file: string;
  line: number;
  column: number;
}

export const installedComponentReadsTheBrowser = {
  id: "installed-component-reads-the-browser",
  needsServerRendering: true,

  report: {
    severity: "error",
    reportedWhen:
      "a component or hook of an installed package stands in the first render, on no branch, in a project that renders on a server, and the package's graph says its own first render surely reads something only a browser knows, such as `window.innerWidth` or `localStorage`",
    alsoReportedAs: "RMD007",
    heading: (found) => `${found.length} installed component(s) or hook(s) a server cannot render as a browser does:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    ${issue.kind === "hook" ? `\`${issue.component}\`` : `<${issue.component}>`} reads \`${issue.read}\`` +
        (issue.others > 0 ? ` and ${issue.others} more like it` : "") +
        (issue.through.length > 1 ? ` — through ${issue.through.join(" → ")}` : "") +
        `, at ${issue.readAt}. ` +
        (issue.absent ? "A server has no such thing." : "On a server this is not the reader's browser."),
    ],
    advice:
      "The package made it for a browser, and this page is rendered on a server first, where the read\n" +
      "throws or shows something else. Show it once the page is in a browser:\n\n" +
      "    @state isClient = false;\n" +
      '    @mounted({ env: "client" }) arrive() { this.isClient = true; }\n\n' +
      "    {this.isClient ? <Chart /> : <Skeleton />}\n\n" +
      "A hook cannot stand on a branch: use it in a component of your own, and show that one this way.\n\n",
  },

  read({ resolve }) {
    const found: InstalledComponentReadsTheBrowserIssue[] = [];
    for (const [site, installed] of resolve.firstRender().installed) {
      // A package installed as source is walked where it ships no graph, and nobody can change a line in it.
      if (site.getSourceFile().fileName.includes("/node_modules/")) continue;
      const [first, ...others] = resolve.readsOfInstalled(installed);
      if (first === undefined) continue;
      found.push({
        component: installed.node.name ?? installed.node.id,
        kind: ts.isCallExpression(site) ? "hook" : "component",
        read: first.read,
        absent: first.absent,
        readAt: first.at,
        through: first.through,
        others: others.length,
        ...positionOf(site),
      });
    }
    return found;
  },
} as const satisfies ProjectRule<InstalledComponentReadsTheBrowserIssue>;
