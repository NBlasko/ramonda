import { mayHoldABlock, virtualFile } from "@ramonda/css/compiler";
import type ts from "typescript";
import type { Findings } from "./analyze";
import type { TextEdit } from "./rules/rule";

/**
 * Moves every edit to where the author's own file has it.
 *
 * A file with a style block is checked as a rewritten copy: declarations in front, and each `@@( … )` a
 * call. An edit measured there and applied to the file on disk removed whatever sat at that offset.
 *
 * An edit is kept only when it covers the same text in both. One that reaches over a block does not, and
 * what it would write is the copy's text, `__block([…])`, so it is dropped and the fault only reported.
 */
export function toAuthorEdits(
  findings: Findings,
  program: ts.Program,
  readAuthor: (file: string) => string | undefined,
): void {
  /** One answer per file: how its edits move, or `undefined` when they are already in place. */
  const movers = new Map<string, ((edit: TextEdit) => TextEdit | undefined) | undefined>();

  for (const issues of Object.values(findings)) {
    for (const issue of issues as { file: string; edit?: TextEdit }[]) {
      if (issue.edit === undefined) continue;
      if (!movers.has(issue.file)) movers.set(issue.file, moverFor(issue.file));
      const move = movers.get(issue.file);
      if (move === undefined) continue;
      const moved = move(issue.edit);
      if (moved === undefined) delete issue.edit;
      else issue.edit = moved;
    }
  }

  function moverFor(file: string): ((edit: TextEdit) => TextEdit | undefined) | undefined {
    const read = program.getSourceFile(file)?.text;
    const author = readAuthor(file);
    if (read === undefined || author === undefined) return () => undefined;
    if (read === author) return undefined;
    const copy = mayHoldABlock(author) ? virtualFile(author, { tolerant: true }) : undefined;
    // Neither the author's text nor the copy made from it: the file changed since it was read.
    if (copy?.code !== read) return () => undefined;

    return (edit) => {
      const from = copy.homeOf(edit.from);
      if (from === undefined) return undefined;
      const to = from + (edit.to - edit.from);
      return author.slice(from, to) === read.slice(edit.from, edit.to) ? { ...edit, from, to } : undefined;
    };
  }
}
