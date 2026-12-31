import ts from "typescript";
import { positionOf } from "../syntax";
import type { Silencer } from "../rules/rule";
import type { AnnotatedSite, StaleIgnore, UnresolvedIssue } from "./types";

/**
 * The `ramonda-check-ignore` written at a line, and the reason after it.
 */
export function directiveReader({
  unresolved,
  annotated,
  program,
}: {
  unresolved: UnresolvedIssue[];
  annotated: AnnotatedSite[];
  program: ts.Program;
}) {
  /** `file:line` (from zero) of every directive a report asked about — the rest silence nothing. */
  const usedDirectives = new Set<string>();

  const fileLines = new Map<string, string[]>();

  /**
   * A directive written on a site that needs none is unnecessary — and reading it is not.
   *
   * A hole that stops being reported must not take its written reason down with it: the reason
   * vanishing from the list the run prints on every pass is exactly the drift that list exists to
   * prevent, and an EMPTY directive would be accepted here while being refused everywhere else.
   * Both exemptions call this — the prop that only a caller can fill, and the parameter that is
   * the same promise through a different door.
   */
  const readDirective = (site: ts.Node, what: string): void => {
    const written = directiveAt(site);
    if (written === "") {
      unresolved.push({
        what,
        why: "a `ramonda-check-ignore` with no reason after it is a silence, not a record",
        fix: `// ramonda-check-ignore why this cannot be resolved`,
        ...positionOf(site),
      });
    } else if (written !== undefined) {
      annotated.push({ what, reason: written, ...positionOf(site) });
    }
  };

  /**
   * The directive on this site's own line or the line above it, and the reason after it.
   *
   * Read from the LINE rather than from the comment attached to a node: a JSX attribute's comments
   * do not attach where a reader would expect, and the rule people can hold in their head is "the
   * line, or the line above it".
   */
  function directiveAt(site: ts.Node): string | undefined {
    const file = site.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(site.getStart());
    return directiveOnLine(file.fileName, file.text, line);
  }

  /**
   * The same question asked from a POSITION rather than from a node.
   *
   * A finding carries a file and a line, not the node it came from — and the annotation has to be
   * readable from a finding, because that is what makes it one mechanism for all five rule families
   * rather than something each rule remembers to call.
   */
  function directiveOnLine(fileName: string, text: string, line: number): string | undefined {
    const lines = fileLines.get(fileName) ?? text.split("\n");
    fileLines.set(fileName, lines);
    for (const at of [line, line - 1]) {
      const candidate = lines[at];
      const found = candidate === undefined ? null : /ramonda-check-ignore\b:?(.*)$/.exec(candidate);
      if (!found) continue;
      // Asked for a report on this line, so the directive is doing its job — see `staleIgnoresIn`.
      usedDirectives.add(`${fileName}:${at}`);
      // The comment's own closing delimiter is not part of the reason: JSX writes one, and a block
      // comment writes one. Left in, an EMPTY directive read as a reason.
      //
      // A markup terminator was stripped here too, and CodeQL was right to flag it — HTML accepts
      // more than one spelling of it, so the pair was half-handled. It is gone rather than
      // completed: this reads the files of a TypeScript program, which are never markup, so the
      // branch was for a case that cannot arrive.
      // `\s*(?:\}\s*)?` and not `\s*\}?\s*`, whose two runs of spaces shared every space: quadratic.
      return found[1].replace(/\*\/\s*(?:\}\s*)?$/, "").trim();
    }
    return undefined;
  }

  /**
   * Whether a finding says WHY it is being ignored — one mechanism for all five rule families.
   *
   * Applied where every finding already passes through rather than by each rule asking for itself,
   * which is what `ModuleContext.unlessAnnotated` claimed to be and was not: three rules called it
   * and thirty did not, so a wrong report from a class rule left the reader nothing but
   * restructuring correct code. `server-env-in-shared-code` is an ERROR and had exactly that
   * problem, measured, when an aliased `@created({ env: "server" })` stopped excusing a read.
   *
   * It RECORDS rather than silences: the reason goes into `annotated` and is printed on every run,
   * so a reason that stops being true cannot sit there unread. An empty one is refused, here as
   * everywhere else — a silence is not a record.
   */
  const silenced: Silencer = (ruleId, at) => {
    const source = program.getSourceFile(at.file);
    if (source === undefined) return false;

    // `positionOf` counts from one and the line index counts from zero.
    const written = directiveOnLine(at.file, source.text, at.line - 1);
    if (written === undefined) return false;

    if (written === "") {
      unresolved.push({
        what: ruleId,
        why: "a `ramonda-check-ignore` with no reason after it is a silence, not a record",
        fix: "// ramonda-check-ignore why this rule is wrong here",
        ...at,
      });
      // Refused: an empty directive silences nothing, or it would be the quietest way to switch a
      // rule off.
      return false;
    }

    annotated.push({ what: ruleId, reason: written, ...at });
    return true;
  };

  return { readDirective, directiveAt, silenced, usedDirectives };
}

/**
 * Each directive in a file that no report asked about. A directive is the words in a COMMENT: the
 * same words in a string or in JSX text are content, so the innermost node at the match decides.
 */
export function staleIgnoresIn(source: ts.SourceFile, used: ReadonlySet<string>): StaleIgnore[] {
  const stale: StaleIgnore[] = [];
  const lines = source.text.split("\n");
  let offset = 0;
  lines.forEach((text, index) => {
    // Only a line that holds the directive is matched: the lazy `.*?` costs a long line of `/` its
    // length squared, so a divider comment would cost every file it is in (check-regex-time.mjs).
    const found = text.includes("ramonda-check-ignore")
      ? /(?:\/\/|\/\*).*?ramonda-check-ignore\b:?(.*)$/.exec(text)
      : null;
    const start = offset;
    offset += text.length + 1;
    if (found === null || used.has(`${source.fileName}:${index}`)) return;
    const at = start + found.index;
    if (insideContent(source, at)) return;
    stale.push({
      reason: found[1].replace(/\*\/\s*(?:\}\s*)?$/, "").trim(),
      file: source.fileName,
      line: index + 1,
      column: found.index + 1,
    });
  });
  return stale;
}

/** Whether a position falls in a string, a template or JSX text — content, not a comment. */
function insideContent(source: ts.SourceFile, position: number): boolean {
  let inside = false;
  const visit = (node: ts.Node): void => {
    if (inside || position < node.getStart(source) || position >= node.getEnd()) return;
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      node.kind === ts.SyntaxKind.JsxText
    ) {
      inside = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return inside;
}
