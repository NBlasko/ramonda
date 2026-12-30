import type ts from "typescript";
import type { TextEdit } from "./rule";

/**
 * Takes one decorator away, with the space after it, so what follows moves into its place.
 *
 * The space and nothing else: a comment beside the decorator stays. Written against the word before it,
 * `@state@persist n`, the space stays too, since it is all that holds `@state` and `n` apart.
 */
export function withoutDecorator(decorator: ts.Decorator, says: string): TextEdit {
  const text = decorator.getSourceFile().text;
  const from = decorator.getStart();
  let to = decorator.getEnd();
  if (from === 0 || /\s/.test(text[from - 1])) while (/\s/.test(text[to] ?? "")) to += 1;
  return { from, to, text: "", says };
}
