import { findBlocks } from "./scan";
import { readBlock, type Span } from "./read";

/**
 * Where a file's blocks are, from the `(` that opens each to the `)` that closes it.
 *
 * Asked by the editor and by `ramonda-css check` before they drop a compiler diagnostic as one a rule
 * already said: only one INSIDE a block can be. The key they match on is the declaration's text back
 * to the last `;`, and a block written without a trailing `;` shares it with the JSX after it on the
 * line — measured, `<div className={@@( display: flx )} hidden={5}>` lost the compiler's word about
 * `hidden` (review, 2026-12-21). One function, both consumers.
 */
export function blockSpans(text: string): readonly Span[] {
  const spans: Span[] = [];
  for (const site of findBlocks(text)) {
    const read = readBlock(text, site.open, "", { tolerant: true });
    spans.push({ start: site.open, end: read.end });
  }
  return spans;
}

/** Whether `offset` falls inside one of `spans`. */
export const insideBlock = (spans: readonly Span[], offset: number): boolean =>
  spans.some((span) => offset > span.start && offset < span.end);
