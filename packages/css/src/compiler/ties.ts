import { boundsStated } from "../runtime/conditions";

/**
 * `@media (min-aspect-ratio: 1/2)`: the rule, the bound and what it is bound by. Not where a `not` or a
 * comma stands before it, since the query then holds outside the bound too.
 */
const ONE_BOUND = /^(@(?:(?!\bnot\b)[^(,])*)\((?:min|max)-[a-z-]+:([^()]+)\)$/i;

/** Units of one thing, which an author can turn into one another. */
const KIN = [/^(?:px|rem|em)$/, /^(?:dppx|dpi|dpcm)$/];

/**
 * What to write instead of two conditions that can both hold and that the sheet cannot order.
 *
 * Where one spelling is the answer it is given: one unit for one size, or a first condition that ends
 * where the second begins. Measured by the rules themselves: what is told here is not reported again.
 */
export function insteadOfATie(name: string, earlier: readonly string[], later: readonly string[]): string {
  const otherwise = `Put \`${name}\` under one condition, or combine them with \`and\`.`;
  if (earlier.length !== 1 || later.length !== 1) return otherwise;
  const first = ONE_BOUND.exec(earlier[0]);
  const second = ONE_BOUND.exec(later[0]);
  const [from] = boundsStated(earlier[0]);
  const [to] = boundsStated(later[0]);
  if (first === null || second === null || from === undefined || to === undefined) return otherwise;
  if (first[1] !== second[1] || from.feature !== to.feature || from.low !== to.low) return otherwise;
  if (from.unit !== to.unit) {
    return KIN.some((units) => units.test(from.unit) && units.test(to.unit)) ? "Write both in one unit." : otherwise;
  }
  const [near, far] = [first[2].trim(), second[2].trim()];
  if (from.low && from.value < to.value) {
    return `End the first where the second begins: \`(${near} <= ${from.feature} < ${far})\`.`;
  }
  if (!from.low && from.value > to.value) {
    return `End the first where the second begins: \`(${far} < ${from.feature} <= ${near})\`.`;
  }
  return otherwise;
}
