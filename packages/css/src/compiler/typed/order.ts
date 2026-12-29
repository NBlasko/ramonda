/**
 * `override-out-of-order` across blocks: the spread is a value, and only a program can follow it to
 * the block it names.
 *
 * A typed rule — see `index.ts` for what separates these from the rules in `rules/`.
 */
import { type Helpers, calls } from "./shared";
import { readersFor } from "./cascade";
import { IMPORTANT, splitOf } from "../split";
import { type TypedFinding } from "./index";
import { nested, selectorOf, standardFormOf, widthSlot } from "../flatten";
import {
  NO_BRANCHES,
  answeredBelow,
  losesBecause,
  losesUnderAState,
  overlap,
  placeWithin,
  sheetPuts,
  standing,
} from "../states";
import { neverTogether } from "../../runtime/conditions";
import ts from "typescript";

/** One declaration a block sets, with the conditions it is under, as the author wrote it. */
interface Setting {
  readonly property: string;
  readonly important: boolean;
  readonly conditions: readonly string[];
  /** The selector it is under, `""` for the element itself. */
  readonly selector: string;
  /** The shorthand a split takes apart, which puts its pieces in a weaker layer — see `layerPathFor`. */
  readonly from?: string;
  /** Whether the value could not be read, so nobody can say whether it splits. */
  readonly unread: boolean;
  /** Which declaration it is, shared by every piece of a split. */
  readonly at: number;
  /** Where it is written, for a report about it. */
  readonly node: ts.Node;
}

/** What a setting the block wrote ITSELF is filed under, so it is never compared with its own kind. */
const OWN = "this block";
const OWN_GROUP = -1;

/**
 * `override-out-of-order` across blocks — a spread, or `mergeClassNames(a, b)`.
 *
 * Inside one block the compiler reports a declaration written to override one above it that the
 * stylesheet will not let win: the sheet emits the stronger condition last, so
 * `@media print { border: none; } border-top-color: blue` keeps print's border wherever both apply,
 * whatever the order says. Across a spread it could not, because `...$(card)` is a VALUE to it — so
 * only the merge saw it, in development, as a console warning with no file, no line and the class's
 * short name. Found by the second trial: twelve such lines scrolled past a build, the check passed,
 * and the author had to guess which of sixteen files they meant.
 *
 * This asks the merge's own question, with the merge's own answer to "stronger" — `widthSlot`, which
 * is also what orders the sheet — and its own boundaries, each measured where the merge's were:
 *
 * - **a rule under a selector is compared with one under the same selector, or under another of the
 *   same weight.** Of two weights the heavier wins in the sheet as in CSS, whatever the conditions —
 *   see `states.ts`. The merge registers no slot for a selector, so this is the only report there is.
 * - **importance decides first**, whatever the conditions, so an important and an ordinary
 *   declaration are never compared.
 * - **a block that sets the property itself, under the same conditions, clears the spread's**, as the
 *   merge does — what is left standing is all that can win.
 * - **a guarded group ends the walk**: where it closes cannot be read from the virtual file, so a
 *   later declaration may be guarded or not, and a rule that guesses reports correct code. The
 *   merge's warning still sees what is left.
 *
 * Reported at the declaration the author wrote last, which is the one that will not win.
 */
export function orderAcrossBlocks(
  checker: ts.TypeChecker,
  file: ts.SourceFile,
  helpers: Helpers | undefined,
  report: (node: ts.Node, finding: Omit<TypedFinding, "file" | "at" | "length">) => void,
): void {
  const { blockOf, valueOf, helper } = readersFor(checker, helpers);
  let declarations = 0;
  /** The selectors whose group was read only as far as a `when`: what it clears below is not known. */
  let cut = new Set<string>();

  /**
   * One block's settings, in order: its spreads first where they stand, its condition groups with
   * their condition and its selector groups with their selector. False when a guarded group ended the walk.
   * `path` stops a cycle of spreads and nothing else.
   */
  const read = (
    elements: readonly ts.Expression[],
    conditions: readonly string[],
    each: (setting: Setting) => void,
    path: Set<ts.Node>,
    selector = "",
  ): boolean => {
    for (const element of elements) {
      const kind = helper(element);
      if (kind === "cond") return false;
      if (kind === "from") {
        const inner = blockOf((element as ts.CallExpression).arguments[0]);
        if (inner === undefined || path.has(inner)) continue;
        path.add(inner);
        const went = read(inner.elements, conditions, each, path, selector);
        path.delete(inner);
        if (!went) return false;
        continue;
      }
      if (!ts.isObjectLiteralExpression(element)) continue;
      for (const property of element.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const written = ts.isStringLiteral(property.name) ? property.name.text : property.name.getText();
        if (written.startsWith("@")) {
          const inner = property.initializer;
          if (
            ts.isArrayLiteralExpression(inner) &&
            !read(inner.elements, [...conditions, written], each, path, selector)
          )
            return false;
          continue;
        }
        if (ts.isArrayLiteralExpression(property.initializer)) {
          const under = nested(selector, selectorOf(written));
          // A `when` inside ends that group's list and no further: what follows the group is read on.
          if (!read(property.initializer.elements, conditions, each, path, under)) cut.add(under);
          continue;
        }
        const value = valueOf(property.initializer);
        const at = declarations++;
        const pieces = value === undefined ? undefined : splitOf(written, value);
        // As the sheet receives it, piece by piece, which is how the compiler compares its own.
        for (const piece of pieces === undefined ? [written] : Object.keys(pieces)) {
          each({
            property: piece,
            important: value !== undefined && IMPORTANT.test(value),
            conditions,
            selector,
            from: pieces === undefined ? undefined : written,
            unread: value === undefined,
            at,
            node: property.name,
          });
        }
      }
    }
    return true;
  };

  const sameConditions = (one: Setting, other: Setting): boolean =>
    one.conditions.join("|") === other.conditions.join("|");

  /** A setting, and which spread, argument or block brought it. */
  type Filed = Setting & { readonly via: string; readonly group: number };

  const loses = (earlier: Setting, later: Setting): boolean => {
    if (earlier.selector !== later.selector) {
      // A value nobody can read is taken as one that splits, the stronger of the two it can be.
      return losesUnderAState(earlier, later.unread ? { ...later, from: later.property } : later);
    }
    if (earlier.important !== later.important || !overlap(earlier.property, later.property)) return false;
    if (!sameConditions(earlier, later)) {
      if (neverTogether(earlier.conditions, later.conditions)) return false;
      return widthSlot(earlier.conditions) > widthSlot(later.conditions);
    }
    // In one place the merge has settled it, but for a prefixed shorthand, whose longhands it does not know.
    return standardFormOf(later.property) !== undefined && placeWithin(earlier) > placeWithin(later);
  };

  /**
   * Every setting against those before it from ANOTHER group — what one group sets among itself is
   * its own block's business — once the merge has cleared what it clears.
   */
  const compare = (all: readonly Filed[], told: (later: Filed, earlier: Filed) => void): void => {
    const left = standing(all, NO_BRANCHES);
    const read = ({ selector }: Setting) => ![...cut].some((one) => selector.includes(one));
    const said = new Set<number>();
    for (const [index, later] of left.entries()) {
      if (said.has(later.at) || !read(later)) continue;
      const earlier = left
        .slice(0, index)
        .find(
          (one) =>
            one.group !== later.group &&
            read(one) &&
            loses(one, later) &&
            !answeredBelow(one, later, left.slice(index + 1), NO_BRANCHES),
        );
      if (earlier === undefined) continue;
      said.add(later.at);
      told(later, earlier);
    }
    cut = new Set();
  };

  const nameOf = (one: Setting): string => one.from ?? one.property;

  const said = (node: ts.Node, later: Setting, earlier: Setting, via: string): void => {
    if (earlier.selector !== later.selector) {
      report(node, {
        rule: "override-out-of-order",
        message:
          `\`${nameOf(later)}\` under \`${later.selector}\` is written to override the ` +
          `\`${nameOf(earlier)}\` that ${via} sets under \`${earlier.selector}\`, and it will not: ` +
          losesBecause(earlier, later),
      });
      return;
    }
    if (sameConditions(earlier, later)) {
      report(node, {
        rule: "override-out-of-order",
        message:
          `\`${nameOf(later)}\` is written to override the \`${nameOf(earlier)}\` that ${via} sets, and it ` +
          `will not: the stylesheet puts ${sheetPuts(earlier, later)}`,
      });
      return;
    }
    report(node, {
      rule: "override-out-of-order",
      message:
        `\`${nameOf(later)}\` is written to override the \`${nameOf(earlier)}\` that ${via} sets under ` +
        `\`${earlier.conditions.join(" ")}\`, and it will not — the stylesheet emits the stronger ` +
        `condition last, so that one wins wherever both apply. Set it under that condition too, or ` +
        `do not take \`${nameOf(earlier)}\` from there.`,
    });
  };

  const visit = (node: ts.Node): void => {
    // A block of THIS file: what its spreads set, against what it writes below them.
    if (helpers !== undefined && calls(node, helpers.block)) {
      const [array] = node.arguments;
      if (ts.isArrayLiteralExpression(array) && array.elements.some((one) => helper(one) === "from")) {
        const all: Filed[] = [];
        const spreads = new Map<number, ts.Expression>();
        const top = new Set<ts.Node>([array]);
        for (const [group, element] of array.elements.entries()) {
          const kind = helper(element);
          if (kind === "cond") break;
          if (kind === "from") {
            const argument = (element as ts.CallExpression).arguments[0];
            const via = `\`...$(${argument.getText().replace(/^\((.*)\)$/s, "$1")})\``;
            const inner = blockOf(argument);
            if (inner === undefined) continue;
            spreads.set(group, argument);
            top.add(inner);
            const went = read(inner.elements, [], (one) => all.push({ ...one, via, group }), top);
            top.delete(inner);
            if (!went) break;
            continue;
          }
          if (!read([element], [], (one) => all.push({ ...one, via: OWN, group: OWN_GROUP }), top)) break;
        }
        const told = new Set<number>();
        compare(all, (later, earlier) => {
          let at: ts.Node | undefined = spreads.get(later.group);
          if (at !== undefined) {
            if (told.has(later.group)) return;
            told.add(later.group);
            // At the name itself: the parentheses around it are the virtual file's, and a place in
            // them maps to nowhere in the author's text.
            while (ts.isParenthesizedExpression(at)) at = at.expression;
          }
          said(at ?? later.node, later, earlier, earlier.via);
        });
      }
    }
    // And a merge at a call site, argument by argument, told at the argument.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      let symbol = checker.getSymbolAtLocation(node.expression);
      if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const origin = symbol?.declarations?.[0]?.getSourceFile().fileName ?? "";
      if (symbol?.name === "mergeClassNames" && /[\\/](@ramonda[\\/]css|packages[\\/]css)[\\/]/.test(origin)) {
        const all: Filed[] = [];
        for (const [group, argument] of node.arguments.entries()) {
          const block = blockOf(argument);
          if (block === undefined) continue;
          const via = `\`${argument.getText()}\``;
          read(block.elements, [], (one) => all.push({ ...one, via, group }), new Set([block]));
        }
        const told = new Set<number>();
        compare(all, (later, earlier) => {
          if (told.has(later.group)) return;
          told.add(later.group);
          said(node.arguments[later.group], later, earlier, earlier.via);
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}
