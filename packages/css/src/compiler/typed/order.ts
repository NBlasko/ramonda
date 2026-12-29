/**
 * `override-out-of-order` across blocks: the spread is a value, and only a program can follow it to
 * the block it names.
 *
 * A typed rule — see `index.ts` for what separates these from the rules in `rules/`.
 */
import { type Helpers, calls } from "./shared";
import { readersFor } from "./cascade";
import { IMPORTANT, splitOf } from "../split";
import { SHORTHANDS } from "../keywords.generated";
import { type TypedFinding } from "./index";
import { nested, selectorOf, standardFormOf, widthSlot } from "../flatten";
import { clears, losesBecause, losesUnderAState, placeWithin, setAgain, sheetPuts } from "../states";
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
  /** Where it is written, for a report about it. */
  readonly node: ts.Node;
}

/** What a setting the block wrote ITSELF is filed under, so it is never compared with its own kind. */
const OWN = "this block";
const OWN_GROUP = -1;

/** Every property a declaration sets: itself, and every longhand when it is a shorthand. */
const setsOf = (written: string): readonly string[] => {
  // By its standard form: a prefixed name sets what that one does, and the tables list no prefixed one.
  const property = standardFormOf(written) ?? written;
  return [property, ...(SHORTHANDS[property] ?? [])];
};

/** Whether two declarations set any one property in common — what the merge's warning groups by. */
const touch = (one: string, other: string): boolean => {
  if (one === other) return true;
  const sets = new Set(setsOf(one));
  return setsOf(other).some((each) => sets.has(each));
};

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
          read(property.initializer.elements, conditions, each, path, under);
          continue;
        }
        const value = valueOf(property.initializer);
        each({
          property: written,
          important: value !== undefined && IMPORTANT.test(value),
          conditions,
          selector,
          from: value !== undefined && splitOf(written, value) !== undefined ? written : undefined,
          node: property.name,
        });
      }
    }
    return true;
  };

  const sameConditions = (one: Setting, other: Setting): boolean =>
    one.conditions.join("|") === other.conditions.join("|");

  /** A setting, and which spread, argument or block brought it. */
  type Filed = Setting & { readonly via: string; readonly group: number };

  const loses = (earlier: Setting, later: Setting): boolean => {
    if (earlier.selector !== later.selector) return losesUnderAState(earlier, later);
    if (earlier.important !== later.important || !touch(earlier.property, later.property)) return false;
    if (!sameConditions(earlier, later)) {
      return widthSlot(earlier.conditions) > widthSlot(later.conditions);
    }
    // In one place the merge has settled it, but for a prefixed shorthand, whose longhands it does not know.
    return standardFormOf(later.property) !== undefined && placeWithin(earlier) > placeWithin(later);
  };

  /**
   * Every setting against those before it from ANOTHER group — what one group sets among itself is
   * its own block's business — of which the merge has cleared none, and which nothing below sets again.
   */
  const compare = (all: readonly Filed[], told: (later: Filed, earlier: Filed) => void): void => {
    let standing: Filed[] = [];
    for (const [index, later] of all.entries()) {
      const below = all.slice(index + 1);
      // One the merge takes off below overrides nothing.
      const stays = !below.some((one) => clears(one, later));
      const earlier = !stays
        ? undefined
        : standing.find(
            (one) =>
              one.group !== later.group &&
              loses(one, later) &&
              !below.some((again) => clears(again, one) || setAgain(one, later, again)),
          );
      if (earlier !== undefined) told(later, earlier);
      standing = standing.filter((one) => !clears(later, one));
      standing.push(later);
    }
  };

  const said = (node: ts.Node, later: Setting, earlier: Setting, via: string): void => {
    if (earlier.selector !== later.selector) {
      report(node, {
        rule: "override-out-of-order",
        message:
          `\`${later.property}\` under \`${later.selector}\` is written to override the ` +
          `\`${earlier.property}\` that ${via} sets under \`${earlier.selector}\`, and it will not: ` +
          losesBecause(earlier, later),
      });
      return;
    }
    if (sameConditions(earlier, later)) {
      report(node, {
        rule: "override-out-of-order",
        message:
          `\`${later.property}\` is written to override the \`${earlier.property}\` that ${via} sets, and it ` +
          `will not: the stylesheet puts ${sheetPuts(earlier, later)}`,
      });
      return;
    }
    report(node, {
      rule: "override-out-of-order",
      message:
        `\`${later.property}\` is written to override the \`${earlier.property}\` that ${via} sets under ` +
        `\`${earlier.conditions.join(" ")}\`, and it will not — the stylesheet emits the stronger ` +
        `condition last, so that one wins wherever both apply. Set it under that condition too, or ` +
        `do not take \`${earlier.property}\` from there.`,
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
