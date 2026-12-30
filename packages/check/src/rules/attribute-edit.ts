import ts from "typescript";
import type { TextEdit } from "./rule";

/**
 * The attribute taken away, with the space before it.
 *
 * Nothing is offered beside a spread, which may hold the same name and would then say it in this one's
 * place, where the name is written twice, or where a comment sits before the attribute, inside it, or
 * after it on its line, and would go with it or be left to say it of another.
 */
export function attributeRemoved(opening: ts.JsxOpeningLikeElement, name: string): TextEdit | undefined {
  const { properties } = opening.attributes;
  if (properties.some(ts.isJsxSpreadAttribute)) return undefined;
  const [written, again] = properties.filter(
    (one) => ts.isJsxAttribute(one) && one.name.getText().toLowerCase() === name,
  );
  if (written === undefined || again !== undefined) return undefined;

  const source = opening.getSourceFile().text;
  const from = written.getFullStart();
  const to = written.getEnd();
  if (/\/[/*]/.test(source.slice(from, to)) || ts.getTrailingCommentRanges(source, to)) return undefined;
  // A quoted value may touch the next name, `aria-required="false"name="a"`: the space between stays.
  const text = /[\s/>]/.test(source[to] ?? "") ? "" : " ";
  return { from, to, text, says: `\`${written.getText()}\` → removed` };
}
