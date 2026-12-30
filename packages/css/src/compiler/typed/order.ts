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
import { exclusive, inOrder, nested, selectorOf, standardFormOf } from "../flatten";
import {
  branchesOf,
  answeredBelow,
  saysTheSame,
  Told,
  clearedBeside,
  losesBecause,
  losesUnderAState,
  overlap,
  placeInOne,
  placeWithin,
  sheetPuts,
  settledTogether,
  inOnePlace,
  isWhole,
  wholeClashes,
  wholesClashBecause,
  type Branches,
  standing,
} from "../states";
import { canonicalValue, collapse } from "../normalise";
import { neverTogether } from "../../runtime/conditions";
import { SHORTHANDS } from "../keywords.generated";
import { markIn } from "../marks";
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
  /** Which answer of a choice it is. */
  readonly answer?: number;
  /** Whether the value could not be read, so nobody can say whether it splits. */
  readonly unread: boolean;
  /** The property and its value, when the value could be read. */
  readonly canonical?: string;
  /** Which declaration it is, shared by every piece of a split. */
  readonly at: number;
  /** Where it is written, for a report about it. */
  readonly node: ts.Node;
}

/** One level of choices in a list, as its marks are read: see `marks.ts`. */
interface Level {
  readonly around: ReadonlyMap<number, number>;
  readonly kind: "list" | "branch" | "arm";
  guard: number;
  branch: number;
  choice: number;
  arm: number;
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
 * - **only one branch of a choice is there**, and the virtual file marks each, a `when` as well as a
 *   `match` — see `marks.ts`.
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
  /** The arm of a `match` or a `when` each declaration is in, and how many values it chooses between. */
  let taken = new Map<number, ReadonlyMap<number, number>>();
  let answers = new Map<number, number>();
  /** The arms of each choice one of which is always taken: a `match`, or a `when` with an `else`. */
  const arms = new Map<number, number>();
  let choices = 0;

  /**
   * One block's settings, in order: its spreads first where they stand, its condition groups with
   * their condition and its selector groups with their selector.
   * `path` stops a cycle of spreads and nothing else. `spread` is told of each one this list holds.
   */
  const read = (
    elements: readonly ts.Expression[],
    conditions: readonly string[],
    each: (setting: Setting) => void,
    path: Set<ts.Node>,
    selector = "",
    around: ReadonlyMap<number, number> = new Map(),
    spread?: (argument: ts.Expression | undefined) => void,
  ): void => {
    let under = around;
    /** The choices the list is inside, each with what stands around it, and the last `when` and `match` met there. */
    const levels: Level[] = [{ around, kind: "list", guard: 0, branch: 0, choice: 0, arm: 0 }];
    const enter = (kind: Level["kind"], choice: number, arm: number): void => {
      under = new Map(under).set(choice, arm);
      levels.push({ around: under, kind, guard: 0, branch: 0, choice: 0, arm: 0 });
    };
    const leave = (): void => {
      levels.pop();
      under = levels[levels.length - 1].around;
    };
    /** The declaration every value of a choice belongs to, while its values are read. */
    let shared: number | undefined;
    for (const element of elements) {
      const mark = ts.isParenthesizedExpression(element) ? markIn(element.getText()) : undefined;
      if (mark !== undefined) {
        if (mark === "when" || mark === "else when" || mark === "else") {
          const level = levels[levels.length - 1];
          if (mark === "when") {
            level.guard = ++choices;
            level.branch = 0;
          }
          enter("branch", level.guard, ++level.branch);
          if (mark === "else") arms.set(level.guard, level.branch);
        } else if (mark === "branch end") leave();
        else if (mark === "arm") {
          // The one before it ends where the next begins. A `match` is not written inside an arm.
          const next = levels[levels.length - 1].kind === "arm";
          if (next) leave();
          const level = levels[levels.length - 1];
          if (!next) {
            level.choice = ++choices;
            level.arm = 0;
          }
          enter("arm", level.choice, ++level.arm);
          arms.set(level.choice, level.arm);
        } else if (mark === "answers") {
          shared = declarations++;
          taken.set(shared, under);
          // Counted below: a value the build refuses is not written, and then not every answer is known.
          answers.set(shared, 0);
        } else if (shared !== undefined) shared = undefined;
        // A `match` with no arms has an end and nothing that began.
        else if (levels[levels.length - 1].kind === "arm") leave();
        continue;
      }
      const kind = helper(element);
      if (kind === "from") {
        const argument = (element as ts.CallExpression).arguments[0];
        const inner = blockOf(argument);
        if (inner === undefined || path.has(inner)) continue;
        path.add(inner);
        spread?.(argument);
        read(inner.elements, conditions, each, path, selector, under);
        spread?.(undefined);
        path.delete(inner);
        continue;
      }
      if (!ts.isObjectLiteralExpression(element)) continue;
      for (const property of element.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const written = ts.isStringLiteral(property.name) ? property.name.text : property.name.getText();
        if (written.startsWith("@")) {
          const inner = property.initializer;
          if (ts.isArrayLiteralExpression(inner)) {
            read(inner.elements, [...conditions, collapse(written)], each, path, selector, under);
          }
          continue;
        }
        if (ts.isArrayLiteralExpression(property.initializer)) {
          const within = nested(selector, selectorOf(written));
          read(property.initializer.elements, conditions, each, path, within, under);
          continue;
        }
        const text = valueOf(property.initializer);
        const value = text === undefined ? undefined : canonicalValue(written, collapse(text));
        const at = shared ?? declarations++;
        const answer = shared === undefined ? undefined : (answers.get(at) ?? 0);
        if (shared === undefined) taken.set(at, under);
        else answers.set(at, (answers.get(at) ?? 0) + 1);
        const pieces = value === undefined ? undefined : splitOf(written, value);
        // As the sheet receives it, piece by piece, which is how the compiler compares its own.
        for (const piece of pieces === undefined ? [written] : Object.keys(pieces)) {
          each({
            property: piece,
            important: value !== undefined && IMPORTANT.test(value),
            conditions: inOrder(conditions),
            selector,
            from: pieces === undefined ? undefined : written,
            unread: value === undefined,
            // A `$` path reads as one name whatever it is, so the author's own text says which.
            canonical:
              value === undefined
                ? undefined
                : `${piece}:${value.includes("var(") && !ts.isStringLiteralLike(property.initializer) ? property.initializer.getText() : (pieces?.[piece] ?? value)}`,
            at,
            answer,
            node: property.name,
          });
        }
      }
    }
  };

  const sameConditions = (one: Setting, other: Setting): boolean =>
    one.conditions.join("|") === other.conditions.join("|");

  /** A setting, and which spread, argument or block brought it. */
  type Filed = Setting & { readonly via: string; readonly group: number };

  const nameOf = (one: Setting): string => one.from ?? one.property;

  /** A shorthand whose value nobody can read is taken as one that splits, the stronger of the two it can be. */
  const asStrong = (one: Setting): Setting =>
    one.unread && SHORTHANDS[one.property] !== undefined ? { ...one, from: one.property } : one;

  const loses = (earlier: Setting, later: Setting): boolean => {
    if (earlier.selector !== later.selector) {
      return losesUnderAState(earlier, asStrong(later));
    }
    if (earlier.important !== later.important || !overlap(earlier.property, later.property)) return false;
    if (!sameConditions(earlier, later)) {
      if (neverTogether(earlier.conditions, later.conditions)) return false;
      if (saysTheSame(earlier, later)) return false;
      const [above, below] = [placeWithin(earlier), placeWithin(asStrong(later))];
      if (above !== below) return above > below;
      // Two values of one feature are let be, unless even one file alone puts them the other way round.
      return !exclusive(earlier.conditions, later.conditions) || placeInOne(earlier) > placeInOne(asStrong(later));
    }
    // In one place the merge has settled it, but for a prefixed shorthand, whose longhands it does not know.
    return standardFormOf(later.property) !== undefined && placeInOne(earlier) > placeInOne(later);
  };

  /**
   * Every setting against those before it from ANOTHER group — what one group sets among itself is
   * its own block's business — once the merge has cleared what it clears.
   */
  const compare = (
    all: readonly Filed[],
    told: (later: Filed, earlier: Filed, left: readonly Filed[], branches: Branches) => void,
  ): void => {
    const branches = branchesOf(
      taken,
      (at) => answers.get(at) ?? 1,
      (choice) => arms.get(choice),
    );
    const left = standing(all, branches);
    const said = new Set<number>();
    const pairs = new Told(branches);
    for (const [index, later] of left.entries()) {
      if (said.has(later.at)) continue;
      const earlier = left
        .slice(0, index)
        .find(
          (one) =>
            one.group !== later.group &&
            !branches.apart(one.at, later.at) &&
            !(one.selector !== later.selector && pairs.has(one, later)) &&
            loses(one, later) &&
            !clearedBeside(one, later, left, branches) &&
            !answeredBelow(one, later, left.slice(index + 1), branches) &&
            !settledTogether(one, later, left, branches),
        );
      if (earlier === undefined) continue;
      said.add(later.at);
      pairs.add(earlier, later);
      told(later, earlier, left, branches);
    }
    // A fault of its own, and told beside the other: an ignore on one must not hide it.
    const clashing = new Set<number>();
    for (const [earlier, later] of wholeClashes(left, branches)) {
      if (earlier.group === later.group || clashing.has(later.at)) continue;
      // A value nobody read may be one that splits, and pieces are stronger than a whole one.
      if (earlier.unread || later.unread) continue;
      clashing.add(later.at);
      told(later, earlier, left, branches);
    }
    taken = new Map();
    answers = new Map();
  };

  const clash = (later: Filed, earlier: Filed): boolean =>
    isWhole(earlier) && isWhole(later) && inOnePlace(earlier, later);

  /** One word per spread or argument, and per rule. */
  const once = (): ((later: Filed, earlier: Filed) => boolean) => {
    const told = new Set<string>();
    return (later, earlier) => {
      const key = `${later.group}|${clash(later, earlier)}`;
      if (told.has(key)) return false;
      told.add(key);
      return true;
    };
  };

  const said = (node: ts.Node, later: Filed, earlier: Filed, left: readonly Filed[], branches: Branches): void => {
    const { via } = earlier;
    if (clash(later, earlier)) {
      report(node, {
        rule: "narrower-after-a-whole-shorthand",
        message: wholesClashBecause(earlier.property, later.property),
      });
      return;
    }
    if (earlier.selector !== later.selector) {
      report(node, {
        rule: "override-out-of-order",
        message:
          `\`${nameOf(later)}\` under \`${later.selector}\` is written to override the ` +
          `\`${nameOf(earlier)}\` that ${via} sets under \`${earlier.selector}\`, and it ` +
          losesBecause(earlier, later, left, branches, false),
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
    if (placeWithin(earlier) === placeWithin(asStrong(later))) {
      report(node, {
        rule: "override-out-of-order",
        message:
          `\`${nameOf(later)}\` under \`${later.conditions.join(" ")}\` is written to override the ` +
          `\`${nameOf(earlier)}\` that ${via} sets under \`${earlier.conditions.join(" ")}\`, and it may not: ` +
          `both can hold at once, and the stylesheet has one position for each rule, so whichever the build ` +
          `reads first would win. Put \`${nameOf(later)}\` under one condition, or combine them with \`and\`.`,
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
        /** Each spread, by the group its settings are filed under. */
        const spreads: ts.Expression[] = [];
        let from: ts.Expression | undefined;
        read(
          array.elements,
          [],
          (one) =>
            all.push(
              from === undefined
                ? { ...one, via: OWN, group: OWN_GROUP }
                : {
                    ...one,
                    via: `\`...$(${from.getText().replace(/^\((.*)\)$/s, "$1")})\``,
                    group: spreads.length - 1,
                  },
            ),
          new Set<ts.Node>([array]),
          "",
          new Map(),
          (argument) => {
            from = argument;
            if (argument !== undefined) spreads.push(argument);
          },
        );
        const first = once();
        compare(all, (later, earlier, left, branches) => {
          let at: ts.Node | undefined = spreads[later.group];
          if (at !== undefined) {
            if (!first(later, earlier)) return;
            // At the name itself: the parentheses around it are the virtual file's, and a place in
            // them maps to nowhere in the author's text.
            while (ts.isParenthesizedExpression(at)) at = at.expression;
          }
          said(at ?? later.node, later, earlier, left, branches);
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
        const first = once();
        compare(all, (later, earlier, left, branches) => {
          if (!first(later, earlier)) return;
          said(node.arguments[later.group], later, earlier, left, branches);
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}
