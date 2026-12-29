/**
 * What the virtual file writes among a block's declarations to say which arm of a choice each is in.
 *
 * The arms of a `match` and the branches of a `when` are written one after another, which is all their
 * types need, and a rule that asks which declaration wins needs to know that only one is ever there.
 * Each mark is an element of type `never`, so it asks nothing of the array it stands in. Its own module:
 * the virtual file writes them and a typed rule reads them, and two spellings would be two answers.
 */

/** Before each arm of a block's own `match`. */
export const ARM = "(0 as never),";
/** After the last arm. */
export const ARMS_END = "(1 as never),";
/** Before the values one declaration chooses between. */
export const ANSWERS = "(2 as never),";

/** Before the declarations of a `when`, an `else when` and an `else`, and after each of them. */
export const WHEN = "(3 as never),";
export const ELSE_WHEN = "(4 as never),";
export const ELSE = "(5 as never),";
export const BRANCH_END = "(6 as never),";

const MARKS = {
  [ARM]: "arm",
  [ARMS_END]: "end",
  [ANSWERS]: "answers",
  [WHEN]: "when",
  [ELSE_WHEN]: "else when",
  [ELSE]: "else",
  [BRANCH_END]: "branch end",
} as const;

/** Which mark an element's text is, if it is one. */
export function markIn(text: string): (typeof MARKS)[keyof typeof MARKS] | undefined {
  return MARKS[`${text},` as keyof typeof MARKS];
}
