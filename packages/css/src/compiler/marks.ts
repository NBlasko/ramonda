/**
 * What the virtual file writes among a block's declarations to say which arm of a `match` each is in.
 *
 * The arms are written one after another, which is all their types need, and a rule that asks which
 * declaration wins needs to know that only one arm is ever there. Each is an element of type `never`,
 * so it asks nothing of the array it stands in. Its own module: the virtual file writes them and a
 * typed rule reads them, and two spellings would be two answers.
 */

/** Before each arm of a block's own `match`. */
export const ARM = "(0 as never),";
/** After the last arm. */
export const ARMS_END = "(1 as never),";
/** Before the values one declaration chooses between. */
export const ANSWERS = "(2 as never),";

/** Which mark an element's text is, if it is one. */
export function markIn(text: string): "arm" | "end" | "answers" | undefined {
  const found = `${text},`;
  return found === ARM ? "arm" : found === ARMS_END ? "end" : found === ANSWERS ? "answers" : undefined;
}
