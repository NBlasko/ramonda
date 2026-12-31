import ts from "typescript";
import { invokedOnTheSpot, isStatic, isThisUse, memberName } from "../syntax";
import { browserRead } from "./browser-read-in-the-first-render";
import {
  type FirstRender,
  inPlace,
  isMarkup,
  isOwnProps,
  onABranch,
  onTheServer,
  walkFirstRender,
} from "./first-render";
import { givenTo } from "./function-props";
import { runOnTheServer } from "./lifecycle-env";
import { heritage } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * Where a value read in the first render ends up: on the page, or nowhere a reader sees before the browser.
 *
 * Asked of a VALUE and not of the line it is read on. `const width = window.innerWidth` shows nothing by
 * itself, and what it is used for may stand on a branch, in a handler, or in a prop its component keeps
 * for a drag. So the walk goes from the read outwards, and through every name the value is put under: a
 * local, a field, a property of an object, a parameter, what a method, a getter or a helper answers, and a
 * prop, into the component given it.
 *
 * Only a way followed all the way to the markup counts. What it cannot follow — a prop of an installed
 * component, a hook's props, a value pushed into an array, a local written again further down — it does not
 * call shown, so a rule asking stays quiet there. It is quiet too where the read is joined to a question it
 * cannot answer, `wide && this.open`: both sides may answer that half's `false`.
 *
 * ## Where it still calls a value shown that is not
 *
 * One written over by anything but `name = …`: `sizes.width = 800`, `[width] = [800]`, a later key of the
 * same literal, `this.width = 800` in the render itself or in a function handed to a component, or a lifecycle
 * writing through `const self = this`.
 *
 * And a choice between two pieces of markup that are not both written where it is made, `wide ? this.a() : this.b()`,
 * handed to a component that only asks whether there is any.
 */
export interface ShownValues {
  /** Whether what this expression answers is surely part of what the first render shows. */
  shows(node: ts.Node): boolean;
  /** Whether the first render shows what this prop was given, or what is at `path` in it. */
  showsProp(name: string, path: Path): boolean;
  /** Whether the first render shows what this field's initializer gave it. */
  showsField(name: string): boolean;
  /** Whether the local or the field this is put in is used, surely and uncaught, in a way `fails` says fails. */
  failsLater(node: ts.Node, fails: (use: ts.Node) => boolean): boolean;
  /** Whether an error here surely goes no further than a `catch`, in this function or around every call to it. */
  isCaught(node: ts.Node): boolean;
  /** The props the first render reads. */
  propsRead(): string[];
  /** Whether the first render surely calls what this prop was given, and nothing catches what goes wrong in it. */
  callsProp(name: string, ofAsync: boolean): boolean;
  /** Whether it shows what that answers, or what is at `path` in it. */
  showsAnswerOf(name: string, path: Path): boolean;
}

/** Where in an object the value is, outermost first: `["layout", "width"]`, and `"0"` for an array's first. */
type Path = readonly string[];
const WHOLE: Path = [];

/**
 * The end of a place that is asked of MARKUP. A value is shown where it decides something, `footer ? "with" : ""`,
 * and markup is built only where it is itself put on the page.
 */
const MARKUP = "<>";
export const AS_MARKUP: Path = [MARKUP];
export function isAsMarkup(path: Path): boolean {
  return path.at(-1) === MARKUP;
}
/** Somewhere in what the value was put in, where it is not known where. */
function allOf(path: Path): Path {
  return isAsMarkup(path) ? AS_MARKUP : WHOLE;
}
/** Deeper than an object is written by hand. A value put inside itself has a longer place every time round. */
const DEEPEST = 6;

function deeper(name: string, path: Path): Path {
  return path.length < DEEPEST ? [name, ...path] : allOf(path);
}

/**
 * Answers each question once while one read is being followed. A question met again inside its own answer is a
 * value that feeds itself, and says nothing new. Shared by every class, as a prop leads into another.
 */
export type Once = (about: object, path: string, answer: () => boolean) => boolean;

export function askedOnce(): Once {
  let known = new Map<object, Map<string, boolean>>();
  let depth = 0;
  return (about, path, answer) => {
    let answers = known.get(about);
    if (answers === undefined) known.set(about, (answers = new Map()));
    const before = answers.get(path);
    if (before !== undefined) return before;
    answers.set(path, false);
    depth++;
    const said = answer();
    depth--;
    answers.set(path, said);
    // An answer given while another was open may have leaned on it, so none outlives the first question.
    if (depth === 0) known = new Map();
    return said;
  };
}

export function shownValuesOf(
  cls: ts.ClassDeclaration,
  resolve: Resolver,
  first: FirstRender,
  once: Once,
  /** Whether both sides show one value for the field, and whether a lifecycle replaces what it began with. */
  { crosses, isReplaced }: Record<"crosses" | "isReplaced", (field: ts.PropertyDeclaration) => boolean>,
): ShownValues {
  /** Every place the first render names something, by the name: a local or a helper, a member, a prop. */
  const names = new Map<string, ts.Identifier[]>();
  const members = new Map<string, ts.Node[]>();
  const props = new Map<string, ts.Node[]>();
  const statics = new Map<string, ts.Node[]>();
  /** The props and the members named before the page is made: not in a `@mounted`, which runs once it is. */
  const inTime = new Set<ts.Node>();
  /** The ones a component it is handed to runs, whose turn comes after this one's own render. */
  const handedOver = new Set<ts.Node>();
  const chain: readonly ts.ClassLikeDeclaration[] = [cls, ...heritage(cls, resolve)];
  /** The declaration that gives each field its value: the nearest one, as the walk goes base-last. */
  const fields = new Map<string, ts.PropertyDeclaration>();

  const lifecycles: readonly ts.Node[] = runOnTheServer(chain, ["created", "mounted"], { resolve });

  const collect = (node: ts.Node, runs: Set<ts.Node> | undefined): void => {
    if (ts.isIdentifier(node)) {
      add(names, node.text, node);
      return;
    }
    const taken = takenFrom(node);
    if (taken === undefined) return;
    runs?.add(node);
    if (isThis(taken.owner)) add(members, taken.name, node);
    else if (isOwnProps(taken.owner, resolve)) add(props, taken.name, node);
    else if (ts.isIdentifier(taken.owner) && isOwnClass(taken.owner)) add(statics, taken.name, node);
  };
  const isOwnClass = (name: ts.Identifier): boolean => {
    const declared: ts.Node | undefined = resolve(name)?.declarations?.[0];
    return declared !== undefined && chain.some((one) => one === declared);
  };
  walkFirstRender(cls, "render", resolve, (node, _through, { isShown }) =>
    collect(node, isShown === undefined ? inTime : handedOver),
  );
  walkFirstRender(cls, "field", resolve, (node, _through, { field }) => {
    if (field !== undefined) fields.set(memberName(field) ?? "", field);
    collect(node, inTime);
  });
  walkFirstRender(cls, "lifecycle", resolve, (node, _through, { isBefore }) =>
    collect(node, isBefore === true ? inTime : undefined),
  );

  const isInTime = (use: ts.Node): boolean => inTime.has(use) || handedOver.has(use);
  /** The functions only a component they are handed to runs. */
  let onlyHanded: Set<ts.Node | undefined> | undefined;
  const isHandedOver = (fn: ts.Node | undefined): boolean => {
    if (onlyHanded === undefined) {
      onlyHanded = new Set([...handedOver].map(functionAround));
      for (const node of inTime) onlyHanded.delete(functionAround(node));
    }
    return onlyHanded.has(fn);
  };

  const memberNamed = (name: string, among = chain): ts.ClassElement | undefined => {
    for (const one of among) {
      const found = one.members.find((member) => memberName(member) === name);
      if (found !== undefined) return found;
    }
    return undefined;
  };

  /** The places that name this declaration, other than the declaration itself. */
  const usesOf = (declared: ts.NamedDeclaration): ts.Identifier[] => {
    const name = declared.name;
    if (name === undefined || !ts.isIdentifier(name)) return [];
    return (names.get(name.text) ?? []).filter(
      (use) => use !== name && (resolve(use)?.declarations?.includes(declared as ts.Declaration) ?? false),
    );
  };

  /** The member `this.name` is, or `super.name`, which begins at the bases. */
  const memberOf = (owner: ts.Node, name: string): ts.ClassElement | undefined =>
    memberNamed(name, owner.kind === ts.SyntaxKind.SuperKeyword ? chain.slice(1) : chain);
  const reaches = (use: ts.Node, member: ts.ClassElement): boolean => {
    const taken = takenFrom(use);
    return taken !== undefined && memberOf(taken.owner, taken.name) === member;
  };

  /** The calls the first render makes to this function, or the reads of a getter. `undefined` for the render. */
  const callsOf = (fn: ts.Node): ts.Node[] | undefined => {
    if (ts.isGetAccessorDeclaration(fn)) return members.get(memberName(fn) ?? "") ?? [];
    // `measure = () => …` is called as a method is.
    const member = ts.isMethodDeclaration(fn) ? fn : ts.isPropertyDeclaration(fn.parent) ? fn.parent : undefined;
    if (member !== undefined) {
      const name = memberName(member) ?? "";
      if (name === "render") return undefined;
      const uses = isStatic(member) ? statics.get(name) : members.get(name)?.filter((use) => reaches(use, member));
      return (uses ?? []).flatMap(calledAt);
    }
    if (ts.isFunctionDeclaration(fn)) return usesOf(fn).flatMap(calledAt);
    if (ts.isVariableDeclaration(fn.parent)) return usesOf(fn.parent).flatMap(calledAt);
    return [];
  };

  /** The call a value went into a function by, while it is followed in there: it comes out of that one alone. */
  const entered = new Map<ts.Node, ts.CallExpression>();
  const placeOf = (path: Path): string =>
    [path.join("."), ...[...entered.values()].map((call) => `${call.getSourceFile().fileName}:${call.pos}`)].join("|");

  /** Whether what is put under this name is shown. `from`: where it is put there, for one written more than once. */
  const showsLocal = (name: ts.BindingName, path: Path, from: number, inMarkup: boolean, write?: ts.Node): boolean => {
    if (!ts.isIdentifier(name)) {
      return name.elements.some((element, index) => {
        if (!ts.isBindingElement(element)) return false;
        const left = afterTaking(element, index, path);
        return left !== undefined && showsLocal(element.name, left, from, inMarkup, write);
      });
    }
    const declared = name.parent as ts.VariableDeclaration | ts.BindingElement | ts.ParameterDeclaration;
    if (isWrittenAfter(name, from, resolve)) return false;
    const place = `${placeOf(path)}${write === undefined ? "" : `@${from}`}${inMarkup ? MARKUP : ""}`;
    const isAfter = (use: ts.Node): boolean =>
      write === undefined || (!isBefore(use, from, declared) && isInTurn(use, write));
    return once(declared, place, () => usesOf(declared).some((use) => isAfter(use) && shows(use, path, inMarkup)));
  };

  const showsMember = (name: string, path: Path, inMarkup: boolean, write?: ts.Node): boolean => {
    const field = fields.get(name);
    if (field === undefined || crosses(field)) return false;
    const place = `${placeOf(path)}${write === undefined ? "" : `@${write.end}`}${inMarkup ? MARKUP : ""}`;
    const isAfter = (use: ts.Node): boolean =>
      write === undefined || (!isBefore(use, write.end, write) && isInTurn(use, write));
    return once(field, place, () =>
      (members.get(name) ?? []).some((use) => isAfter(use) && shows(use, path, inMarkup)),
    );
  };

  /** A function handed over runs after the render, so what it writes is only in what it answers itself. */
  const isInTurn = (use: ts.Node, write: ts.Node): boolean =>
    !isHandedOver(functionAround(write)) || functionAround(use) === functionAround(write);

  /** `x = value`: whoever reads `x` next has it. */
  const showsTarget = (target: ts.Expression, path: Path, from: number, inMarkup: boolean): boolean => {
    if (ts.isIdentifier(target)) {
      const declared = resolve(target)?.declarations?.[0];
      return (
        declared !== undefined &&
        ts.isVariableDeclaration(declared) &&
        showsLocal(declared.name, path, from, inMarkup, target)
      );
    }
    const taken = takenFrom(target);
    return taken !== undefined && isThis(taken.owner) && showsMember(taken.name, path, inMarkup, target);
  };

  /** `inMarkup`: the value stands in markup this answers, which another component may only ask about. */
  const showsAnswerOf = (fn: ts.Node, path: Path, inMarkup: boolean): boolean =>
    once(fn, `${placeOf(path)}${inMarkup ? MARKUP : ""}`, () => {
      const call = entered.get(fn);
      if (call !== undefined) {
        entered.delete(fn);
        const said = shows(call, path, inMarkup);
        entered.set(fn, call);
        return said;
      }
      const calls = callsOf(fn);
      if (calls === undefined || calls.some((call) => shows(call, path, inMarkup))) return true;
      return first.showsHanded(cls, fn, inMarkup && !isAsMarkup(path) ? [...path, MARKUP] : path);
    });

  /** Where the first render calls what this prop was given, uncaught, and where it hands it on. */
  const usesOfProp = (
    name: string,
    ofAsync: boolean,
    isShown = false,
  ): { calls: ts.CallExpression[]; passes: ts.JsxAttribute[] } => {
    const found: { calls: ts.CallExpression[]; passes: ts.JsxAttribute[] } = { calls: [], passes: [] };
    const seen = new Set<ts.Node>();
    const follow = (use: ts.Node): void => {
      if (seen.has(use)) return;
      seen.add(use);
      if (ts.isBindingElement(use)) {
        const isKept = ts.isIdentifier(use.name) && !isWrittenAfter(use.name, use.end, resolve);
        if (isKept) usesOf(use).forEach(follow);
        return;
      }
      let at = use;
      // A function is there, so `this.props.row ?? this.plain` is it.
      while (
        ts.isParenthesizedExpression(at.parent) ||
        ts.isAsExpression(at.parent) ||
        ts.isSatisfiesExpression(at.parent) ||
        ts.isNonNullExpression(at.parent) ||
        ts.isJsxExpression(at.parent) ||
        (ts.isBinaryExpression(at.parent) &&
          at === at.parent.left &&
          (at.parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || isOr(at.parent)))
      ) {
        at = at.parent;
      }
      const parent = at.parent;
      if (ts.isCallExpression(parent) && parent.expression === at) {
        if (!isCallCaught(parent, ofAsync, true)) found.calls.push(parent);
      } else if (ts.isJsxAttribute(parent)) {
        const isGiven = givenTo(parent.parent.parent).some((given) => given.as === parent.name.getText());
        if (isGiven) found.passes.push(parent);
      } else if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
        if (!isWrittenAfter(parent.name, parent.end, resolve)) usesOf(parent).forEach(follow);
      }
    };
    (props.get(name) ?? []).filter((use) => !isShown || isInTime(use)).forEach(follow);
    return found;
  };
  /** A component runs only where the tag it is on is put on the page. */
  const showsTagOf = (attribute: ts.JsxAttribute): boolean => {
    const tag = attribute.parent.parent;
    return shows(ts.isJsxSelfClosingElement(tag) ? tag : tag.parent, AS_MARKUP);
  };

  const showsReturn = (statement: ts.ReturnStatement, path: Path, inMarkup: boolean): boolean => {
    const fn = functionAround(statement);
    return fn !== undefined && (isCalledHere(fn) ? shows(fn, path, inMarkup) : showsAnswerOf(fn, path, inMarkup));
  };

  /** Whether a branch of this hands back something shown, or writes it: then the condition chooses it. */
  const decides = (statement: ts.Node): boolean =>
    ts.forEachChild(statement, function look(node): true | undefined {
      if (ts.isFunctionLike(node)) return undefined;
      // `if (narrow) { if (this.open) return … }`: the inner question may keep both sides out.
      const isOwnArm = node.parent === statement || ts.isCaseOrDefaultClause(node.parent);
      if (!isOwnArm && onABranch(node)) return undefined;
      if (ts.isReturnStatement(node) && node.expression !== undefined) {
        // Where every answer is markup, there is some whichever it is.
        if (showsReturn(node, WHOLE, answersOnlyMarkup(functionAround(node)))) return true;
      }
      if (
        ts.isBinaryExpression(node) &&
        isAssignment(node.operatorToken.kind) &&
        // From the end of the whole: an `else` that writes the same local is the other half of the choice.
        showsTarget(node.left, WHOLE, statement.end, false)
      ) {
        return true;
      }
      return ts.forEachChild(node, look);
    }) ?? false;

  /** The function a call runs, when this program holds it. */
  const calledBy = (call: ts.CallExpression): ts.SignatureDeclaration | undefined => {
    const callee = call.expression;
    const taken = takenFrom(callee);
    const declared: ts.Node | undefined =
      taken !== undefined && isThis(taken.owner)
        ? memberOf(taken.owner, taken.name)
        : ts.isIdentifier(callee) || (taken !== undefined && ts.isIdentifier(taken.owner) && isOwnClass(taken.owner))
          ? resolve(callee)?.declarations?.[0]
          : undefined;
    if (declared === undefined || declared.getSourceFile().isDeclarationFile) return undefined;
    if (ts.isFunctionDeclaration(declared) || ts.isMethodDeclaration(declared)) return declared;
    if (!ts.isVariableDeclaration(declared) && !ts.isPropertyDeclaration(declared)) return undefined;
    const value = declared.initializer;
    return value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) ? value : undefined;
  };

  function shows(node: ts.Node, inside: Path = WHOLE, inMarkup = isMarkup(node)): boolean {
    // `const { innerWidth } = window`: the read is the name it is bound to.
    if (ts.isBindingElement(node)) return showsLocal(node.name, inside, node.end, inMarkup);

    let path = inside;
    let isInMarkup = inMarkup;
    let at = node;
    while (at.parent !== undefined) {
      const parent = at.parent;
      if (path.length > 0) {
        const taken = takenFrom(parent);
        if (taken !== undefined && taken.owner === at) {
          // `sizes.map(…)` is the whole array still, and `layout.columns` is not `layout.width`.
          if (taken.name === path[0]) path = path.slice(1);
          else if (/^\d+$/.test(path[0] ?? "") && !/^\d+$/.test(taken.name)) {
            // `cells.length` is not the markup in there.
            if (isAsMarkup(path) && !keepsAll(parent.parent)) return false;
            path = allOf(path);
            // `cells.filter(Boolean).slice(0, 3)`
          } else if (path[0] !== MARKUP || !keepsAll(parent.parent)) return false;
          at = parent;
          continue;
        }
      }
      if (ts.isVariableDeclaration(parent)) return showsLocal(parent.name, path, parent.end, isInMarkup);
      if (ts.isPropertyDeclaration(parent)) {
        const name = memberName(parent) ?? "";
        return fields.get(name) === parent && !isHook(parent) && showsMember(name, path, isInMarkup);
      }
      if (ts.isReturnStatement(parent)) return showsReturn(parent, path, isInMarkup);
      if (ts.isArrowFunction(parent)) {
        if (!isCalledHere(parent)) return showsAnswerOf(parent, path, isInMarkup);
        at = parent;
        continue;
      }
      if (ts.isIfStatement(parent) || ts.isSwitchStatement(parent)) {
        const isShownThen = ts.isIfStatement(parent) && saysAgain(parent.thenStatement, at);
        return (!isAsMarkup(path) || isShownThen) && decides(parent);
      }
      if (ts.isStatement(parent)) return false;
      if (ts.isBinaryExpression(parent) && isAssignment(parent.operatorToken.kind)) {
        return at === parent.right && showsTarget(parent.left, path, parent.end, isInMarkup);
      }
      // `window.innerWidth > 900 && this.isClient`: both sides may answer the right half's `false`. Only
      // something written there to be shown, or another read of the browser, makes the left half the choice.
      if (isAnd(parent) && at === parent.left && !isWrittenToShow(parent.right) && !readsTheBrowser(parent.right)) {
        return false;
      }
      if (isOr(parent) && at === parent.left && isAnotherQuestion(parent.right)) return false;
      if (ts.isJsxAttribute(parent) || ts.isJsxSpreadAttribute(parent)) return showsAttribute(parent, path);
      if (first.keepsToItself(at)) return false;

      if (ts.isCallExpression(parent) && at !== parent.expression) {
        const fn = calledBy(parent);
        const position = parent.arguments.findIndex((argument) => argument === at);
        if (fn !== undefined && position !== -1 && !parent.arguments.some(ts.isSpreadElement)) {
          const parameter = fn.parameters[position];
          if (parameter === undefined || entered.has(fn)) return false;
          entered.set(fn, parent);
          const said = showsLocal(parameter.name, path, parameter.end, isInMarkup);
          entered.delete(fn);
          return said;
        }
      }

      if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) {
        path = deeper(keyOf(parent.name), path);
      } else if (ts.isArrayLiteralExpression(parent)) {
        const index = parent.elements.findIndex((element) => element === at);
        path = parent.elements.slice(0, index + 1).some(ts.isSpreadElement) ? allOf(path) : deeper(String(index), path);
      } else if (ts.isJsxElement(parent) || ts.isJsxFragment(parent)) {
        isInMarkup = true;
        path = allOf(path);
      } else if (isShownWhereThere(parent, at) && isAsMarkup(path)) {
        path = AS_MARKUP;
      } else if (ts.isConditionalExpression(parent) && at === parent.condition) {
        if (isAsMarkup(path)) return false;
        path = WHOLE;
        // Where either is markup, there is some whichever it is.
        isInMarkup ||= isOnlyMarkup(parent.whenTrue) && isOnlyMarkup(parent.whenFalse);
      } else if (!holdsWhole(parent, at)) {
        // One taken out of a list, `panels[this.active]`, may be another one.
        if (isAsMarkup(path) && !keepsAll(parent) && !ts.isSpreadElement(parent)) return false;
        path = allOf(path);
      }
      at = parent;
    }
    return false;
  }

  const showsAttribute = (attribute: ts.JsxAttribute | ts.JsxSpreadAttribute, path: Path): boolean => {
    const tag = attribute.parent.parent;
    const name = ts.isJsxAttribute(attribute) ? attribute.name.getText() : undefined;
    const isHost = ts.isIdentifier(tag.tagName) && /^[a-z]/.test(tag.tagName.text);
    const isInTheHtml = isHost
      ? !isAsMarkup(path) && !/^(on|ref$|key$)/.test(name ?? path[0] ?? "")
      : name !== undefined && first.showsProp(tag.tagName, name, path);
    return isInTheHtml && shows(ts.isJsxSelfClosingElement(tag) ? tag : tag.parent, allOf(path));
  };

  /** A question whose answer in the first render is not known here: `this.isClient`, `!this.loading`, `x > 0`. */
  const isAnotherQuestion = (node: ts.Expression): boolean => {
    const at = withoutParentheses(node);
    if (readsTheBrowser(at)) return false;
    return (
      ts.isPrefixUnaryExpression(at) ||
      (ts.isBinaryExpression(at) && !isOr(at)) ||
      at.kind === ts.SyntaxKind.TrueKeyword
    );
  };
  const readsTheBrowser = (node: ts.Node): boolean =>
    browserRead(node, resolve) !== undefined ||
    (ts.forEachChild(node, (child) => readsTheBrowser(child) || undefined) ?? false);

  const isCaught = (node: ts.Node): boolean => {
    for (let at = node; at.parent !== undefined; at = at.parent) {
      if (ts.isTryStatement(at.parent) && at === at.parent.tryBlock) {
        const caught = at.parent.catchClause;
        if (caught !== undefined && !throwsAgain(caught.block)) return true;
      }
      if (!ts.isFunctionLike(at) || isCalledHere(at)) continue;
      const fn = at;
      return isFailureCaught(fn, isAsync(fn));
    }
    return false;
  };

  /** Whether what goes wrong in this function is caught by whoever calls it. `ofPromise`: in what it answers. */
  const isFailureCaught = (fn: ts.Node, ofPromise: boolean): boolean =>
    once(fn, ofPromise ? "caught, in a promise" : "caught", () => {
      // Core calls a lifecycle itself, whoever else does.
      if (lifecycles.includes(fn)) return false;
      const calls = callsOf(fn);
      // And a component it is handed to calls it in no `try`. What that does with a promise is asked for `async` alone.
      if (first.handedIn(cls).some(({ body }) => body === (fn as ts.FunctionLikeDeclaration).body)) {
        return ofPromise && !isAsync(fn);
      }
      return calls !== undefined && calls.length > 0 && calls.every((call) => isCallCaught(call, ofPromise));
    });

  /**
   * An `async` function fails in its promise: past a `try` nobody awaits in, and into a `.catch`. One that is
   * returned fails there. Where it is kept, `const loading = this.load()`, anything that catches it further on will do.
   * Of one handed over, `isHanded`, only what is plain is said: kept or handed on, it is taken to be caught.
   */
  const isCallCaught = (call: ts.Node, ofAsync: boolean, isHanded = false): boolean => {
    if (!ofAsync) return isCaught(call);
    const { at, isHandled } = promiseOf(call);
    if (isHandled) return true;
    const parent = at.parent;
    if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) return false;
    const answersIt = ts.isReturnStatement(parent) ? functionAround(at) : ts.isArrowFunction(parent) && parent;
    if (answersIt) {
      if (!isCalledHere(answersIt)) return isFailureCaught(answersIt, true);
      let written = answersIt;
      while (!ts.isCallExpression(written)) written = written.parent;
      return isCallCaught(written, true);
    }
    return isCaught(at) || (!ts.isAwaitExpression(parent) && (isHanded || isCaughtWhereKept(at)));
  };

  /** Whether what this is put in, a local or a field, has a `.catch` anywhere, or is awaited in a `try`. */
  const isCaughtWhereKept = (at: ts.Node): boolean => {
    let holder = at;
    while (!ts.isStatement(holder) && !ts.isVariableDeclaration(holder) && !ts.isPropertyDeclaration(holder)) {
      if (ts.isBinaryExpression(holder) && holder.operatorToken.kind === ts.SyntaxKind.EqualsToken) break;
      holder = holder.parent;
    }
    const target = ts.isBinaryExpression(holder) ? holder.left : undefined;
    const written = target && takenFrom(target);
    const field = ts.isPropertyDeclaration(holder)
      ? memberName(holder)
      : written !== undefined && isThis(written.owner)
        ? written.name
        : undefined;
    const local = ts.isVariableDeclaration(holder)
      ? holder
      : target !== undefined && ts.isIdentifier(target)
        ? resolve(target)?.declarations?.[0]
        : undefined;
    if (field === undefined && local === undefined) return false;
    const isIt = (node: ts.Node): boolean => {
      if (local !== undefined) return ts.isIdentifier(node) && resolve(node)?.declarations?.[0] === local;
      const taken = takenFrom(node);
      return taken !== undefined && isThis(taken.owner) && taken.name === field;
    };
    // Every place it is written, and not only what the first render surely comes to.
    const isCaughtIn = (node: ts.Node): boolean => {
      if (isIt(node)) {
        const use = promiseOf(node);
        if (use.isHandled || (ts.isAwaitExpression(use.at.parent) && isInATry(use.at))) return true;
      }
      return ts.forEachChild(node, (child) => isCaughtIn(child) || undefined) ?? false;
    };
    return local === undefined ? chain.some(isCaughtIn) : isCaughtIn(functionAround(local) ?? local.getSourceFile());
  };

  const failsLater = (node: ts.Node, fails: (use: ts.Node) => boolean): boolean => {
    let at = node;
    while (
      ts.isParenthesizedExpression(at.parent) ||
      ts.isAsExpression(at.parent) ||
      ts.isNonNullExpression(at.parent)
    ) {
      at = at.parent;
    }
    // `window.matchMedia?.("print")` answers `undefined` as well.
    while (ts.isOptionalChain(at.parent) && at.parent.expression === at) at = at.parent;
    const holder = ts.isBindingElement(node) ? node : at.parent;
    // `const { matchMedia = fake } = window` has something to call.
    if (ts.isBindingElement(holder) && holder.initializer !== undefined) return false;
    const uses =
      ts.isBindingElement(holder) || (ts.isVariableDeclaration(holder) && holder.initializer === at)
        ? ts.isIdentifier(holder.name) && !isWrittenAfter(holder.name, holder.end, resolve, true)
          ? usesOf(holder)
          : []
        : ts.isPropertyDeclaration(holder) && fields.get(memberName(holder) ?? "") === holder && !isReplaced(holder)
          ? (members.get(memberName(holder) ?? "") ?? [])
          : [];
    return uses.some((use) => fails(use) && !isCaught(use));
  };

  return {
    shows,
    isCaught,
    failsLater,
    propsRead: () => [...props.keys()].sort(),
    showsField: (name) => {
      const field = fields.get(name);
      return field !== undefined && !crosses(field) && (members.get(name) ?? []).some((use) => shows(use));
    },
    callsProp: (name, ofAsync) =>
      once(cls, `call of ${name}${ofAsync ? ", async" : ""}`, () => {
        const { calls, passes } = usesOfProp(name, ofAsync);
        return (
          calls.length > 0 ||
          passes.some(
            (one) => first.callsProp(one.parent.parent.tagName, one.name.getText(), ofAsync) && showsTagOf(one),
          )
        );
      }),
    showsAnswerOf: (name, path) =>
      once(cls, ["answer of", name, ...path].join("."), () => {
        const { calls, passes } = usesOfProp(name, false, true);
        return (
          calls.some((call) => shows(call, path)) ||
          passes.some(
            (one) => first.showsAnswerOf(one.parent.parent.tagName, one.name.getText(), path) && showsTagOf(one),
          )
        );
      }),
    showsProp: (name, path) =>
      once(cls, [`props.${name}`, ...path].join("."), () =>
        (props.get(name) ?? []).some((use) => isInTime(use) && shows(use, path)),
      ),
  };
}

function add<T>(to: Map<string, T[]>, name: string, node: T): void {
  const known = to.get(name);
  if (known === undefined) to.set(name, [node]);
  else known.push(node);
}

/** `owner.name`, `owner["name"]`, `owner[0]`, or the `name` of `const { name } = owner`. */
export function takenFrom(node: ts.Node): { owner: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { owner: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node)) {
    const key = node.argumentExpression;
    const isWritten = ts.isStringLiteralLike(key) || ts.isNumericLiteral(key);
    return isWritten ? { owner: node.expression, name: key.text } : undefined;
  }
  if (!ts.isBindingElement(node) || node.dotDotDotToken !== undefined) return undefined;
  const declared = node.parent.parent;
  if (!ts.isObjectBindingPattern(node.parent) || !ts.isVariableDeclaration(declared)) return undefined;
  return declared.initializer === undefined
    ? undefined
    : { owner: declared.initializer, name: keyOf(node.propertyName ?? node.name) };
}

/** A property's name as it is read, `width` for `"width"` too. */
function keyOf(name: ts.PropertyName | ts.BindingName): string {
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)
    ? name.text
    : name.getText();
}

/** Where in what this binding takes the value is, or `undefined` where it takes something else. */
function afterTaking(element: ts.BindingElement, index: number, path: Path): Path | undefined {
  const [outermost, ...rest] = path;
  if (outermost === undefined) return path;
  if (ts.isArrayBindingPattern(element.parent)) {
    // Which one of what a call made of it is not known.
    if (outermost === MARKUP) return element.dotDotDotToken === undefined ? undefined : path;
    if (element.dotDotDotToken !== undefined) return Number(outermost) >= index ? allOf(path) : undefined;
    return outermost === String(index) ? rest : undefined;
  }
  if (element.dotDotDotToken === undefined) {
    return keyOf(element.propertyName ?? element.name) === outermost ? rest : undefined;
  }
  const isTaken = element.parent.elements.some(
    (one) => one !== element && ts.isBindingElement(one) && keyOf(one.propertyName ?? one.name) === outermost,
  );
  return isTaken ? undefined : path;
}

/**
 * Whether a `let` is given another value further down, on a branch or not. `ifMissing`: counting a write for a
 * value that is not there, `if (!store) store = memory`, which gives only the server another.
 */
function isWrittenAfter(name: ts.Identifier, from: number, resolve: Resolver, ifMissing = false): boolean {
  const declared = name.parent;
  if (ts.isVariableDeclaration(declared) && (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) !== 0)
    return false;
  const scope = functionAround(declared) ?? declared.getSourceFile();
  return (
    ts.forEachChild(scope, function look(node): true | undefined {
      if (ts.isFunctionLike(node) && !isCalledHere(node)) return undefined;
      if (
        node.pos >= from &&
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.EqualsToken || (ifMissing && isIfMissing(node))) &&
        ts.isIdentifier(node.left) &&
        node.left.text === name.text &&
        resolve(node.left)?.declarations?.[0] === declared &&
        !isTheOtherHalf(node, from) &&
        (ifMissing || !isAskedFirst(node, name.text))
      ) {
        return true;
      }
      return ts.forEachChild(node, look);
    }) ?? false
  );
}

/** `store ??= memory`, `store ||= memory` */
function isIfMissing(write: ts.BinaryExpression): boolean {
  const operator = write.operatorToken.kind;
  return operator === ts.SyntaxKind.QuestionQuestionEqualsToken || operator === ts.SyntaxKind.BarBarEqualsToken;
}

/** `if (width === undefined) width = 800`: written on the side that has none. */
function isAskedFirst(write: ts.Node, name: string): boolean {
  for (let at = write; at.parent !== undefined && !ts.isFunctionLike(at); at = at.parent) {
    const parent = at.parent;
    if (ts.isIfStatement(parent) && at !== parent.expression && names(parent.expression, name)) {
      // `!this.isClient || width === undefined` is asked of more than the value.
      return !isOr(parent.expression);
    }
  }
  return false;
}

function names(node: ts.Node, name: string): boolean {
  if (ts.isIdentifier(node)) return node.text === name;
  return ts.forEachChild(node, (child) => names(child, name) || undefined) ?? false;
}

/** Whether a write stands in an `else` to where the value was put, or where no side goes. */
function isTheOtherHalf(write: ts.Node, from: number): boolean {
  for (let at = write; at.parent !== undefined && !ts.isFunctionLike(at); at = at.parent) {
    const parent = at.parent;
    // `catch { theme = "light" }` is for when the read threw.
    if (ts.isCatchClause(at) && ts.isTryStatement(parent)) {
      if (from > parent.tryBlock.pos && from <= parent.tryBlock.end) return true;
    }
    if (!ts.isIfStatement(parent) || at === parent.expression) continue;
    const then = parent.thenStatement;
    if (at === parent.elseStatement && from > then.pos && from <= then.end) return true;
    const answer = onTheServer(parent.expression);
    if (answer !== undefined && answer !== (at === then)) return true;
  }
  return false;
}

/** The promise this ends up in where it is written: `.then(…)` of it, or `Promise.all([…])` with it. */
function promiseOf(call: ts.Node): { at: ts.Node; isHandled: boolean } {
  let at = call;
  for (;;) {
    const parent = at.parent;
    if (ts.isPropertyAccessExpression(parent) && ts.isCallExpression(parent.parent)) {
      const isTold = parent.name.text === "then" && parent.parent.arguments.length > 1;
      if (parent.name.text === "catch" || isTold) return { at, isHandled: true };
      at = parent.parent;
      continue;
    }
    const all = ts.isArrayLiteralExpression(parent) ? parent.parent : parent;
    const how = ts.isCallExpression(all) && at !== all.expression ? all.expression.getText() : "";
    if (how === "Promise.allSettled") return { at, isHandled: true };
    if (/^Promise\.(all|any|race)$/.test(how)) at = all;
    else if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)) at = parent;
    else return { at, isHandled: false };
  }
}

function isInATry(node: ts.Node): boolean {
  for (let at = node; at.parent !== undefined && !ts.isFunctionLike(at); at = at.parent) {
    if (!ts.isTryStatement(at.parent) || at !== at.parent.tryBlock) continue;
    const caught = at.parent.catchClause;
    if (caught !== undefined && !throwsAgain(caught.block)) return true;
  }
  return false;
}

export function isAsync(fn: ts.Node): boolean {
  return ts.isFunctionLike(fn) && (ts.getCombinedModifierFlags(fn as ts.Declaration) & ts.ModifierFlags.Async) !== 0;
}

function throwsAgain(block: ts.Node): boolean {
  return (
    ts.forEachChild(block, function look(node): true | undefined {
      if (ts.isThrowStatement(node)) return true;
      return ts.isFunctionLike(node) ? undefined : ts.forEachChild(node, look);
    }) ?? false
  );
}

function isThis(node: ts.Node): boolean {
  return node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword;
}

/** Whether this use runs before the write that ends at `end`, in the same function. */
function isBefore(use: ts.Node, end: number, write: ts.Node): boolean {
  return (
    use.pos < end && functionAround(use) === functionAround(write) && use.getSourceFile() === write.getSourceFile()
  );
}

function isHook(field: ts.PropertyDeclaration): boolean {
  return field.initializer !== undefined && ts.isCallExpression(field.initializer) && isThisUse(field.initializer);
}

/** The call this name is what is called by, and nothing where it is only handed on. */
function calledAt(name: ts.Node): ts.Node[] {
  return ts.isCallExpression(name.parent) && name.parent.expression === name ? [name.parent] : [];
}

function isCalledHere(fn: ts.Node): boolean {
  return (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && invokedOnTheSpot(fn);
}

function functionAround(node: ts.Node): ts.Node | undefined {
  let at: ts.Node | undefined = node.parent;
  while (at !== undefined && !ts.isFunctionLike(at)) at = at.parent;
  return at;
}

function answersOnlyMarkup(fn: ts.Node | undefined): boolean {
  const answers: (ts.Expression | undefined)[] = [];
  const look = (node: ts.Node): void => {
    if (ts.isReturnStatement(node)) answers.push(node.expression && withoutParentheses(node.expression));
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, look);
  };
  if (fn !== undefined) ts.forEachChild(fn, look);
  const body = fn !== undefined && ts.isFunctionLike(fn) && "body" in fn ? (fn.body as ts.Node) : undefined;
  return body !== undefined && alwaysAnswers(body) && answers.every((one) => one !== undefined && isOnlyMarkup(one));
}

/** Whether this never runs to its end: `if (wide) return <b />;` answers nothing where it does. */
function alwaysAnswers(node: ts.Node | undefined): boolean {
  if (node === undefined) return false;
  if (ts.isBlock(node)) return alwaysAnswers(node.statements.at(-1));
  if (ts.isIfStatement(node)) return alwaysAnswers(node.thenStatement) && alwaysAnswers(node.elseStatement);
  if (ts.isSwitchStatement(node)) {
    const { clauses } = node.caseBlock;
    // One with nothing in it goes on to the next.
    const isFull = clauses.every(({ statements }) => statements.length === 0 || alwaysAnswers(statements.at(-1)));
    return isFull && clauses.some(ts.isDefaultClause);
  }
  return ts.isReturnStatement(node) || ts.isThrowStatement(node);
}

/** Markup, or a choice of nothing but markup. */
function isOnlyMarkup(node: ts.Expression): boolean {
  const at = withoutParentheses(node);
  return ts.isConditionalExpression(at) ? isOnlyMarkup(at.whenTrue) && isOnlyMarkup(at.whenFalse) : isMarkup(at);
}

/** `header && <header>{header}</header>`, `header ? <header>{header}</header> : null`: it is shown where there is one. */
function isShownWhereThere(node: ts.Node, asked: ts.Node): boolean {
  if (ts.isConditionalExpression(node)) return asked === node.condition && saysAgain(node.whenTrue, asked);
  return isAnd(node) && asked === node.left && saysAgain(node.right, asked);
}

/** Whether the same is written in there again, to be shown: on no branch, and not as the name of a tag or in a prop. */
function saysAgain(node: ts.Node, asked: ts.Node): boolean {
  if (node.kind === asked.kind && node.getText() === asked.getText()) return inPlace(node);
  return (
    ts.forEachChild(node, (child) => {
      if (ts.isFunctionLike(child) || ts.isJsxOpeningLikeElement(child) || ts.isJsxClosingElement(child))
        return undefined;
      if (onABranch(child) || (ts.isPropertyAccessExpression(node) && child === node.name)) return undefined;
      return saysAgain(child, asked) || undefined;
    }) ?? false
  );
}

/** A call that answers a list with all in it that was in the one it is made of. */
function keepsAll(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  const { name } = node.expression;
  // A condition of any other kind may leave it out, and so may `slice(0, 3)`.
  if (name.text === "filter") return node.arguments[0]?.getText() === "Boolean";
  return ["concat", "reverse", "toReversed", "flat"].includes(name.text);
}

/** An object with the value in it, handed on as it is. */
function holdsWhole(node: ts.Node, held: ts.Node): boolean {
  if (ts.isConditionalExpression(node)) return held !== node.condition;
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    return (
      operator === ts.SyntaxKind.QuestionQuestionToken ||
      operator === ts.SyntaxKind.BarBarToken ||
      (operator === ts.SyntaxKind.AmpersandAmpersandToken && held === node.right)
    );
  }
  if (ts.isCallExpression(node)) return isCalledHere(withoutParentheses(node.expression));
  return (
    ts.isObjectLiteralExpression(node) ||
    ts.isSpreadAssignment(node) ||
    ts.isJsxExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  );
}

function withoutParentheses(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ? withoutParentheses(node.expression) : node;
}

/** Markup, a text or a number: what `wide && <Sidebar />` shows. */
function isWrittenToShow(node: ts.Expression): boolean {
  const at = withoutParentheses(node);
  return (
    ts.isJsxElement(at) ||
    ts.isJsxSelfClosingElement(at) ||
    ts.isJsxFragment(at) ||
    ts.isLiteralExpression(at) ||
    ts.isTemplateExpression(at) ||
    ts.isConditionalExpression(at)
  );
}

function isOr(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarBarToken;
}

function isAnd(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
}

function isAssignment(operator: ts.SyntaxKind): boolean {
  return operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
}
