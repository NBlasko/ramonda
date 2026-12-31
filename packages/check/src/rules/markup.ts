import ts from "typescript";
import type { NodeMarkup, PropTest, SometimesGiven, SometimesShown } from "../graph";
import { isTopLevelVariable } from "../installed";
import { argumentsOf, isStatic, isThisUse, memberName, thisMemberWritten, writesUnder } from "../syntax";
import { coreElementTag } from "./coreElements";
import { isNothing, openingOf, tagOf } from "./element";
import { classNamed, isChildren, isOwnProps } from "./first-render";
import { leaves } from "./guard-walk";
import { NOT_INSIDE_ITSELF, enclosingElement } from "./html";
import { unwrap } from "./follow-value";
import { propsCallbackOf } from "./props-callback";
import { heritage } from "./render-reach";
import type { JsxElementLike, Resolver } from "./rule";
import { leavesSomewhere } from "./own-data";
import { countStep } from "./steps";
import { ALWAYS, UNSAID, type When, conditionsIn, join, mayMeet, mayPass, mayShow, ofProps, or } from "./when";

/**
 * What a component's markup is to the markup around it: the tags it surely gives, and the ones its children stand
 * in. HTML allows an element by where it stands, and a component adds nothing of its own to the page, so
 * `<a><NavLink /></a>` is a link in a link though neither file shows two.
 *
 * ## What is sure
 *
 * A tag every way through the render gives. `if (this.open) return <tr className="open" />; return <tr />` gives a
 * `<tr>`, and `href ? <a /> : <button />` gives neither, as the app may never ask for the link.
 *
 * A render that gives a `<tr>` or nothing gives a `<tr>`: wherever a row may not stand it is wrong each time it
 * shows. That holds for the whole of what is given and not for a part of it.
 *
 * ## What is given sometimes
 *
 * `href ? <a /> : <button />`, a part beside other markup, a row of a list: each is written down with what has to hold
 * of the props for it to show, and the tag that names the component says whether it does. See `when.ts`.
 *
 * Where the children stand is another question, and a branch does not matter to it: shown, they are there. It is
 * answered when every mention of them in the class was met on the way, and of each method, getter and constant that
 * shows them, and all of them stand in the same tags. Whatever else may hand them on leaves it unanswered.
 *
 * ## What it does not follow
 *
 * Markup handed over in a prop, what a function outside the class answers, a `let`, an array filled after it is made,
 * and children passed on in a spread, to a hook, or with the component itself. Each is a miss and not a wrong report. What a package's component gives of another package is written
 * into its graph as it was when it was built.
 */
export type ReadMarkup = (tag: ts.JsxTagNameExpression) => NodeMarkup | undefined;

/** The tags one piece of markup surely gives. */
interface Given {
  outermost: ReadonlySet<string>;
  /** Those anywhere in it that may not stand in one of their own kind. */
  inside: ReadonlySet<string>;
  /** It may also give nothing at all. */
  mayBeNothing: boolean;
}

/** Something is given, and what is not known. */
const UNKNOWN: Given = { outermost: new Set(), inside: new Set(), mayBeNothing: false };
/** `null`, `false`, and a render that returns nothing. */
const NOTHING: Given = { ...UNKNOWN, mayBeNothing: true };

/** What may be read off an array and does not change it. */
const ONLY_READS: ReadonlySet<string> = new Set(["length", "map", "at", "some", "every", "includes"]);

/** Everything given side by side. */
function both(all: readonly Given[]): Given {
  const parts = all.filter((one) => one !== NOTHING);
  const [only] = parts;
  if (only === undefined) return NOTHING;
  if (parts.length === 1) return only;
  return {
    outermost: new Set(parts.flatMap((one) => (one.mayBeNothing ? [] : [...one.outermost]))),
    inside: new Set(parts.flatMap((one) => [...one.inside])),
    mayBeNothing: parts.every((one) => one.mayBeNothing),
  };
}

/** What is given whichever of these it comes to. */
function either(all: readonly Given[]): Given {
  const [first, ...rest] = all.filter((one) => one !== NOTHING);
  if (first === undefined) return NOTHING;
  const mayBeNothing = all.some((one) => one.mayBeNothing);
  const inAll = (of: "outermost" | "inside"): Set<string> =>
    new Set([...first[of]].filter((tag) => rest.every((one) => one[of].has(tag))));
  return { outermost: inAll("outermost"), inside: all.includes(NOTHING) ? new Set() : inAll("inside"), mayBeNothing };
}

/** Far more than a ring needs, so that a mistake here is a miss and not a run that never ends. */
const MOST_READINGS = 20;

/** How much is written down of one component: far more than one gives, and an end to what a mistake may add. */
const MOST_NOTES = 64;

/** One way a piece of markup may come to stand, and when. */
interface Way {
  tags: readonly string[];
  when: readonly PropTest[];
}

/**
 * What the rules ask of a place: the tag straight around, and those further out that may not hold one of their own
 * kind. Two components that show each other put their children ever deeper, and this is where that ends.
 */
function asAPlace(tags: readonly string[]): readonly string[] {
  const further = new Set(tags.slice(0, -1).filter((tag) => NOT_INSIDE_ITSELF.has(tag)));
  return [...[...further].sort(), ...tags.slice(-1)];
}

function hasABreak(node: ts.Node): boolean {
  if (ts.isFunctionLike(node)) return false;
  return ts.isBreakStatement(node) || ts.forEachChild(node, (child) => hasABreak(child) || undefined) === true;
}

/** Each once, sorted, and nothing under a condition that is there without one. */
function distinct<One extends { when?: PropTest[] }>(all: readonly One[]): One[] {
  const free = new Set(all.filter((one) => one.when === undefined).map((one) => JSON.stringify(one)));
  const written = new Map<string, One>();
  for (const one of all) {
    const { when, ...rest } = one;
    if (when === undefined || !free.has(JSON.stringify(rest))) written.set(JSON.stringify(one), one);
  }
  return [...written]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .slice(0, MOST_NOTES)
    .map(([, one]) => one);
}

/** Everything a component gives, with the conditions: what it surely gives has none. */
function givenBy(markup: NodeMarkup | undefined): readonly SometimesGiven[] {
  if (markup === undefined) return [];
  // One that may give nothing says under `sometimes` when it does not, as far as that is known.
  const outermost = markup.mayBeNothing === true ? [] : (markup.outermost ?? []);
  return [
    ...outermost.map((tag) => ({ tag })),
    ...(markup.inside ?? []).map((tag) => ({ tag, inside: true })),
    ...(markup.sometimes ?? []),
  ];
}

/** Reads each class once a run, and one in a ring a few times. */
export function markupReader(resolve: Resolver): {
  ofTag: ReadMarkup;
  ofClass(cls: ts.ClassDeclaration): NodeMarkup | undefined;
} {
  const known = new Map<ts.ClassDeclaration, NodeMarkup | undefined>();
  /** What the last reading said of each class met since the outermost one was asked for. */
  let said = new Map<ts.ClassDeclaration, NodeMarkup | undefined>();
  /** Those met in this reading. */
  let met = new Set<ts.ClassDeclaration>();
  let isAsked = false;
  let isInARing = false;

  const ofTag: ReadMarkup = (tag) => {
    const element = coreElementTag(tag, resolve);
    if (element !== undefined) return { outermost: [element], around: [element] };
    const written = resolve.installed(tag)?.node.markup;
    if (written !== undefined) return written;
    const cls = classNamed(tag, resolve);
    return cls === undefined ? undefined : ofClass(cls);
  };

  /**
   * Components may show each other, a menu its items and an item its menu, and then neither can be read first. The
   * ring is read again with what the last reading said, until it says the same: each reading only adds tags, so it
   * ends, and in the same place whichever class was asked for.
   */
  const ofClass = (cls: ts.ClassDeclaration): NodeMarkup | undefined => {
    if (known.has(cls)) return known.get(cls);
    if (isAsked) return readOnce(cls);
    isAsked = true;
    said = new Map();
    for (let reading = 0; reading < MOST_READINGS; reading++) {
      const before = JSON.stringify([...said.values()]);
      met = new Set();
      isInARing = false;
      readOnce(cls);
      if (!isInARing || JSON.stringify([...said.values()]) === before) break;
    }
    for (const one of met) known.set(one, said.get(one));
    isAsked = false;
    return known.get(cls);
  };

  const readOnce = (cls: ts.ClassDeclaration): NodeMarkup | undefined => {
    if (met.has(cls)) {
      isInARing = true;
      return said.get(cls);
    }
    met.add(cls);
    const markup = read(cls);
    said.set(cls, markup);
    return markup;
  };

  function read(cls: ts.ClassDeclaration): NodeMarkup | undefined {
    const chain = [cls, ...heritage(cls, resolve)];
    /** The member of this name that `is` fits, on the class or the nearest it extends. */
    const memberCalled = <Kind extends ts.ClassElement>(
      name: string,
      is: (member: ts.ClassElement) => member is Kind,
    ): Kind | undefined => {
      for (const one of chain) {
        const named = one.members.filter((member) => memberName(member) === name && !isStatic(member));
        if (named.length > 0) return named.find(is);
      }
      return undefined;
    };
    /** The members the class writes itself, among them a function put in a field after the one it was made with. */
    let written: Set<string | undefined> | undefined;
    const isWritten = (name: string): boolean => {
      if (written === undefined) {
        const names = new Set<string | undefined>();
        for (const one of chain) {
          writesUnder(one, false, (target) => {
            const isPrivate = ts.isPropertyAccessExpression(target) && ts.isPrivateIdentifier(target.name);
            names.add(isPrivate ? target.name.text : thisMemberWritten(target));
          });
        }
        written = names;
      }
      return written.has(name);
    };
    const methodCalled = (name: string): ts.Node | undefined => {
      return isWritten(name) ? undefined : functionOf(memberCalled(name, isCallable));
    };

    /** What `this.name` reads, when it is a method or a getter that is seen. */
    const memberRead = (node: ts.PropertyAccessExpression): ts.Node | undefined =>
      node.expression.kind === ts.SyntaxKind.ThisKeyword
        ? (methodCalled(node.name.text) ?? memberCalled(node.name.text, ts.isGetAccessorDeclaration))
        : undefined;

    /** Every place in the class that reads one of these. */
    const readsOf = (wanted: ReadonlySet<ts.Node>): ts.Node[] => {
      const names = new Set([...wanted].flatMap((one) => (ts.isVariableDeclaration(one) ? [one.name.getText()] : [])));
      const found: ts.Node[] = [];
      const look = (node: ts.Node): void => {
        const isAName = "name" in node.parent && node.parent.name === node;
        const read = ts.isPropertyAccessExpression(node)
          ? memberRead(node)
          : ts.isIdentifier(node) && !isAName
            ? resolve(node)?.declarations?.[0]
            : undefined;
        if (read !== undefined && wanted.has(read)) found.push(node);
        // `{ inner }` hands on what `inner` holds, and the name in it is the member's and not the constant's.
        const isShort = ts.isShorthandPropertyAssignment(node) && names.has(node.name.text);
        if (isShort) found.push(node);
        if (ts.isPropertyAccessExpression(node)) look(node.expression);
        else ts.forEachChild(node, look);
      };
      for (const one of chain) look(one);
      return found;
    };

    /** `this` itself, but where a member of it is read and where core's `forwarded` takes it. */
    const isHandedOver = (node: ts.Node): boolean => {
      if (node.kind !== ts.SyntaxKind.ThisKeyword) return false;
      const parent = node.parent;
      const isForwarded = ts.isCallExpression(parent) && resolve.coreName(parent.expression) === "forwarded";
      return !ts.isPropertyAccessExpression(parent) && !isForwarded;
    };

    /** A member no class here has: one of an installed base, which may show the children. */
    const isWithoutSource = (name: string): boolean =>
      name !== "props" && !chain.some((one) => one.members.some((member) => memberName(member) === name));

    /**
     * Whether what a render runs may show the children where nothing here can look: it hands the component itself to
     * a function, or reads what a class it extends has and no source is there to read.
     */
    const mayBeShownUnseen = (render: ts.Node): boolean => {
      const run = new Set([render]);
      const isUnseen = (node: ts.Node): boolean => {
        if (node.kind === ts.SyntaxKind.SuperKeyword) return true;
        if (isHandedOver(node)) return true;
        if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) {
          const read = memberRead(node);
          if (read !== undefined) run.add(read);
          return isWithoutSource(node.name.text);
        }
        return ts.forEachChild(node, (child) => isUnseen(child) || undefined) === true;
      };
      for (const one of run) if (isUnseen(one)) return true;
      // `sheet = openSheet(this)`, `this.use(Portal, () => ({ children: sheetOf(this) }))`.
      const handsOver = (node: ts.Node): boolean =>
        isHandedOver(node) || ts.forEachChild(node, (child) => handsOver(child) || undefined) === true;
      const fields = chain.flatMap((one) => one.members.filter(ts.isPropertyDeclaration));
      return fields.some((one) => one.initializer !== undefined && !isStatic(one) && handsOver(one.initializer));
    };

    /**
     * Whether a hook is handed the children by the component its props callback is given:
     * `this.use(Portal, (self) => ({ children: self.props.children, target }))`. Every use of that parameter has to be
     * one that reads something else.
     */
    const isGivenToAHook = (): boolean => {
      const readsElse = (node: ts.Identifier): boolean => {
        const read = node.parent;
        if (!ts.isPropertyAccessExpression(read) || read.expression !== node) return false;
        if (read.name.text !== "props") {
          const { text } = read.name;
          const member = methodCalled(text) ?? memberCalled(text, ts.isGetAccessorDeclaration);
          return !isWithoutSource(text) && (member === undefined || !carriers.has(member));
        }
        return ts.isPropertyAccessExpression(read.parent) && read.parent.name.text !== "children";
      };
      const look = (node: ts.Node): boolean => {
        if (ts.isCallExpression(node) && isThisUse(node)) {
          const written = node.arguments[1];
          const readsUnseen = (at: ts.Node): boolean =>
            ts.isPropertyAccessExpression(at) && at.expression.kind === ts.SyntaxKind.ThisKeyword
              ? isWithoutSource(at.name.text)
              : ts.forEachChild(at, (child) => readsUnseen(child) || undefined) === true;
          if (written !== undefined && readsUnseen(written)) return true;
          const callback = propsCallbackOf(written, cls, resolve);
          // One this cannot read may hand on anything. An object written here hands on what it says.
          if (callback === undefined && written !== undefined && !ts.isObjectLiteralExpression(unwrap(written))) {
            return true;
          }
          const self = callback && argumentsOf(callback)[0];
          if (self !== undefined) {
            const hands = (at: ts.Node): boolean =>
              ts.isIdentifier(at) && resolve(at)?.declarations?.[0] === self
                ? !readsElse(at)
                : ts.forEachChild(at, (child) => hands(child) || undefined) === true;
            if (!ts.isIdentifier(self.name) || callback?.body === undefined || hands(callback.body)) return true;
          }
        }
        return ts.forEachChild(node, (child) => look(child) || undefined) === true;
      };
      return chain.some(look);
    };

    const met = new Set<ts.Node>();
    /** Each place the children were met in: the tags around them, or `undefined` for one inside what is not known. */
    const places: (readonly string[] | undefined)[] = [];
    const open = new Set<ts.Node>();
    /** The methods, getters and constants that show the children, and each place one was read on the way. */
    const carriers = new Set<ts.Node>();
    const followed = new Set<ts.Node>();
    /** Those that were met again while they were read, and may show more of the same deeper. */
    const cut = new Set<ts.Node>();

    /** Where a piece of markup stands in the render: the tags surely around it, and each way it may come to stand. */
    interface Above {
      tags: readonly string[] | undefined;
      ways: readonly Way[];
    }

    /** The list each row callback's parameter comes from. */
    const rows = new Map<ts.Node, ts.Expression>();
    const conditions = conditionsIn(cls, resolve, rows);
    const sometimes: SometimesGiven[] = [];
    const shows: SometimesShown[] = [];

    const note = (tag: string, above: Above, when: When, isDeeper: boolean): void => {
      for (const way of above.ways) {
        const isInside = isDeeper || way.tags.length > 0;
        const all = join(way.when, when);
        if (typeof all === "string" || (isInside && !NOT_INSIDE_ITSELF.has(tag))) continue;
        const asked = ofProps(all);
        sometimes.push({ tag, ...(isInside ? { inside: true } : {}), ...(asked.length > 0 ? { when: asked } : {}) });
      }
    };

    /** What a function answers, unless it is being read already. */
    const answered = (fn: ts.Node | undefined, above: Above, when: When): Given => {
      if (fn === undefined) return UNKNOWN;
      if (open.has(fn)) {
        cut.add(fn);
        return UNKNOWN;
      }
      const body = (fn as ts.FunctionLikeDeclaration).body;
      if (body === undefined) return UNKNOWN;
      open.add(fn);
      const given = ts.isBlock(body) ? returned(body, above, when) : place(body, above, when);
      open.delete(fn);
      return given;
    };

    const returned = (body: ts.Block, above: Above, from: When): Given => {
      const ways: Given[] = [];
      /** Reads one statement, and answers when the next one is reached. */
      const read = (at: ts.Statement, when: When): When => {
        if (ts.isReturnStatement(at)) {
          ways.push(at.expression ? place(at.expression, above, when) : NOTHING);
          return "never";
        }
        if (!leavesSomewhere(at)) return when;
        if (ts.isThrowStatement(at) || ts.isBreakOrContinueStatement(at)) return "never";
        if (ts.isBlock(at)) return all(at.statements, when);
        if (ts.isIfStatement(at)) {
          const yes = read(at.thenStatement, join(when, conditions.holds(at.expression, true)));
          const isNot = join(when, conditions.holds(at.expression, false));
          return or(yes, at.elseStatement === undefined ? isNot : read(at.elseStatement, isNot));
        }
        if (ts.isSwitchStatement(at)) return cases(at, when);
        if (ts.isTryStatement(at)) {
          const tried = all(at.tryBlock.statements, when);
          const caught = at.catchClause === undefined ? "never" : all(at.catchClause.block.statements, when);
          const isPast = at.finallyBlock === undefined || all(at.finallyBlock.statements, when) !== "never";
          return isPast ? or(tried, caught) : "never";
        }
        // A loop, a label: what is returned from in there depends on more than is read here.
        (function look(node: ts.Node): void {
          if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
          if (ts.isReturnStatement(node)) read(node, "app");
          else ts.forEachChild(node, look);
        })(at);
        return leaves(at) ? "never" : join(when, "app");
      };
      const all = (statements: readonly ts.Statement[], when: When): When =>
        statements.reduce((reached, one) => read(one, reached), when);
      const cases = (at: ts.SwitchStatement, when: When): When => {
        const { clauses } = at.caseBlock;
        const written = clauses.flatMap((one) => (ts.isCaseClause(one) ? [one.expression] : []));
        const isNone = join(when, conditions.isCase(at.expression, written, true, written));
        /** The cases with nothing of their own that run into the next one, and whether `default` is one of them. */
        let shared: ts.Expression[] = [];
        let isAnyOther = false;
        let runsOn = false;
        for (const clause of clauses) {
          if (ts.isCaseClause(clause)) shared.push(clause.expression);
          else isAnyOther = true;
          const others = isAnyOther ? written.filter((one) => !shared.includes(one)) : shared;
          const isOwn = join(when, conditions.isCase(at.expression, others, isAnyOther, written));
          const reached = all(clause.statements, runsOn ? "app" : isOwn);
          if (clause.statements.length === 0) continue;
          runsOn = reached !== "never";
          shared = [];
          isAnyOther = false;
        }
        if (leaves(at)) return "never";
        const isNoWayPast = clauses.every((one) => one.statements.some(leaves)) && !hasABreak(at.caseBlock);
        return isNoWayPast ? isNone : join(when, "app");
      };
      all(body.statements, from);
      return either(leaves(body) ? ways : [...ways, NOTHING]);
    };

    /** What is given where this stands, and on the way every place the children are shown in. */
    const place = (node: ts.Node, above: Above, when: When): Given => {
      if (isChildren(node, resolve)) {
        met.add(node);
        places.push(above.tags);
        for (const way of above.ways) {
          const all = join(way.when, when);
          if (typeof all === "string") continue;
          const asked = ofProps(all);
          shows.push({ tags: [...way.tags], ...(asked.length > 0 ? { when: asked } : {}) });
        }
        for (const one of open) carriers.add(one);
        return UNKNOWN;
      }
      if (ts.isJsxText(node)) return node.text.trim() === "" ? NOTHING : UNKNOWN;
      if (node.kind === ts.SyntaxKind.FalseKeyword || (ts.isExpression(node) && isNothing(node))) return NOTHING;
      if (ts.isJsxFragment(node)) return both(node.children.map((child) => place(child, above, when)));
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) return element(node, above, when);
      if (ts.isJsxExpression(node)) return node.expression ? place(node.expression, above, when) : NOTHING;
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) {
        return place(node.expression, above, when);
      }
      if (ts.isArrayLiteralExpression(node)) return both(node.elements.map((one) => place(one, above, when)));
      if (ts.isConditionalExpression(node)) {
        const { condition } = node;
        return either([
          place(node.whenTrue, above, join(when, conditions.holds(condition, true))),
          place(node.whenFalse, above, join(when, conditions.holds(condition, false))),
        ]);
      }
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        const then = (is: boolean): When => join(when, conditions.holds(node.left, is));
        if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
          return either([place(node.right, above, then(true)), NOTHING]);
        }
        if (operator === ts.SyntaxKind.BarBarToken) {
          return either([place(node.left, above, then(true)), place(node.right, above, then(false))]);
        }
        if (operator === ts.SyntaxKind.QuestionQuestionToken) {
          const given = (is: boolean): When => join(when, conditions.isGiven(node.left, is));
          return either([place(node.left, above, given(true)), place(node.right, above, given(false))]);
        }
        return UNKNOWN;
      }
      if (ts.isCallExpression(node)) return called(node, above, when);
      if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) {
        followed.add(node);
        return answered(memberCalled(node.name.text, ts.isGetAccessorDeclaration), above, when);
      }
      if (ts.isIdentifier(node)) {
        const declared = resolve(node)?.declarations?.[0];
        const isConst =
          declared !== undefined &&
          ts.isVariableDeclaration(declared) &&
          (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0;
        followed.add(node);
        if (!isConst || declared.initializer === undefined || open.has(declared)) return UNKNOWN;
        open.add(declared);
        const [given, shown] = [sometimes.length, shows.length];
        const is = place(declared.initializer, above, when);
        open.delete(declared);
        if (!isFilledLater(declared)) return is;
        sometimes.length = given;
        shows.length = shown;
        return UNKNOWN;
      }
      return UNKNOWN;
    };

    /**
     * An array may be filled after it is made, `const rows = []; … rows.push(<tr />)`, and in a function it is given
     * to. So a constant is what it was made with only where every use of it is one that fills nothing, and one of a
     * whole file, which another file may fill, only where it holds no array.
     */
    const isFilledLater = (declared: ts.VariableDeclaration): boolean => {
      if (isTopLevelVariable(declared)) return holdsAnArray(declared.initializer);
      const name = declared.name.getText();
      const isFilled = (node: ts.Node): boolean => {
        const isShort = ts.isShorthandPropertyAssignment(node) && node.name.text === name;
        const isNamed = ts.isIdentifier(node) && node.text === name && node !== declared.name;
        const isUse = isNamed && resolve(node)?.declarations?.[0] === declared;
        if (isUse) return !leavesAsItIs(node);
        return isShort || ts.forEachChild(node, (child) => isFilled(child) || undefined) === true;
      };
      return isFilled(declared.parent.parent.parent);
    };

    /**
     * One of several parts of a list with a row each, `items.filter(isLink).map(link)` beside
     * `items.filter(isText).map(text)`: it is made to show some of the rows, and which it has is not said.
     */
    const isParted = (each: ts.Expression): boolean => {
      const listOf = (node: ts.Node): string | undefined => {
        if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
        const { name, expression } = node.expression;
        return name.text === "filter" ? expression.getText() : undefined;
      };
      const list = listOf(each);
      if (list === undefined) return false;
      const parts = new Set<string>();
      const all = new Set<string>();
      (function look(node: ts.Node): void {
        if (ts.isCallExpression(node)) {
          const { expression } = node;
          const isMap = ts.isPropertyAccessExpression(expression) && expression.name.text === "map";
          const part = isMap ? expression.expression : node.arguments[0];
          const row = isMap
            ? node.arguments[0]
            : resolve.coreName(expression) === "list"
              ? node.arguments[1]
              : undefined;
          if (part !== undefined && row !== undefined && listOf(part) === list) {
            parts.add(part.getText());
            all.add(row.getText());
          }
        }
        ts.forEachChild(node, look);
      })(cls);
      return parts.size > 1 && all.size > 1;
    };

    /** `this.head()`, `rows.map(row)` or `list(rows, row)`. */
    const called = (call: ts.CallExpression, above: Above, when: When): Given => {
      const callee = call.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.expression.kind === ts.SyntaxKind.ThisKeyword) {
        followed.add(callee);
        return answered(methodCalled(callee.name.text), above, when);
      }
      const isMap = ts.isPropertyAccessExpression(callee) && callee.name.text === "map";
      const row = isMap ? call.arguments[0] : resolve.coreName(callee) === "list" ? call.arguments[1] : undefined;
      if (row === undefined) return UNKNOWN;
      const isOwn = ts.isPropertyAccessExpression(row) && row.expression.kind === ts.SyntaxKind.ThisKeyword;
      followed.add(row);
      const isWritten = ts.isArrowFunction(row) || ts.isFunctionExpression(row);
      const callback = isOwn ? methodCalled(row.name.text) : isWritten ? row : undefined;
      const [item] = callback === undefined ? [] : argumentsOf(callback as ts.SignatureDeclaration);
      const each = isMap ? callee.expression : call.arguments[0];
      if (each !== undefined && isParted(each)) return UNKNOWN;
      if (item !== undefined && each !== undefined) rows.set(item, each);
      // No row without an item, so a list of the app's is the app's to say.
      const isFilled = each === undefined ? "app" : conditions.isFilled(each);
      const isUnread = isFilled === "app";
      const given = answered(callback, above, join(when, isFilled));
      if (given === NOTHING) return NOTHING;
      // Nobody writes a list to stay empty, so of one that cannot be read what is in a row counts as in it.
      const inside = isUnread ? given.inside : new Set<string>();
      return { ...given, inside, mayBeNothing: true };
    };

    /** One step deeper: in the tags that are surely there, and in each place that may be. */
    const standingIn = (
      above: Above,
      tags: readonly string[] | undefined,
      places: readonly SometimesShown[],
      opening?: ts.JsxOpeningLikeElement,
    ): Above => {
      const ways = new Map<string, Way>();
      for (const place of places) {
        const when = opening === undefined ? ALWAYS : conditions.atTag(place.when ?? [], opening);
        for (const way of above.ways) {
          countStep();
          const all = join(way.when, when);
          if (typeof all === "string" || ways.size >= MOST_NOTES) continue;
          const one = { tags: asAPlace([...way.tags, ...place.tags]), when: all };
          ways.set(JSON.stringify(one), one);
        }
      }
      return { tags: above.tags && tags && [...above.tags, ...tags], ways: [...ways.values()] };
    };

    const element = (node: JsxElementLike, above: Above, when: When): Given => {
      const children = ts.isJsxElement(node) ? node.children : [];
      const tag = tagOf(node);
      if (tag !== undefined) {
        note(tag, above, when, false);
        const inner = both(children.map((child) => place(child, standingIn(above, [tag], [{ tags: [tag] }]), when)));
        const own = NOT_INSIDE_ITSELF.has(tag) ? [tag] : [];
        return { outermost: new Set([tag]), inside: new Set([...own, ...inner.inside]), mayBeNothing: false };
      }
      const opening = openingOf(node);
      const markup = ofTag(opening.tagName);
      const around = markup?.around;
      for (const one of givenBy(markup)) {
        note(one.tag, above, join(when, conditions.atTag(one.when ?? [], opening)), one.inside === true);
      }
      const shown = markup?.shows ?? (around === undefined ? [] : [{ tags: around }]);
      const inside = standingIn(above, around, shown, opening);
      const inner = both(children.map((child) => place(child, inside, when)));
      const isShown = children.length > 0 && !resolve.firstRender().keepsToItself(children[0]!);
      const own: Given = {
        outermost: new Set(markup?.outermost),
        inside: new Set(markup?.inside),
        mayBeNothing: markup?.mayBeNothing === true,
      };
      if (!isShown || around === undefined) return own;
      // What rests on something of the tag's is noted above, with what that is.
      if (shown.length > 0 && markup?.shows !== undefined) return own;
      const isAllThereIs = around.length === 0 && own.outermost.size === 0;
      // It may show words beside them, and then a part that may be nothing is the app's to ask for.
      const { outermost, mayBeNothing } = isAllThereIs && !inner.mayBeNothing ? inner : own;
      return { outermost, inside: new Set([...own.inside, ...inner.inside]), mayBeNothing };
    };

    const render = methodCalled("render");
    if (render === undefined) return undefined;
    const { outermost, inside, mayBeNothing } = answered(render, { tags: [], ways: [{ tags: [], when: [] }] }, ALWAYS);
    const [first, ...others] = places;
    const isOnePlace =
      first !== undefined && others.every((one) => one !== undefined && one.join(" ") === first.join(" "));
    const isAllFollowed = (): boolean =>
      [...cut].every((fn) => !carriers.has(fn)) &&
      mentionsOfChildren(chain).every((node) => met.has(node)) &&
      readsOf(carriers).every((node) => followed.has(node)) &&
      !mayBeShownUnseen(render) &&
      !isGivenToAHook() &&
      !chain.some(keepsItsProps);
    const around = isOnePlace && isAllFollowed() ? first : undefined;
    const isSure = (one: SometimesGiven): boolean =>
      one.inside === true ? inside.has(one.tag) : outermost.has(one.tag) && !mayBeNothing;
    const given = distinct(sometimes.filter((one) => !isSure(one)));
    const shown = distinct(shows);
    // One place, and shown whatever the app writes, is what `around` says already.
    const isSaid = around !== undefined && shown.length === 1 && shown[0]?.when === undefined;
    // Where it always stands in one place, and shows on what is not read, that is said by none.
    const isShown = isSaid ? false : shown.length > 0 || (around !== undefined && places.length > 0);
    if (outermost.size + inside.size + given.length === 0 && around === undefined && !isShown) return undefined;
    return {
      ...(outermost.size > 0 ? { outermost: [...outermost].sort() } : {}),
      ...(outermost.size > 0 && mayBeNothing ? { mayBeNothing } : {}),
      ...(inside.size > 0 ? { inside: [...inside].sort() } : {}),
      ...(around === undefined ? {} : { around: [...around] }),
      ...(given.length > 0 ? { sometimes: given } : {}),
      ...(isShown ? { shows: shown } : {}),
    };
  }

  /** Whether children are written between the tags this spread stands in, which replace the ones it carries. */
  function isBesideChildren(spread: ts.Node): boolean {
    if (!ts.isJsxSpreadAttribute(spread)) return false;
    const opening = spread.parent.parent;
    if (!ts.isJsxOpeningElement(opening)) return false;
    return opening.parent.children.some((one) =>
      ts.isJsxText(one) ? one.text.trim() !== "" : !ts.isJsxExpression(one) || one.expression !== undefined,
    );
  }

  /**
   * Whether this use of the whole props surely leaves the children where they are. The uses that do are the ones
   * listed, and any other may hand them on: `<a {...this.props} />`, `field(this.props)`, `this.props ?? {}`.
   */
  function keepsChildren(props: ts.Expression): boolean {
    let at: ts.Expression = props;
    while (isOnlyWrapped(at.parent)) at = at.parent;
    const parent = at.parent;
    if (ts.isPropertyAccessExpression(parent)) return true;
    if (ts.isElementAccessExpression(parent)) {
      return ts.isStringLiteralLike(parent.argumentExpression) && parent.argumentExpression.text !== "children";
    }
    // A constructor that sets them: `this.props = props`.
    if (ts.isBinaryExpression(parent)) {
      return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === at;
    }
    if (!ts.isVariableDeclaration(parent)) return isBesideChildren(parent);
    if (ts.isIdentifier(parent.name)) return (ts.getCombinedNodeFlags(parent) & ts.NodeFlags.Const) !== 0;
    const elements = ts.isObjectBindingPattern(parent.name) ? parent.name.elements : [];
    // `const { "children": kids } = this.props`, and any key that is not a plain name.
    if (elements.some((one) => one.propertyName !== undefined && !ts.isIdentifier(one.propertyName))) return false;
    const children = elements.find((one) => (one.propertyName ?? one.name).getText() === "children");
    // `const { children: [first] } = this.props` shows them by names of their parts.
    if (children !== undefined) return ts.isIdentifier(children.name);
    return elements.every((one) => one.dotDotDotToken === undefined);
  }

  /** Every place a class names its children or hands them on, but where it only gives them another name. */
  function mentionsOfChildren(chain: readonly ts.ClassLikeDeclaration[]): ts.Node[] {
    const found: ts.Node[] = [];
    const look = (node: ts.Node): void => {
      if (ts.isBindingElement(node)) {
        if (node.initializer !== undefined) look(node.initializer);
        return;
      }
      if (isChildren(node, resolve)) {
        const parent = node.parent;
        const isNamed = ts.isVariableDeclaration(parent) && isChildren(parent.name, resolve);
        if (!isNamed) found.push(node);
        return;
      }
      const isAName = ts.isVariableDeclaration(node.parent) && node.parent.name === node;
      const isProps = !isAName && ts.isExpression(node) && isOwnProps(node, resolve);
      if (isProps && !keepsChildren(node)) found.push(node);
      const isForwarded = ts.isCallExpression(node) && resolve.coreName(node.expression) === "forwarded";
      if (isForwarded && !isBesideChildren(node.parent)) found.push(node);
      ts.forEachChild(node, look);
    };
    for (const one of chain) look(one);
    return found;
  }

  return { ofTag, ofClass };
}

/** Whether a constructor does more with what it is given than hand it to `super`: `this.kids = props.children`. */
function keepsItsProps(cls: ts.ClassLikeDeclaration): boolean {
  const made = cls.members.find((one) => ts.isConstructorDeclaration(one) && one.body !== undefined);
  if (made === undefined || !ts.isConstructorDeclaration(made)) return false;
  // The root of them all is core's `Component`, read from source where a package maps it.
  if (cls.heritageClauses?.some((one) => one.token === ts.SyntaxKind.ExtendsKeyword) !== true) return false;
  const names = new Set(made.parameters.map((one) => one.name.getText()));
  if (made.parameters.some((one) => !ts.isIdentifier(one.name))) return true;
  const uses = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) return false;
    // `this.props = props` puts them where every read of them is seen.
    const isKept = ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression);
    if (isKept && thisMemberWritten(node.expression.left) === "props") return false;
    if (ts.isIdentifier(node) && names.has(node.text)) {
      return !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node);
    }
    return ts.forEachChild(node, (child) => uses(child) || undefined) === true;
  };
  return made.body !== undefined && uses(made.body);
}

/** Whether this use of a constant only shows it, asks about it, or reads off it. */
function leavesAsItIs(node: ts.Node): boolean {
  let at = node;
  while (isOnlyWrapped(at.parent)) at = at.parent;
  const { parent } = at;
  if (ts.isPropertyAccessExpression(parent)) return ONLY_READS.has(parent.name.text);
  if (ts.isJsxExpression(parent)) return !ts.isJsxAttribute(parent.parent);
  if (ts.isConditionalExpression(parent) && parent.condition === at) return true;
  // What it comes to may be filled in its place: `(isOdd ? left : right).push(<p />)`.
  const isPassedOn =
    ts.isConditionalExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isBinaryExpression(parent);
  if (isPassedOn) return !isAssignment(parent) && leavesAsItIs(parent);
  return (
    ts.isReturnStatement(parent) ||
    ts.isSpreadElement(parent) ||
    ts.isPrefixUnaryExpression(parent) ||
    ts.isIfStatement(parent)
  );
}

function isAssignment(node: ts.Node): boolean {
  if (!ts.isBinaryExpression(node)) return false;
  const { kind } = node.operatorToken;
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function holdsAnArray(node: ts.Node | undefined): boolean {
  if (node === undefined) return false;
  return ts.isArrayLiteralExpression(node) || ts.forEachChild(node, (one) => holdsAnArray(one) || undefined) === true;
}

/** Parentheses and the wrappers that are only types. */
function isOnlyWrapped(node: ts.Node): node is ts.Expression {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  );
}

/** One with a body to read: an overload is written before it and has none. */
function isCallable(member: ts.ClassElement): member is ts.MethodDeclaration | ts.PropertyDeclaration {
  return ts.isPropertyDeclaration(member) || (ts.isMethodDeclaration(member) && member.body !== undefined);
}

/** A method, or the function a field holds. */
function functionOf(member: ts.ClassElement | undefined): ts.Node | undefined {
  if (member === undefined) return undefined;
  if (ts.isMethodDeclaration(member)) return member;
  const held = ts.isPropertyDeclaration(member) ? member.initializer : undefined;
  return held !== undefined && (ts.isArrowFunction(held) || ts.isFunctionExpression(held)) ? held : undefined;
}

/** A tag an element stands in, and the component that puts it there, when the source does not show it. */
export interface Around {
  tag: string;
  by?: string;
  /** What it rests on that it is there. */
  when: readonly PropTest[];
  /** What the components between it and the element asked about rest on. */
  passed: readonly PropTest[];
}

/** Whether what a tag rests on may hold together with a tag it stands in. */
export function mayStandIn(when: readonly PropTest[], around: Pick<Around, "when" | "passed">): boolean {
  return mayMeet(when, around.when) && mayPass(around.passed, when);
}

/** A tag a component gives where it is written, for the rules on what may stand in what. */
export interface GivenHere {
  tag: string;
  inside: boolean;
  /** Not each time it shows. */
  isSometimes: boolean;
  /** What that rests on, as {@link mayMeet} asks. */
  when: readonly PropTest[];
}

/** What the component this tag names gives, or may give with what is written on the tag. */
export function givenHere(opening: ts.JsxOpeningLikeElement, resolve: Resolver): GivenHere[] {
  const markup = resolve.markupOf(opening.tagName);
  if (markup === undefined) return [];
  const found: GivenHere[] = [];
  for (const { tag, inside = false, when } of markup.sometimes ?? []) {
    const isThere = mayShow(when, opening, resolve);
    if (isThere !== undefined) found.push({ tag, inside, isSometimes: true, when: isThere });
  }
  const isFound = (tag: string): boolean => found.some((one) => one.tag === tag && !one.inside);
  for (const tag of markup.outermost ?? []) {
    if (markup.mayBeNothing !== true) found.push({ tag, inside: false, isSometimes: false, when: [] });
    // It gives this or nothing, so where it may not stand the component is wrong each time it shows anything.
    else if (!isFound(tag)) found.push({ tag, inside: false, isSometimes: true, when: UNSAID });
  }
  for (const tag of markup.inside ?? []) found.push({ tag, inside: true, isSometimes: false, when: [] });
  return found;
}

/** A place a component shows its children in, and what that rests on. */
export interface Place {
  tags: readonly string[];
  when: readonly PropTest[];
}

/** Each place a component may show its children in, with what is on the tag. `child` is the one asked about. */
export function placesOfChildren(
  opening: ts.JsxOpeningLikeElement,
  resolve: Resolver,
  child?: ts.Node,
): readonly Place[] {
  const markup = resolve.markupOf(opening.tagName);
  const { around, shows } = markup ?? {};
  if (around !== undefined && shows === undefined) return [{ tags: around, when: [] }];
  const places = (shows ?? []).flatMap(({ tags, when }) => {
    const isThere = mayShow(when, opening, resolve, child);
    return isThere === undefined ? [] : [{ tags, when: isThere }];
  });
  // Shown, they stand there, whatever that rests on.
  return places.length === 0 && around !== undefined ? [{ tags: around, when: UNSAID }] : places;
}

/** What an element stands in, through every component whose markup is known. */
export interface Surroundings {
  /** The tag straight around it, once for each the components around may show it in. */
  nearest: readonly Around[];
  /** Whether that one is surely the tag straight around. */
  isSure: boolean;
  /** All of them, nearest first. */
  all: readonly Around[];
}

/** Ends at a component whose markup is not known, and where the element is handed back to somebody else. */
export function surroundingsOf(element: JsxElementLike, resolve: Resolver): Surroundings {
  const nearest = new Map<string, Around>();
  const all: Around[] = [];
  // A component may put nothing around its children, and then the next one out is straight around.
  let isBare = true;
  /** What the components on the way out rest on. */
  let passed: readonly PropTest[] = [];
  for (let at = enclosingElement(element, resolve); at !== undefined; at = enclosingElement(at, resolve)) {
    const tag = tagOf(at);
    const opening = openingOf(at);
    const by = tag === undefined ? { by: opening.tagName.getText() } : {};
    const places = tag === undefined ? placesOfChildren(opening, resolve, element) : [{ tags: [tag], when: [] }];
    if (places.length === 0) break;
    const before = passed;
    for (const { tags, when: own } of places) {
      if (!mayMeet(before, own)) continue;
      const inOrder = [...tags].reverse().map((one) => ({ tag: one, ...by, when: own, passed: before }));
      all.push(...inOrder);
      const [first] = inOrder;
      if (isBare && first !== undefined) nearest.set(JSON.stringify(first), first);
    }
    const [first, ...others] = places;
    if (others.length === 0) passed = [...before, ...(first?.when ?? [])];
    else if (places.every((one) => one.when.length > 0)) passed = [...before, ...UNSAID];
    isBare &&= places.some(({ tags }) => tags.length === 0);
  }
  return { nearest: [...nearest.values()], isSure: nearest.size === 1 && !isBare, all };
}
