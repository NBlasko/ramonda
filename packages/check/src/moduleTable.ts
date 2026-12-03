import type { ModuleWeight } from "./moduleWeight";

const TAG = "[ramonda-check]";

/**
 * What `--modules` prints: one row per module and one for the app, in the order given — heaviest
 * first, as `moduleWeight` returns them. The share is of the checker's work, counted rather than
 * timed, which the heading says, because a reader would otherwise take it for time.
 */
export function moduleTable(rows: readonly ModuleWeight[]): string[] {
  if (rows.length === 0) {
    return [
      `${TAG} --modules: no src/modules/ in this project, so there is nothing to weigh. ` +
        "A module is a folder in it — https://ramonda.dev/modules",
    ];
  }
  const heading = ["module", "files", "lines", "check", "imports", "imported by"];
  const cells = rows.map((row) => [
    row.name,
    String(row.files),
    String(row.lines),
    `${row.check.toFixed(1)}%`,
    String(row.imports),
    String(row.importedBy),
  ]);
  const widths = heading.map((title, at) => Math.max(title.length, ...cells.map((cell) => cell[at].length)));
  // The name to the left, every number to the right, two spaces between columns.
  const line = (cell: string[]) =>
    `  ${cell.map((text, at) => (at === 0 ? text.padEnd(widths[at]) : text.padStart(widths[at]))).join("  ")}`.trimEnd();
  return [
    `${TAG} module weight — "check" is each one's share of the type check's work, counted, not timed:`,
    "",
    line(heading),
    ...cells.map(line),
    "",
  ];
}
