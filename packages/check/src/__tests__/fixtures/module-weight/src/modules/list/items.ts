/**
 * The language's lib and the DOM's, as a project's own type check reads them. `ramonda-check` reads
 * a narrower lib for its rules, so a weight taken from ITS program would be lighter here than `tsc`.
 */
export const texts = (): string[] => [...document.querySelectorAll("li")].map((item) => item.textContent ?? "");
export const byLength = (words: string[]): Map<number, string[]> =>
  words.reduce((found, word) => found.set(word.length, [...(found.get(word.length) ?? []), word]), new Map());
