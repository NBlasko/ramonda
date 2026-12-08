import path from "node:path";
import ts from "typescript";
import {
  argumentsOf,
  callbackOwner,
  computedKeyOf,
  hookNamed,
  isLocalRead,
  isThisUse,
  memberName,
  positionOf,
} from "../syntax";
import { hasDecorator, heritage } from "./render-reach";
import { freshnessOf, shorten, unwrap } from "./follow-value";
import { stablePropsOf } from "./fresh-object-in-props";
import type { Rule, RuleContext } from "./rule";

/**
 * An object or array literal written into a HOOK's props — a context value, above all.
 *
 * `fresh-object-in-props` is the same fault where a parent writes it in JSX. This is where a
 * component writes it for a hook: `this.use(ThemeProvider, () => ({ conf: { dense: true } }))`.
 * Every prop is a signal, so a rebuilt object is a CHANGED prop — and for a Provider that means
 * every consumer of that key wakes, however far down the tree it sits and however unchanged the
 * contents are.
 *
 * ## Measured, not reasoned about
 *
 * A provider with two keys and a consumer reading only the first, counting the CONSUMER's renders
 * while the OTHER key moves three times:
 *
 * | the factory | renders after mount | after three unrelated changes |
 * |---|---|---|
 * | `() => ({ conf: { dense: true }, tick: this.tick })` | 1 | **4** |
 * | with `@StableProps("conf")` on the provider | 1 | **1** |
 * | `() => ({ conf: { dense: true }, tick: 0 })` — reads nothing | 1 | **1** |
 *
 * ## The third row is the whole of when this fires
 *
 * The props callback is CACHED on the signals it read: one that reads none is called once, at
 * mount, and a literal inside it then keeps one identity for the life of the component — which is
 * not a fault at all and must not be reported. So this asks two things, and needs both: a literal
 * among the props, and a REACTIVE read somewhere in the callback that can make it run again.
 *
 * A reactive read is `@state` or `@compute` on this class or a base, anything under `this.props`,
 * or a field holding another hook — all four measured. A read this cannot classify answers "not
 * reactive", which is silence, which is the contract.
 *
 * ## What is deliberately NOT reported
 *
 * **A key the hook DECLARED with `@StableProps`.** The same reason the JSX rule skips one: the
 * declaration is the answer to this report. Read through the hook's class chain, resolved rather
 * than matched by name.
 *
 * **A hook whose class this cannot see** — one reached through a `.d.ts`, which is every installed
 * package. Declaration files carry no decorators, so `@StableProps` on `Query` is invisible from
 * outside its own source: reporting there would report the fix and there would be no way to tell.
 * `@ramonda/query` declares `key` and `invalidates` exactly this way.
 *
 * **A key written before a spread**, which may overwrite it, and **a factory whose body this cannot
 * read** — anything but an arrow or a function expression written at the call site.
 */
export interface FreshObjectInHookPropsIssue {
  /** The class writing the `use`, which is where the reader has to go. */
  component: string;
  /** The hook it is handed to, as written. */
  hook: string;
  /** The prop's name. */
  prop: string;
  kind: "object" | "array";
  /** How it is written, so the report quotes the line rather than a shape. */
  written: string;
  /** Where it is built, when that is not this line. */
  builtIn: string | undefined;
  /** What makes the callback run again — the read that keeps this from being a one-off. */
  rebuiltBecauseOf: string;
  file: string;
  line: number;
  column: number;
}

/**
 * A read that can make the props callback run again.
 *
 * The callback is cached on the signals it read, so this is the difference between a literal built
 * once at mount — which is correct, and is what `apps/playground-core` relies on — and one rebuilt
 * whenever anything the callback touches moves.
 *
 * Answers the read as WRITTEN, because the report has to name it: "rebuilt whenever `this.theme`
 * changes" is a sentence a reader can act on, where "it is reactive" is not.
 */
export function reactiveReadIn(
  body: ts.Node,
  cls: ts.ClassDeclaration,
  resolve: RuleContext["resolve"],
  outside?: ts.Node | readonly ts.Node[],
  /** Set when following a method or a getter: its owner is `this`, and these are already walked. */
  followed?: Set<ts.Node | string>,
  /**
   * Given, every place the owner or its props are used whole outside `ownerUse`'s list — handed to a
   * function whose signature does not say what it reads, or anywhere else — is handed to it, and the
   * walk does not stop at a read.
   */
  refused?: (at: ts.Node, what: "owner" | "props") => void,
): string | undefined {
  const excluded = outside === undefined ? [] : Array.isArray(outside) ? outside : [outside as ts.Node];
  const reactive = new Set<string>();
  /** `@state` alone: the own fields a rest copy reads. A `@compute` is a getter on the prototype. */
  const states = new Set<string>();
  /** `@compute`: read when a destructure names it, as `self.n` reads it. */
  const computes = new Set<string>();
  // The class ITSELF and then its bases: `heritage` answers the chain ABOVE a class, and reading
  // only that found nothing at all — a component's own `@state` is where this fires most.
  for (const declaration of [cls, ...heritage(cls, resolve)]) {
    for (const member of declaration.members) {
      if (member.name === undefined || !ts.isIdentifier(member.name)) continue;

      // A `@compute` is written as a GETTER, which is not a property declaration.
      if (hasDecorator(member, "state", resolve) || hasDecorator(member, "compute", resolve)) {
        reactive.add(member.name.text);
        if (hasDecorator(member, "state", resolve)) states.add(member.name.text);
        else computes.add(member.name.text);
        continue;
      }

      // A field holding another hook: its own props and state are signals too, and a callback
      // reading one re-runs when they move — measured, three unrelated changes, three re-runs.
      if (!ts.isPropertyDeclaration(member)) continue;
      const initializer = member.initializer;
      if (initializer !== undefined && ts.isCallExpression(initializer) && isThisUse(initializer)) {
        reactive.add(member.name.text);
      }
    }
  }

  // `this`, the parameter, or the parameter destructured — see `callbackOwner`. A followed body's
  // owner is `this` and nothing else.
  const owner = callbackOwner(body, resolve, followed === undefined);
  /** `async` functions whose walk an `await` that always runs has ended — see `look`. */
  const waited = new Set<ts.Node>();
  const walked = followed ?? new Set<ts.Node | string>([body]);
  /**
   * What a walk FOUND, beside what was walked: a getter a destructure took is walked there, its answer
   * set aside when the value is made of that binding — and `self.cur` read later must get the answer,
   * not "already walked" (fourth review).
   */
  const answers = answersOf.get(walked) ?? new Map<ts.Node | string, string | undefined>();
  answersOf.set(walked, answers);
  const remember = (key: ts.Node | string, walk: () => string | undefined): string | undefined => {
    if (answers.has(key)) return answers.get(key);
    if (walked.has(key)) return undefined;
    walked.add(key);
    const answer = walk();
    answers.set(key, answer);
    return answer;
  };
  const declaring = [cls, ...heritage(cls, resolve)];
  /**
   * A method or plain getter of the class, named through the owner: what it reads, the callback
   * reads when it calls it — `page: this.currentPage()` runs again when `currentPage` reads `@state`
   * (review of fix/trial-findings-4, item 2). The nearest declaration, as a call finds it.
   */
  const followInto = (name: string, called: boolean, fieldsOnly = false): string | undefined => {
    for (const declaration of declaring) {
      // A static member is the class's: `this.x` in an instance never reaches it.
      const named = declaration.members.filter(
        (one) =>
          memberName(one) === name &&
          !(ts.canHaveModifiers(one) && ts.getModifiers(one)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)),
      );
      if (named.length === 0) continue;
      // A method only when CALLED: `run: this.currentPage` hands it over and reads nothing. A getter
      // runs on the read itself. The one with a BODY is what runs — a setter beside the getter, or
      // overload signatures before the implementation, may be written first.
      // An arrow or function FIELD is called the same way: `currentPage = () => this.page`.
      const member = named.flatMap((one): ts.Node[] => {
        // Taken off its owner — destructured, or through the rest copy — only an own FIELD is still
        // there and still bound: a method or getter lives on the prototype, and a method called with
        // no `this` throws rather than reading anything.
        if (fieldsOnly && !ts.isPropertyDeclaration(one)) return [];
        // A getter runs on the read, whether or not what it hands back is then called.
        if (ts.isGetAccessorDeclaration(one)) return one.body === undefined ? [] : [one];
        if (!called) return [];
        if (ts.isMethodDeclaration(one)) return one.body === undefined ? [] : [one];
        if (!ts.isPropertyDeclaration(one) || one.initializer === undefined) return [];
        const value = unwrap(one.initializer);
        return ts.isArrowFunction(value) || ts.isFunctionExpression(value) ? [value] : [];
      })[0];
      if (member === undefined) return undefined;
      return remember(member, () => reactiveReadIn(member, cls, resolve, undefined, walked, refused));
    }
    return undefined;
  };
  /**
   * What a local name stands for, through `const s = self` and `const p = self.props` — however many
   * hops. Statically resolvable, so followed rather than refused.
   */
  const aliased = (expression: ts.Expression): ts.Expression => {
    let at = unwrap(expression);
    for (let hop = 0; hop < 20 && ts.isIdentifier(at); hop++) {
      const declared = resolve(at)?.declarations?.[0];
      if (declared === undefined || !ts.isVariableDeclaration(declared) || !ts.isIdentifier(declared.name)) break;
      // Only a `const`: a `let` may be written to, and the name then holds something else (eighth review).
      if (declared.initializer === undefined || !isConst(declared)) break;
      at = unwrap(declared.initializer);
    }
    return at;
  };
  /** The owner — `this`, the parameter — or a local alias of it. */
  const isOwner = (expression: ts.Expression): boolean => owner.is(aliased(expression));
  /** The member a destructured name holds: the parameter's, or a local destructure's of the owner. */
  const memberOf = (id: ts.Identifier): string | undefined => {
    const byParameter = owner.member(id);
    if (byParameter !== undefined) return byParameter;
    const declared = resolve(id)?.declarations?.[0];
    if (declared === undefined || !ts.isBindingElement(declared) || declared.dotDotDotToken !== undefined) {
      return undefined;
    }
    const holder = declared.parent.parent;
    if (!ts.isObjectBindingPattern(declared.parent)) return undefined;
    // The callback's own parameter, under a quoted or computed key too: `({ "q": h })` (eighth review).
    if (
      ts.isParameter(holder) &&
      followed === undefined &&
      argumentsOf(body as ts.SignatureDeclaration)[0] === holder
    ) {
      return keyOf(declared);
    }
    if (!ts.isVariableDeclaration(holder) || holder.initializer === undefined) return undefined;
    return isOwner(holder.initializer) || isRest(unwrap(holder.initializer)) ? keyOf(declared) : undefined;
  };
  /**
   * A rest copy of the owner: the parameter's, or a local's — `const { ...all } = self`. Its members
   * are read as the owner's are (eighth review: a local copy's hook field was not seen).
   */
  const isRest = (expression: ts.Expression): boolean => {
    if (owner.isRest(expression)) return true;
    if (!ts.isIdentifier(expression)) return false;
    const declared = resolve(expression)?.declarations?.[0];
    if (declared === undefined || !ts.isBindingElement(declared) || declared.dotDotDotToken === undefined) return false;
    const holder = declared.parent.parent;
    return ts.isVariableDeclaration(holder) && holder.initializer !== undefined && isOwner(holder.initializer);
  };
  /** The owner's props: `this.props`, `self["props"]`, a destructured `props`, or an alias of one. */
  const isProps = (expression: ts.Expression): boolean => {
    const at = aliased(expression);
    const access = memberAccess(at);
    if (access !== undefined) return access.name === "props" && (isOwner(access.on) || isRest(access.on));
    if (!ts.isIdentifier(at)) return false;
    return memberOf(at) === "props";
  };

  /**
   * What a destructure of the owner, or of its props, reads AT THE DESTRUCTURE, used or not — in the
   * parameter or in a local. Measured in core: `({ tick: _unused })` and `({ props: { page } })` ran
   * again when that state or prop moved; `({ props: _p })` did not, because `props` itself is no
   * signal; a rest copy of the owner ran again on every `@state` it copies, and one of the props on
   * none (review of fix/trial-findings-4, item 3). A getter runs when it is taken. A binding the
   * value is made of is not "beside" it.
   *
   * `path` names a local's read as written — `self.props.page`; a parameter's is its binding's name.
   */
  const readByPattern = (
    pattern: ts.ObjectBindingPattern,
    ofProps: boolean,
    path: string | undefined,
    /** A helper's parameter: its body is not read, so a hook field it takes counts — it is handed on. */
    handedOn = false,
  ): string | undefined => {
    const named = new Set<string>();
    for (const element of pattern.elements) {
      if (element.dotDotDotToken !== undefined) continue;
      const key = keyOf(element);
      if (key === undefined) continue;
      named.add(key);
      const label = path !== undefined ? `${path}.${key}` : ts.isIdentifier(element.name) ? element.name.text : key;
      // A hook field taken is the hook's reference, not a signal: what is read through it is asked
      // where the binding is used (sixth review). A helper's body is not read, so there it counts.
      const reads =
        ofProps ||
        states.has(key) ||
        computes.has(key) ||
        (handedOn && reactive.has(key)) ||
        followInto(key, false) !== undefined;
      if (reads) {
        if (!usedIn(excluded, element, resolve)) return label;
        continue;
      }
      if (key === "props" && ts.isObjectBindingPattern(element.name)) {
        const inner = readByPattern(element.name, true, path === undefined ? undefined : `${path}.props`, handedOn);
        if (inner !== undefined) return inner;
      }
    }
    // Only `@state` for the owner's copy: an own field. A field holding a hook is copied as the
    // reference, and a `@compute` is a getter on the prototype, which a copy of own members never
    // calls — measured, the copy's own keys were `props`, the `@state` fields and the hook fields. A
    // state the value is made of through the copy — `conf: ["todo", all.tick]` — is not beside it.
    const rest = pattern.elements.find((one) => one.dotDotDotToken !== undefined);
    if (rest !== undefined && !ofProps) {
      const inTheValue = readsThrough(excluded, rest, resolve);
      if ([...states].some((member) => !named.has(member) && !inTheValue.has(member))) {
        return `...${rest.name.getText()}`;
      }
    }
    return undefined;
  };

  /**
   * Whether the owner or its props, handed whole to a function, are read there. Only the function's
   * SIGNATURE is asked: a parameter that destructures them names what it reads, at the call, and is
   * read as the callback's own destructure is. Anything else — a parameter that takes them whole, or
   * a function nothing here can name — is counted as a read, and is refused by
   * `owner-handed-on-in-hook-props`: what a function does with an owner it was given is a question no
   * static reading answers (six review rounds of following bodies, measured: it does not converge).
   */
  const handOn = (at: ts.CallExpression | ts.NewExpression, index: number, as: "owner" | "props"): boolean => {
    // The owner as `this` of its own method — `self.label.call(self)`, `.apply(self)`, `.bind(self)()`:
    // the member read off the owner is followed with `this` kept, so nothing is hidden (eighth review).
    if (as === "owner" && index === 0 && ownMethodCalledOn(at)) return false;
    const shape = handing(at, index, resolve);
    if (shape.kind === "unreceived") return false;
    // A key only known at run time names nothing, for the props as for the owner (tenth review).
    if (shape.kind === "declared" && !hasDynamicKey(shape.pattern) && (as === "props" || declares(shape.pattern))) {
      return readByPattern(shape.pattern, as === "props", undefined, true) !== undefined;
    }
    refused?.(at, as);
    return true;
  };
  /** `x.call(…)`, `x.apply(…)` or `x.bind(…)` of the library, where `x` is an own method read off the owner. */
  const ownMethodCalledOn = (at: ts.CallExpression | ts.NewExpression): boolean => {
    const callee = unwrap(at.expression);
    if (
      !ts.isCallExpression(at) ||
      !ts.isPropertyAccessExpression(callee) ||
      !["call", "apply", "bind"].includes(callee.name.text) ||
      !isLibraryMember(callee.name, resolve)
    ) {
      return false;
    }
    // `.bind(self)` only when the bound function is called at once, where the walk follows it; kept or
    // handed on, it runs out of sight (ninth review).
    if (callee.name.text === "bind") {
      const { outer, parent } = outerOf(at);
      if (!ts.isCallExpression(parent) || parent.expression !== outer) return false;
    }
    const access = memberAccess(unwrap(callee.expression));
    if (access === undefined || !(isOwner(access.on) || isRest(access.on))) return false;
    // The nearest class that names it, as a read finds it: a subclass's field hides the base's method
    // (twelfth review).
    const named = declaring
      .map((one) => one.members.filter((member) => memberName(member) === access.name))
      .find((members) => members.length > 0);
    return (
      named?.some((member) => {
        if (ts.isMethodDeclaration(member)) return member.body !== undefined;
        if (!ts.isPropertyDeclaration(member) || member.initializer === undefined) return false;
        const value = unwrap(member.initializer);
        return ts.isArrowFunction(value) || ts.isFunctionExpression(value);
      }) === true
    );
  };
  /**
   * Whether a helper's destructured parameter says, by itself, everything it reads off the owner. Each
   * key must be one of: a `@state` or `@compute`, a getter, a plain field holding a value, or `props`
   * destructured in turn. Anything else — a rest copy, which carries every hook field on, `props` taken
   * whole, a method, a field holding a function, a hook, or what a call made, a key this class does not
   * have or one only known at run time — hands on something whose reads are in the helper's body
   * (seventh review; the rest copy and the plain field holding functions, eleventh).
   */
  const declares = (pattern: ts.ObjectBindingPattern): boolean =>
    pattern.elements.every((element) => {
      if (element.dotDotDotToken !== undefined) return false;
      const key = keyOf(element);
      if (key === undefined) return false;
      if (key === "props") return ts.isObjectBindingPattern(element.name) && !hasDynamicKey(element.name);
      if (states.has(key) || computes.has(key)) return true;
      // The nearest class that has it, as a read finds it; a setter beside a getter is not what is read,
      // wherever it is written (eighth review).
      const named = declaring
        .map((one) =>
          one.members.filter(
            (member) =>
              memberName(member) === key &&
              !ts.isSetAccessorDeclaration(member) &&
              !(
                ts.canHaveModifiers(member) &&
                ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
              ),
          ),
        )
        .find((members) => members.length > 0);
      if (named === undefined) return false;
      if (named.some(ts.isGetAccessorDeclaration)) return true;
      const member = named[0];
      if (!ts.isPropertyDeclaration(member) || reactive.has(key)) return false;
      return member.initializer !== undefined && holdsValuesOnly(member.initializer);
    });

  /** The object literals the callback hands back — its bag. A followed body has none. */
  const bags = followed === undefined ? returnedObjects(body, resolve) : [];
  /** Whether the code at a node runs while the callback does — see `functionRuns`. */
  const codeRuns = (node: ts.Node): boolean => {
    const around = enclosingFunction(node);
    return around === undefined || around === body || !ts.isFunctionLike(around) ? true : functionRuns(around);
  };
  const deciding = new Map<ts.Node, boolean>();
  /**
   * Whether a function written in the callback runs while it does. A closed list, not a model of the
   * program (seven review rounds of modelling did not converge): it does NOT run when it is a value in
   * the bag — however deep, in an object, an array or the markup, and through `Object.keys` — or when
   * every use of the local that holds it does not run it; it DOES run everywhere else, called or not.
   */
  const functionRuns = (fn: ts.Node): boolean => {
    const known = deciding.get(fn);
    if (known !== undefined) return known;
    deciding.set(fn, true);
    // A getter written in the bag runs when the bag is read, and what it calls runs with it (tenth review).
    if (ts.isGetAccessorDeclaration(fn) && ts.isObjectLiteralExpression(fn.parent)) return true;
    const named = ts.isFunctionDeclaration(fn) ? fn : undefined;
    const runs =
      named !== undefined
        ? named.name === undefined || referencesOf(named, named.name, resolve).some((one) => valueRuns(one))
        : valueRuns(fn);
    deciding.set(fn, runs);
    return runs;
  };
  /**
   * Whether the function a node holds is run: called or handed to a call, where that code runs; not in
   * the bag, nor under `void`, a statement on its own or a comparison; through a local, when a use of
   * the local runs it; and anywhere else, where that code runs.
   */
  const valueRuns = (node: ts.Node, depth = 0): boolean => {
    const at = chosenFrom(node);
    const around = at.parent;
    if (
      ((ts.isCallExpression(around) || ts.isNewExpression(around)) &&
        around.arguments?.includes(at as ts.Expression) &&
        !readsKeysOnly(around, resolve)) ||
      (ts.isCallExpression(around) && around.expression === at) ||
      (ts.isPropertyAccessExpression(around) && around.expression === at)
    ) {
      return codeRuns(around);
    }
    if (ts.isVoidExpression(around) || ts.isExpressionStatement(around) || isComparison(around, at)) return false;
    if (inBag(at, bags, resolve)) return false;
    // Held by a local — itself, or inside an object or an array it holds: it runs when a use of the
    // local runs it. `const opts = { run }` put in the bag does not (tenth review).
    const root = heldIn(at);
    const holder = root.parent;
    if (ts.isVariableDeclaration(holder) && holder.initializer === root && ts.isIdentifier(holder.name) && depth < 20) {
      const name = holder.name;
      return referencesOf(holder, name, resolve).some((one) => valueRuns(one, depth + 1));
    }
    return codeRuns(at);
  };
  /**
   * The owner, or its props, used whole: the closed list of what a callback may do with one. A member
   * read off it, a destructure or an alias of it, a spread, a comparison and `void` are read where they
   * are; a value in the bag, at any depth, is the hook's to read later; handed to a function, its signature is asked (`handOn`). Anything else — `self ?? x`,
   * `[self]`, `({ tick } = self)`, `return self` — hides what is read, so it is counted, and refused
   * (seventh review: the positions this did not list were found one by one).
   */
  const ownerUse = (node: ts.Node, as: "owner" | "props"): string | undefined => {
    const { outer, parent } = outerOf(node);
    if (
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === outer
    ) {
      if (as === "props") return ts.isIdentifier(node) ? node.text : parent.getText();
      // A key only known at run time may read any `@state` or run any getter (eighth review).
      if (ts.isElementAccessExpression(parent) && isDynamicKey(parent)) {
        refused?.(parent, as);
        return parent.getText();
      }
      return undefined;
    }
    // A destructure names what it reads, unless a key is only known at run time; an alias is a `const`.
    if (ts.isVariableDeclaration(parent) && parent.initializer === outer) {
      const allowed = ts.isObjectBindingPattern(parent.name)
        ? !hasDynamicKey(parent.name)
        : ts.isIdentifier(parent.name) && isConst(parent);
      if (allowed) return undefined;
    }
    // A spread into the bag copies every `@state` — a read. Anywhere else the copy carries the hook
    // fields on, out of sight: refused (ninth review). A copy of the props holds values only.
    // Into markup as into an object (twelfth review).
    if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent) || ts.isJsxSpreadAttribute(parent)) {
      if (as === "props") return undefined;
      if (inBag(parent.parent, bags, resolve, false)) return states.size > 0 ? node.getText() : undefined;
      const where = expressionAround(parent, bags);
      refused?.(where, as);
      return brief(where);
    }
    if (ts.isVoidExpression(parent) || isComparison(parent, outer)) return undefined;
    // A value in the bag is handed to the hook, which reads through it later, as a context does with
    // `form: this` — the callback reads nothing (the gate: `@ramonda/form`'s provider).
    if (inBag(outer, bags, resolve, false)) return undefined;
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.includes(outer as ts.Expression)
    ) {
      const index = parent.arguments.indexOf(outer as ts.Expression);
      return handOn(parent, index, as) ? shorten(parent) : undefined;
    }
    const where = expressionAround(parent, bags);
    refused?.(where, as);
    return brief(where);
  };

  /**
   * A call through the owner to a function the walk cannot follow: `self.tools.run()`, `self.made.read()`,
   * `self.m().run()`. A closed list (eleventh review): an own method or function field called off the
   * owner is followed, the library's own members run nothing of ours, and a chain through the props or a
   * hook is a read already; any other call runs code out of sight. Reached through a name too — a
   * destructured `tools.run()`, `const t = self.tools; t.run()` (twelfth review).
   */
  const callsOutOfSight = (call: ts.CallExpression): boolean => {
    const callee = unwrap(call.expression);
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false;
    const on = unwrap(callee.expression);
    // Called straight off the owner: followed into.
    if (isOwner(on) || isRest(on)) return false;
    // The library's own member — not `.call`, `.apply` or `.bind`, which run what they are read off,
    // unless that is an own method called with the owner kept (`ownMethodCalledOn`).
    if (ts.isPropertyAccessExpression(callee) && isLibraryMember(callee.name, resolve)) {
      if (!["call", "apply", "bind"].includes(callee.name.text)) return false;
      const target = memberAccess(on);
      if (target !== undefined && (isOwner(target.on) || isRest(target.on))) return false;
    }
    // Down the chain to its root, remembering the member taken straight off it.
    let at: ts.Expression = on;
    let first: string | undefined;
    let rooted = false;
    for (let hop = 0; hop < 50; hop++) {
      at = unwrap(at);
      if (isOwner(at) || isRest(at)) break;
      if (ts.isIdentifier(at)) {
        // A name a destructure of the owner took is that member; a `const` stands for what it holds.
        const member = memberOf(at);
        if (member !== undefined) {
          first = member;
          rooted = true;
          break;
        }
        const held = aliased(at);
        if (held === at) return false;
        at = held;
        continue;
      }
      if (ts.isCallExpression(at) || ts.isNonNullExpression(at)) {
        at = at.expression;
        continue;
      }
      const access = memberAccess(at);
      if (access === undefined && !ts.isElementAccessExpression(at)) return false;
      first = access?.name;
      at = (at as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression;
    }
    if (!rooted && !(isOwner(at) || isRest(at))) return false;
    if (first === "props") return false;
    return first === undefined || !reactive.has(first) || states.has(first) || computes.has(first);
  };

  let found: string | undefined;
  (function look(node: ts.Node): void {
    // Collecting what is refused walks everything; answering stops at the first read.
    if (found !== undefined && refused === undefined) return;
    // An `async` function walked — an own method, or one written in the callback — runs only up to an
    // `await` that is a statement of its body: the one place an `await` always runs first. Any other
    // `await` may not, and the walk goes on.
    const around = enclosingFunction(node);
    // A function DECLARED after it is hoisted, and runs where it is called: asked as any function is.
    if (around !== undefined && waited.has(around) && !ts.isFunctionDeclaration(node)) return;
    if (around !== undefined && waitsHere(node, around)) {
      look(ts.isAwaitExpression(node) ? node.expression : (node as ts.ForOfStatement).expression);
      waited.add(around);
      return;
    }
    // A read INSIDE the value is what the value is made of: `key: ["todo", self.props.id]` differs
    // whenever `id` does, which is the point of it. Only a read elsewhere can run the callback again
    // and rebuild the value with nothing in it changed.
    if (excluded.includes(node)) return;
    // A function that does not run while the callback does — see `functionRuns` — reads nothing here;
    // a method's computed key is read all the same, while the bag is built.
    if (node !== body && isFunctionNode(node) && !functionRuns(node)) {
      const key = computedKeyOf(node);
      if (key !== undefined) look(key);
      return;
    }
    // A default belongs to its binding: `{ page = self.tick }` with the value made of `page` is made
    // of the default too.
    if (ts.isBindingElement(node) && node.initializer !== undefined && usedIn(excluded, node, resolve)) return;
    // A local destructure of the owner or of its props reads what it names, here. Collecting what is
    // refused, the walk goes on into its defaults and computed keys (eleventh review).
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer !== undefined) {
      const source = unwrap(node.initializer);
      // A key only known at run time, at any depth, hides what is read: refused (ninth review: a signal
      // named beside it ended the walk before the refusal was reached).
      if ((isOwner(source) || isRest(source) || isProps(source)) && hasDynamicKey(node.name)) {
        if (isOwner(source) || isRest(source)) refused?.(node, "owner");
        found = brief(node);
        if (refused === undefined) return;
      } else {
        const read =
          isOwner(source) || isRest(source)
            ? readByPattern(node.name, false, source.getText())
            : isProps(source)
              ? readByPattern(node.name, true, source.getText())
              : undefined;
        if (read !== undefined) {
          found = read;
          if (refused === undefined) return;
        }
      }
    }
    // The props, and the owner, used whole — see `ownerUse`.
    if (
      isProps(node as ts.Expression) &&
      (ts.isIdentifier(node) ? isLocalRead(node) : memberAccess(node) !== undefined)
    ) {
      const read = ownerUse(node, "props");
      if (read !== undefined) found = read;
      return;
    }
    if (
      (node.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(node) && isLocalRead(node))) &&
      (isOwner(node as ts.Expression) || isRest(node as ts.Expression))
    ) {
      const read = ownerUse(node, "owner");
      if (read !== undefined) {
        found = read;
        return;
      }
    }
    // A name a destructure of the owner took: a signal was read where it was taken — `readByPattern`
    // asks that once, so a later use of it reads nothing more (fourth review). A field it took runs
    // when called.
    if (ts.isIdentifier(node) && isLocalRead(node)) {
      const member = memberOf(node);
      // A hook field it took is read where it is USED — and not inside a function handed over.
      if (member !== undefined && reactive.has(member) && !states.has(member) && !computes.has(member)) {
        found = node.text;
        return;
      }
      const call = member === undefined ? undefined : callOf(node);
      if (member !== undefined && call !== undefined && followInto(member, true, true) !== undefined) {
        found = call.getText();
        return;
      }
    }
    // A function the walk cannot follow, called through the owner — see `callsOutOfSight`. Counted as a
    // read, and refused; its arguments are walked as any are.
    if (ts.isCallExpression(node) && callsOutOfSight(node)) {
      refused?.(node, "owner");
      found = node.getText();
      if (refused === undefined) return;
    }
    // A member through the owner, an alias of it or the parameter's rest copy — `.x`, `.#x`, `["x"]`.
    // A signal is read; a method called or a getter read is followed into, but not as an
    // assignment's target, which runs the setter. Named as written, a call with its arguments.
    const access = memberAccess(node);
    const viaOwner = access !== undefined && isOwner(access.on);
    if (access !== undefined && (viaOwner || isRest(access.on))) {
      if (reactive.has(access.name)) {
        found = node.getText();
        return;
      }
      if (!isAssignedTo(node)) {
        const call = callOf(node);
        // `.call(x)`, `.apply(x)` and `.bind(x)()` make `x` the method's `this`: unless `x` is the owner,
        // only a field — an arrow, which keeps its own — still reads through the owner.
        const rebound = thisArgOf(node);
        const keepsOwner = rebound === undefined || (rebound !== null && isOwner(rebound));
        if (followInto(access.name, call !== undefined, !viaOwner || !keepsOwner) !== undefined) {
          found = (call ?? node).getText();
          return;
        }
      }
    }
    ts.forEachChild(node, look);
  })(body);
  // The parameter destructured with a key only known at run time, at any depth: refused, whatever else
  // the walk found (ninth review).
  const parameter = followed === undefined && ts.isFunctionLike(body) ? argumentsOf(body)[0] : undefined;
  if (parameter !== undefined && ts.isObjectBindingPattern(parameter.name) && hasDynamicKey(parameter.name)) {
    refused?.(parameter, "owner");
    return found ?? brief(parameter);
  }
  if (found !== undefined) return found;

  // The parameter destructured reads what it names AT THE CALL — see `readByPattern`. Asked last, so
  // a read written out still names itself.
  if (parameter !== undefined && ts.isObjectBindingPattern(parameter.name)) {
    return readByPattern(parameter.name, false, undefined);
  }
  return undefined;
}

/** The props bag a callback hands back, when it hands back one this can read. */
export function bagOf(factory: ts.Expression): ts.ObjectLiteralExpression | undefined {
  if (!ts.isArrowFunction(factory) && !ts.isFunctionExpression(factory)) return undefined;

  const body = factory.body;
  if (!ts.isBlock(body)) {
    const returned = ts.isParenthesizedExpression(body) ? body.expression : body;
    return ts.isObjectLiteralExpression(returned) ? returned : undefined;
  }

  let found: ts.ObjectLiteralExpression | undefined;
  (function look(node: ts.Node): void {
    if (found !== undefined) return;
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      const returned = ts.isParenthesizedExpression(node.expression) ? node.expression.expression : node.expression;
      if (ts.isObjectLiteralExpression(returned)) found = returned;
      return;
    }
    ts.forEachChild(node, look);
  })(body);
  return found;
}

/**
 * Whether the hook's own source is in front of us.
 *
 * A `.d.ts` carries no decorators, so `@StableProps` on an installed hook cannot be seen from
 * outside the package that wrote it — and a rule that cannot tell a missing declaration from an
 * invisible one may not report either.
 */
function declarationIsReadable(hook: ts.Expression, resolve: RuleContext["resolve"]): boolean {
  const declaration = resolve(hook)?.declarations?.[0];
  if (declaration === undefined) return false;
  const file = declaration.getSourceFile();
  return !file.isDeclarationFile && !file.fileName.includes("node_modules");
}

export const freshObjectInHookProps = {
  id: "fresh-object-in-hook-props",

  report: {
    severity: "error",
    reportedWhen:
      "a hook — a context Provider above all — is handed an object or array built inside its props callback, where the callback also reads something reactive, so the value is rebuilt and every consumer of that key wakes with contents that did not change",
    alsoReportedAs: "RMD022",
    heading: (found) => `${found.length} hook prop(s) rebuilt when the callback runs again:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}> gives ${issue.hook} a new ${issue.kind} for \`${issue.prop}\`${
        issue.builtIn === undefined ? "" : `, built in ${issue.builtIn}`
      }, every time ${issue.rebuiltBecauseOf} changes — so everything reading \`${issue.prop}\` wakes with contents that did not move.`,
    ],
    advice:
      "A hook's props are signals, so a rebuilt object is a CHANGED prop. For a context Provider\n" +
      "that reaches every consumer of the key, however far down the tree it sits: measured, a\n" +
      "consumer reading one key rendered four times over three changes to a DIFFERENT key.\n\n" +
      "The callback itself is not the problem — it is cached on the signals it reads, and one that\n" +
      "reads none is called once at mount, so a literal inside it keeps one identity forever. This\n" +
      "is reported only where the callback also reads something that can make it run again.\n\n" +
      "The fix is on the HOOK, which is the thing that knows whether a prop is a value or an\n" +
      'identity: `@StableProps("conf")`. The framework then hands back the identity it already had\n' +
      "while the contents match, and consumers stay asleep.\n\n" +
      "A context Provider is not a class you wrote, so it takes the declaration where the context is\n" +
      "CREATED:\n\n" +
      "    const [ConfProvider, ConfConsumer] = createContext(\n" +
      "      { conf: { dense: false } },\n" +
      '      { stableProps: ["conf"] },\n' +
      "    );\n\n" +
      "Or move the value out of the callback entirely — a `@compute` gives you the same object back\n" +
      "until something it reads changes, which is exactly what a consumer needs.\n\n",
  },

  read(cls, { self, resolve }) {
    const found: FreshObjectInHookPropsIssue[] = [];

    for (const member of cls.members) {
      if (!ts.isPropertyDeclaration(member)) continue;
      const call = member.initializer;
      if (call === undefined || !ts.isCallExpression(call) || !isThisUse(call)) continue;
      if (call.arguments.length < 2) continue;

      const hook = hookNamed(call.arguments[0]);
      const bag = bagOf(call.arguments[1]);
      if (bag === undefined) continue;
      // An installed hook can be judged only where its package's graph says what it declared — a
      // missing declaration and an invisible one are otherwise the same, and neither may be reported.
      if (!declarationIsReadable(hook, resolve) && resolve.installedStableProps(hook) === undefined) continue;

      const settled = stablePropsOf(hook, resolve);
      // Everything up to the last spread may be overwritten by it, exactly as in JSX.
      const lastSpread = bag.properties.reduce(
        (at, property, index) => (ts.isSpreadAssignment(property) ? index : at),
        -1,
      );

      for (const [index, property] of bag.properties.entries()) {
        if (index < lastSpread) continue;

        const name = property.name;
        if (name === undefined || !ts.isIdentifier(name)) continue;
        if (settled.has(name.text)) continue;

        const written = ts.isPropertyAssignment(property)
          ? property.initializer
          : ts.isShorthandPropertyAssignment(property)
            ? property.name
            : undefined;
        if (written === undefined) continue;

        const built = freshnessOf(written, resolve, 0);
        if (built === undefined) continue;

        // Asked per prop, and only once a literal has been found: what can rebuild THIS value is a
        // reactive read outside it — see `reactiveReadIn`.
        // The value, and — when it is a local built in the callback, `const key = [...]; return { key }`
        // — that local's initialiser: what it reads is what it is made of too. Found by review.
        // Followed through every local it is built from, however many deep: `const id = …; const key =
        // [id]` is one value made of `id`. The second review found one local was not enough.
        const madeOf: ts.Node[] = [written];
        const inCallback = (node: ts.Node) => {
          for (let at: ts.Node | undefined = node; at !== undefined; at = at.parent)
            if (at === call.arguments[1]) return true;
          return false;
        };
        // Of a destructure, only what the binding is taken from: the matching element of an array or
        // object written there, or — for anything else — the source itself; what the pattern takes
        // BESIDE it is asked by `readByPattern`. Excluding the whole initialiser hid `page` in
        // `const { id, page } = self.props` and `self.tick` in `const [id, t] = [self.props.id,
        // self.tick]` (review of fix/trial-findings-4, item 1).
        const followed = new Set<ts.Node>();
        for (let index = 0; index < madeOf.length && index < 50; index++) {
          (function locals(node: ts.Node): void {
            if (ts.isIdentifier(node)) {
              const declared = resolve(node)?.declarations?.[0];
              const part = declared === undefined ? undefined : sourceOfBinding(declared);
              if (
                declared !== undefined &&
                part !== undefined &&
                inCallback(part.declaration) &&
                !followed.has(declared)
              ) {
                followed.add(declared);
                if (!madeOf.includes(part.value)) madeOf.push(part.value);
                // A default is what the binding is when the source has none.
                if (ts.isBindingElement(declared) && declared.initializer !== undefined) {
                  if (!madeOf.includes(declared.initializer)) madeOf.push(declared.initializer);
                }
              }
            }
            ts.forEachChild(node, locals);
          })(madeOf[index]);
        }
        const rebuiltBecauseOf = reactiveReadIn(call.arguments[1], cls, resolve, madeOf);
        if (rebuiltBecauseOf === undefined) continue;

        found.push({
          component: self.name,
          hook: hook.getText(),
          prop: name.text,
          kind: built.kind,
          written: shorten(written),
          builtIn: built.builtIn,
          rebuiltBecauseOf,
          ...positionOf(property),
        });
      }
    }

    return found;
  },
} as const satisfies Rule<FreshObjectInHookPropsIssue>;

/**
 * Where a local's value comes from, for `madeOf`: a plain `const id = …` is its initialiser; a
 * binding in a destructure is the matching element when the source is written out there, and
 * otherwise the source itself.
 */
function sourceOfBinding(
  declared: ts.Declaration,
): { declaration: ts.VariableDeclaration; value: ts.Node } | undefined {
  if (ts.isVariableDeclaration(declared)) {
    return declared.initializer === undefined ? undefined : { declaration: declared, value: declared.initializer };
  }
  if (!ts.isBindingElement(declared)) return undefined;
  const pattern = declared.parent;
  const holder = pattern.parent;
  // A nested pattern is followed as its outermost source, as before.
  if (!ts.isVariableDeclaration(holder) || holder.initializer === undefined) {
    let at: ts.Node = declared;
    while (ts.isBindingElement(at) || ts.isObjectBindingPattern(at) || ts.isArrayBindingPattern(at)) at = at.parent;
    return ts.isVariableDeclaration(at) && at.initializer !== undefined
      ? { declaration: at, value: at.initializer }
      : undefined;
  }
  const source = unwrap(holder.initializer);
  if (ts.isArrayBindingPattern(pattern)) {
    const index = pattern.elements.indexOf(declared);
    // A rest binding is made of every element from its index on, so it keeps the whole source.
    if (
      declared.dotDotDotToken === undefined &&
      ts.isArrayLiteralExpression(source) &&
      !source.elements.some(ts.isSpreadElement)
    ) {
      const element = source.elements[index];
      return element === undefined ? undefined : { declaration: holder, value: element };
    }
    return { declaration: holder, value: holder.initializer };
  }
  // Matched by what the key IS, not how it is written: `"id"`, `["id"]` and `id` are one key (seventh
  // review: a quoted key matched nothing, and the whole source was taken as made of).
  const key = keyOf(declared);
  if (ts.isObjectLiteralExpression(source)) {
    const property = source.properties.find(
      (one): one is ts.PropertyAssignment | ts.ShorthandPropertyAssignment =>
        (ts.isPropertyAssignment(one) || ts.isShorthandPropertyAssignment(one)) &&
        key !== undefined &&
        propertyKey(one.name) === key,
    );
    if (property !== undefined && !source.properties.some(ts.isSpreadAssignment)) {
      return {
        declaration: holder,
        value: ts.isPropertyAssignment(property) ? property.initializer : property.name,
      };
    }
    return { declaration: holder, value: holder.initializer };
  }
  return { declaration: holder, value: holder.initializer };
}

/**
 * Whether a name this binding declares — itself, or any a nested pattern under it declares — is read
 * inside any of these nodes: what a value is made of.
 */
function usedIn(nodes: readonly ts.Node[], binding: ts.BindingElement, resolve: RuleContext["resolve"]): boolean {
  const declared: ts.Node[] = [];
  (function collect(at: ts.BindingElement): void {
    declared.push(at);
    if (!ts.isIdentifier(at.name)) for (const inner of at.name.elements) if (ts.isBindingElement(inner)) collect(inner);
  })(binding);
  let used = false;
  for (const node of nodes) {
    (function look(at: ts.Node): void {
      if (used) return;
      if (ts.isIdentifier(at) && resolve(at)?.declarations?.some((one) => declared.includes(one))) {
        used = true;
        return;
      }
      ts.forEachChild(at, look);
    })(node);
  }
  return used;
}

/** The members read off this rest copy inside these nodes: `all.tick` in `conf: ["todo", all.tick]`. */
function readsThrough(
  nodes: readonly ts.Node[],
  rest: ts.BindingElement,
  resolve: RuleContext["resolve"],
): Set<string> {
  const read = new Set<string>();
  for (const node of nodes) {
    (function look(at: ts.Node): void {
      // `.x` and `["x"]` alike (tenth review).
      const access = memberAccess(at);
      if (access !== undefined && ts.isIdentifier(access.on) && resolve(access.on)?.declarations?.includes(rest)) {
        read.add(access.name);
      }
      ts.forEachChild(at, look);
    })(node);
  }
  return read;
}

/** The parent past any parentheses, casts and `!` — what the expression is really handed to. */
function outerOf(node: ts.Node): { outer: ts.Node; parent: ts.Node } {
  let outer = node;
  while (
    ts.isParenthesizedExpression(outer.parent) ||
    ts.isAsExpression(outer.parent) ||
    ts.isSatisfiesExpression(outer.parent) ||
    ts.isNonNullExpression(outer.parent) ||
    ts.isTypeAssertionExpression(outer.parent)
  ) {
    outer = outer.parent;
  }
  return { outer, parent: outer.parent };
}

/** What each walk found, by the set of what it walked — see `remember`. */
const answersOf = new WeakMap<Set<ts.Node | string>, Map<ts.Node | string, string | undefined>>();

/** What receives the owner or its props handed to a function — see `handing`. */
export type Handing =
  | { kind: "declared"; pattern: ts.ObjectBindingPattern }
  | { kind: "unreceived" }
  | { kind: "refused"; because: string };

/**
 * What a function the owner or its props are handed to — argument `index` of `at` — receives them as.
 *
 * - `declared`: its parameter destructures them, so its signature names what it reads, at the call.
 * - `unreceived`: nothing receives them — a class with no constructor anywhere up its chain, or a
 *   parameter list that ends before them and never reads `arguments`.
 * - `refused`: anything else — a parameter that takes them whole, a rest parameter, `arguments`, a
 *   spread before them, `.apply`, `.bind`, `.call` making them its `this`, a function nothing here
 *   can name, one held in a `let`, a field that is not `readonly`, an object or a method, or one declared without
 *   a body.
 */
export function handing(
  at: ts.CallExpression | ts.NewExpression,
  index: number,
  resolve: RuleContext["resolve"],
): Handing {
  if (at.arguments?.slice(0, index).some((one) => ts.isSpreadElement(one))) {
    return { kind: "refused", because: "a spread before it moves where it lands" };
  }
  let callee = unwrap(at.expression);
  let position = index;
  // `.call` — the library's, not a method of that name — shifts the arguments by one.
  if (
    ts.isCallExpression(at) &&
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "call" &&
    isLibraryMember(callee.name, resolve)
  ) {
    callee = unwrap(callee.expression);
    position = index - 1;
    if (position < 0) return { kind: "refused", because: "it becomes the function's `this`" };
  }
  const behind = functionBehind(callee, at, resolve);
  if (behind === "nothing") return { kind: "unreceived" };
  if (behind === undefined) return { kind: "refused", because: "nothing here can read the function" };
  const parameters = argumentsOf(behind);
  const parameter = parameters[position];
  if (parameter === undefined || parameter.dotDotDotToken !== undefined) {
    const collects = parameters.some((one) => one.dotDotDotToken !== undefined) || readsArguments(behind);
    return collects ? { kind: "refused", because: "a rest parameter or `arguments` takes it" } : { kind: "unreceived" };
  }
  // `arguments` reaches the whole value, whatever the parameter names (tenth review).
  if (readsArguments(behind)) return { kind: "refused", because: "`arguments` takes it" };
  return ts.isObjectBindingPattern(parameter.name)
    ? { kind: "declared", pattern: parameter.name }
    : { kind: "refused", because: "its parameter takes it whole" };
}

/**
 * The body a callee runs, for `handing`: `"nothing"` for a class with no constructor, which
 * receives no argument, and `undefined` when there is no body to read.
 */
function functionBehind(
  callee: ts.Expression,
  at: ts.CallExpression | ts.NewExpression,
  resolve: RuleContext["resolve"],
): ts.SignatureDeclaration | "nothing" | undefined {
  // `super(…)` runs the nearest base's constructor.
  if (callee.kind === ts.SyntaxKind.SuperKeyword) {
    let cls: ts.Node | undefined = at.parent;
    while (cls !== undefined && !ts.isClassLike(cls)) cls = cls.parent;
    return cls === undefined ? undefined : constructorIn(cls, heritage(cls, resolve));
  }
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
  if (!ts.isIdentifier(name) && !ts.isPrivateIdentifier(name)) return undefined;
  for (const declaration of resolve(name)?.declarations ?? []) {
    if (ts.isNewExpression(at)) {
      if (!ts.isClassDeclaration(declaration) && !ts.isClassExpression(declaration)) continue;
      // A class with no constructor of its own hands every argument to its base's.
      return constructorIn(declaration, [declaration, ...heritage(declaration, resolve)]);
    }
    if (ts.isFunctionDeclaration(declaration) && declaration.body) return declaration;
    // Only a binding nothing writes to again: a `let`, a field, a member of an object or a method may
    // hold another function by the time it is called (eleventh and twelfth reviews).
    const fixed =
      (ts.isVariableDeclaration(declaration) && isConst(declaration)) ||
      (ts.isPropertyDeclaration(declaration) &&
        ts.getModifiers(declaration)?.some((one) => one.kind === ts.SyntaxKind.ReadonlyKeyword) === true);
    if (fixed && declaration.initializer !== undefined) {
      const value = unwrap(declaration.initializer);
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value;
    }
  }
  return undefined;
}

/** Whether a function reads `arguments` — its own, not a nested `function`'s. */
function readsArguments(fn: ts.SignatureDeclaration): boolean {
  let reads = false;
  (function look(at: ts.Node): void {
    if (reads) return;
    if (at !== fn && (ts.isFunctionDeclaration(at) || ts.isFunctionExpression(at) || ts.isMethodDeclaration(at)))
      return;
    if (ts.isIdentifier(at) && at.text === "arguments" && !isPropertyName(at)) reads = true;
    ts.forEachChild(at, look);
  })(fn);
  return reads;
}

/** The nearest function around a node. */
function enclosingFunction(node: ts.Node): ts.Node | undefined {
  for (let at = node.parent; at !== undefined; at = at.parent) if (ts.isFunctionLike(at)) return at;
  return undefined;
}

/**
 * The constructor a `new` runs: the first with a body up the chain. `"nothing"` only when the WHOLE
 * chain is source with no constructor; `undefined` — nothing here can read it — when a class is
 * declared without bodies (a `.d.ts`, a `declare class`) or the chain stops short of its top.
 */
function constructorIn(
  from: ts.ClassLikeDeclaration,
  chain: readonly ts.ClassLikeDeclaration[],
): ts.ConstructorDeclaration | "nothing" | undefined {
  let last = from;
  for (const declaring of chain) {
    last = declaring;
    const declared =
      declaring.getSourceFile().isDeclarationFile ||
      (ts.getModifiers(declaring)?.some((one) => one.kind === ts.SyntaxKind.DeclareKeyword) ?? false);
    if (declared) return undefined;
    const constructor = declaring.members.find(
      (one): one is ts.ConstructorDeclaration => ts.isConstructorDeclaration(one) && one.body !== undefined,
    );
    if (constructor !== undefined) return constructor;
  }
  const extendsSomething =
    last.heritageClauses?.some((one) => one.token === ts.SyntaxKind.ExtendsKeyword && one.types.length > 0) ?? false;
  return extendsSomething ? undefined : "nothing";
}

/**
 * Whether a name resolves only to the language's own library — `Function.prototype.call`, `Map#get` —
 * not a method of that name. An installed package's `.d.ts` is not it: its methods may run what the
 * app handed them (twelfth review). The library's files are the `lib.*.d.ts` beside the compiler's
 * own default library — TypeScript 6 no longer marks them `no-default-lib`.
 */
function isLibraryMember(name: ts.MemberName, resolve: RuleContext["resolve"]): boolean {
  const declarations = resolve(name)?.declarations ?? [];
  return declarations.length > 0 && declarations.every((one) => isDefaultLibrary(one.getSourceFile()));
}

const libraryFolder = path.resolve(path.dirname(ts.getDefaultLibFilePath({})));

/** Whether a file is one of the language's own `lib.*.d.ts`. */
function isDefaultLibrary(file: ts.SourceFile): boolean {
  const name = path.resolve(file.fileName);
  return path.dirname(name) === libraryFolder && path.basename(name).startsWith("lib.");
}

/** A property name's key — `id`, `"id"`, `["id"]`, `1` alike — or `undefined` when only known at run time. */
function propertyKey(name: ts.PropertyName): string | undefined {
  const key = ts.isComputedPropertyName(name) ? name.expression : name;
  if (ts.isIdentifier(key) && key === name) return key.text;
  if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return key.text;
  return undefined;
}

/** Whether an identifier is a property's NAME — `cfg.arguments`, `{ arguments: 1 }` — not a variable. */
function isPropertyName(id: ts.Identifier): boolean {
  const around = id.parent;
  return (
    (ts.isPropertyAccessExpression(around) && around.name === id) ||
    (ts.isPropertyAssignment(around) && around.name === id) ||
    (ts.isBindingElement(around) && around.propertyName === id) ||
    ((ts.isMethodDeclaration(around) || ts.isPropertyDeclaration(around)) && around.name === id)
  );
}

/** Every use of a declared name in the function or file that declares it. */
function referencesOf(
  declaration: ts.Declaration,
  name: ts.Identifier,
  resolve: RuleContext["resolve"],
): ts.Identifier[] {
  const scope = enclosingFunction(declaration) ?? declaration.getSourceFile();
  const found: ts.Identifier[] = [];
  (function look(at: ts.Node): void {
    if (
      ts.isIdentifier(at) &&
      at !== name &&
      at.text === name.text &&
      resolve(at)?.declarations?.includes(declaration)
    ) {
      found.push(at);
    }
    ts.forEachChild(at, look);
  })(scope);
  return found;
}

/**
 * A function a walk meets: an arrow, a function, or a method or setter of an object literal. Not a
 * GETTER: reading the bag runs it, and core reads the bag while it still tracks (eighth review).
 */
function isFunctionNode(node: ts.Node): boolean {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ((ts.isMethodDeclaration(node) || ts.isSetAccessorDeclaration(node)) && ts.isObjectLiteralExpression(node.parent))
  );
}

/** Up from a value through the literals that hold it — an object, an array, a cast — never a call. */
function heldIn(node: ts.Node): ts.Node {
  let at = node;
  for (;;) {
    const around = at.parent;
    const holds =
      ts.isObjectLiteralExpression(around) ||
      (ts.isPropertyAssignment(around) && around.initializer === at) ||
      ts.isShorthandPropertyAssignment(around) ||
      ts.isArrayLiteralExpression(around) ||
      ts.isSpreadElement(around) ||
      ts.isSpreadAssignment(around) ||
      ts.isParenthesizedExpression(around) ||
      ts.isAsExpression(around) ||
      ts.isSatisfiesExpression(around) ||
      ts.isNonNullExpression(around);
    if (!holds) return at;
    at = around;
  }
}

/** Whether a declaration is a `const`. */
function isConst(declaration: ts.VariableDeclaration): boolean {
  return ts.isVariableDeclarationList(declaration.parent) && (declaration.parent.flags & ts.NodeFlags.Const) !== 0;
}

/** Whether a destructure takes a key only known at run time, at any depth: `{ [k]: v }`, `{ props: { [k]: v } }`. */
function hasDynamicKey(pattern: ts.BindingPattern): boolean {
  return pattern.elements.some((element) => {
    if (ts.isOmittedExpression(element)) return false;
    if (ts.isObjectBindingPattern(pattern) && element.dotDotDotToken === undefined && keyOf(element) === undefined) {
      return true;
    }
    return ts.isObjectBindingPattern(element.name) || ts.isArrayBindingPattern(element.name)
      ? hasDynamicKey(element.name)
      : false;
  });
}

/**
 * Whether what an initialiser holds is values, by a closed list: a literal — a string, a number, a
 * template with nothing put in it, `true`, `false`, `null`, a negated number — or an array or object
 * literal made of those. A function, a call's result, a `new`, or a name may hold code (eleventh review).
 */
function holdsValuesOnly(value: ts.Expression): boolean {
  const at = unwrap(value);
  if (
    ts.isStringLiteralLike(at) ||
    ts.isNumericLiteral(at) ||
    ts.isBigIntLiteral(at) ||
    at.kind === ts.SyntaxKind.TrueKeyword ||
    at.kind === ts.SyntaxKind.FalseKeyword ||
    at.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isPrefixUnaryExpression(at)) return ts.isNumericLiteral(at.operand) || ts.isBigIntLiteral(at.operand);
  if (ts.isArrayLiteralExpression(at))
    return at.elements.every((one) => !ts.isSpreadElement(one) && holdsValuesOnly(one));
  if (ts.isObjectLiteralExpression(at)) {
    return at.properties.every(
      (one) => ts.isPropertyAssignment(one) && !ts.isComputedPropertyName(one.name) && holdsValuesOnly(one.initializer),
    );
  }
  return false;
}

/** Whether an element access's key is only known at run time: `self[k]`, not `self["tick"]`. */
function isDynamicKey(access: ts.ElementAccessExpression): boolean {
  const key = unwrap(access.argumentExpression);
  return !(ts.isStringLiteralLike(key) || ts.isNumericLiteral(key));
}

/** The object literals a callback hands back: what it returns, or its concise body. */
function returnedObjects(callback: ts.Node, resolve: RuleContext["resolve"]): ts.Node[] {
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return [];
  const found: ts.Node[] = [];
  // A closed list (eighth review): the literal returned, an arm of `?:`, `||`, `??` or `&&` around it,
  // or a `const` whose ONE use is the return. A local used anywhere else may have its functions called.
  const take = (value: ts.Expression, depth = 0): void => {
    const at = unwrap(value);
    if (depth > 20) return;
    if (ts.isObjectLiteralExpression(at)) found.push(at);
    else if (ts.isConditionalExpression(at)) {
      take(at.whenTrue, depth + 1);
      take(at.whenFalse, depth + 1);
    } else if (
      ts.isBinaryExpression(at) &&
      [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(
        at.operatorToken.kind,
      )
    ) {
      take(at.left, depth + 1);
      take(at.right, depth + 1);
    } else if (ts.isIdentifier(at)) {
      const declared = resolve(at)?.declarations?.[0];
      if (
        declared !== undefined &&
        ts.isVariableDeclaration(declared) &&
        ts.isIdentifier(declared.name) &&
        isConst(declared) &&
        declared.initializer !== undefined &&
        referencesOf(declared, declared.name, resolve).every((one) => one === at)
      ) {
        take(declared.initializer, depth + 1);
      }
    }
  };
  if (!ts.isBlock(callback.body)) take(callback.body);
  else
    (function look(at: ts.Node): void {
      if (ts.isFunctionLike(at)) return;
      if (ts.isReturnStatement(at) && at.expression !== undefined) take(at.expression);
      ts.forEachChild(at, look);
    })(callback.body);
  return found;
}

/** Up from a value through what only chooses it: parentheses, casts, an arm of `?:`, `||`, `??`, `&&`. */
function chosenFrom(node: ts.Node): ts.Node {
  let at = outerOf(node).outer;
  for (;;) {
    const around = at.parent;
    const chooses =
      (ts.isConditionalExpression(around) && at !== around.condition) ||
      (ts.isBinaryExpression(around) &&
        [
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.AmpersandAmpersandToken,
        ].includes(around.operatorToken.kind));
    if (!chooses) return at;
    at = outerOf(around).outer;
  }
}

/**
 * Whether a value sits in the bag a callback hands back: in an object, an array or the markup there,
 * however deep, and through `Object.keys`, which reads keys and calls nothing. Not through any other
 * call, which may run what it is given.
 */
function inBag(
  node: ts.Node,
  bags: readonly ts.Node[],
  resolve: RuleContext["resolve"],
  /** For a function, `Object.keys` runs nothing on it; for the props, it reads every key. */
  throughKeys = true,
): boolean {
  let at = node;
  for (;;) {
    if (bags.includes(at)) return true;
    const around = at.parent;
    if (around === undefined) return false;
    const holds =
      ts.isObjectLiteralExpression(around) ||
      (ts.isPropertyAssignment(around) && around.initializer === at) ||
      ts.isShorthandPropertyAssignment(around) ||
      ts.isArrayLiteralExpression(around) ||
      ts.isSpreadElement(around) ||
      ts.isSpreadAssignment(around) ||
      ts.isParenthesizedExpression(around) ||
      ts.isAsExpression(around) ||
      ts.isSatisfiesExpression(around) ||
      ts.isNonNullExpression(around) ||
      (ts.isConditionalExpression(around) && at !== around.condition) ||
      ts.isJsxExpression(around) ||
      ts.isJsxAttribute(around) ||
      ts.isJsxAttributes(around) ||
      ts.isJsxSpreadAttribute(around) ||
      ts.isJsxOpeningElement(around) ||
      ts.isJsxSelfClosingElement(around) ||
      ts.isJsxElement(around) ||
      ts.isJsxFragment(around) ||
      false;
    // Handed to `Object.keys`, which reads keys and runs nothing: whatever its result then does, what
    // the object holds is never run.
    if (
      throughKeys &&
      ts.isCallExpression(around) &&
      around.arguments.includes(at as ts.Expression) &&
      readsKeysOnly(around, resolve)
    ) {
      return true;
    }
    if (!holds) return false;
    at = around;
  }
}

/** `Object.keys(…)` — the library's — which reads an object's keys and runs nothing on it. */
function readsKeysOnly(call: ts.CallExpression | ts.NewExpression, resolve: RuleContext["resolve"]): boolean {
  const callee = unwrap(call.expression);
  return (
    ts.isCallExpression(call) &&
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Object" &&
    callee.name.text === "keys" &&
    isLibraryMember(callee.name, resolve)
  );
}

/** Whether `at` is an operand of `===`, `!==`, `==` or `!=`. */
function isComparison(around: ts.Node, at: ts.Node): boolean {
  return (
    ts.isBinaryExpression(around) &&
    (around.left === at || around.right === at) &&
    [
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken,
    ].includes(around.operatorToken.kind)
  );
}

/**
 * Whether an `await` — or a `for await` — always runs when the function does: a statement of its body
 * (`await x;`, `const v = await x;`, `return await x;`). A closed list; an `await` anywhere else may
 * not run, or — in a `try` — a `catch` or `finally` after it may run first.
 */
function waitsHere(node: ts.Node, fn: ts.Node): boolean {
  if (!ts.isFunctionLike(fn) || !("body" in fn) || fn.body === undefined || !ts.isBlock(fn.body)) return false;
  let statement: ts.Node;
  if (ts.isForOfStatement(node) && node.awaitModifier !== undefined) statement = node;
  else if (ts.isAwaitExpression(node)) {
    const { outer, parent } = outerOf(node);
    if (ts.isExpressionStatement(parent) || ts.isReturnStatement(parent)) statement = parent;
    else if (ts.isVariableDeclaration(parent) && parent.initializer === outer && ts.isIdentifier(parent.name)) {
      statement = parent.parent.parent;
    } else return false;
  } else return false;
  // Not inside a `try`: its `catch` and `finally` run before the `await` when something before it
  // throws (tenth review).
  return statement.parent === fn.body;
}

/**
 * The whole expression a node sits in — `holds({ o: self })` rather than `o: self` — up to a statement,
 * a declaration, a function, or a key of the bag.
 */
function expressionAround(node: ts.Node, bags: readonly ts.Node[]): ts.Node {
  let at = node;
  for (;;) {
    const around = at.parent;
    if (around === undefined || ts.isFunctionLike(around) || bags.includes(around)) return at;
    // A key of the bag is where the value starts: `n: holds({ o: self })` is named `holds({ o: self })`.
    if (ts.isPropertyAssignment(around) && bags.includes(around.parent)) return at;
    const inside =
      ts.isExpression(around) ||
      ts.isPropertyAssignment(around) ||
      ts.isShorthandPropertyAssignment(around) ||
      ts.isSpreadAssignment(around);
    if (!inside) return at;
    at = around;
  }
}

/** A node as written, on one line and short — for a report naming where the owner went. */
export function brief(node: ts.Node): string {
  const text = node.getText().replace(/\s+/g, " ");
  return text.length <= 32 ? text : `${text.slice(0, 29)}…`;
}

/**
 * The `this` a call through `.call`, `.apply` or `.bind()()` gives what this names — `null` when none
 * is passed — or `undefined` for a plain call, where it is the object the member was taken off.
 */
function thisArgOf(node: ts.Node): ts.Expression | null | undefined {
  const { outer, parent } = outerOf(node);
  if (!ts.isPropertyAccessExpression(parent) || parent.expression !== outer) return undefined;
  const via = parent.name.text;
  const invoked = parent.parent;
  if (!ts.isCallExpression(invoked) || invoked.expression !== parent) return undefined;
  if (via !== "call" && via !== "apply" && via !== "bind") return undefined;
  return invoked.arguments[0] ?? null;
}

/**
 * A member named off an expression — `.x`, `.#x`, or `["x"]` with a literal key, in parentheses or a
 * cast too, as `isDynamicKey` reads it (eleventh review) — or `undefined`.
 */
function memberAccess(node: ts.Node): { name: string; on: ts.Expression } | undefined {
  if (ts.isPropertyAccessExpression(node)) {
    return ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name)
      ? { name: node.name.text, on: node.expression }
      : undefined;
  }
  if (ts.isElementAccessExpression(node)) {
    const key = unwrap(node.argumentExpression);
    return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)
      ? { name: key.text, on: node.expression }
      : undefined;
  }
  return undefined;
}

/**
 * The key a destructure takes — `tick`, `"tick"`, `["tick"]` and `1` alike — or `undefined` for a
 * key only known at run time.
 */
function keyOf(element: ts.BindingElement): string | undefined {
  const written = element.propertyName ?? element.name;
  const key = ts.isComputedPropertyName(written) ? written.expression : written;
  if (ts.isIdentifier(key) && key === written) return key.text;
  if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return key.text;
  return undefined;
}

/**
 * The call that runs what this names: `x()`, `(x)()`, `x.call(…)`, `x.apply(…)`, `x.bind(…)()` — or
 * `undefined` when it is only read.
 */
function callOf(node: ts.Node): ts.CallExpression | undefined {
  const { outer, parent } = outerOf(node);
  if (ts.isCallExpression(parent) && parent.expression === outer) return parent;
  if (!ts.isPropertyAccessExpression(parent) || parent.expression !== outer) return undefined;
  const via = parent.name.text;
  const invoked = parent.parent;
  if (!ts.isCallExpression(invoked) || invoked.expression !== parent) return undefined;
  if (via === "call" || via === "apply") return invoked;
  if (via === "bind" && ts.isCallExpression(invoked.parent) && invoked.parent.expression === invoked) {
    return invoked.parent;
  }
  return undefined;
}

/** Whether this is written TO by an `=` — plain, or inside a destructuring assignment's target. */
function isAssignedTo(node: ts.Node): boolean {
  let at: ts.Node = node;
  for (;;) {
    const parent = at.parent;
    if (
      ts.isArrayLiteralExpression(parent) ||
      ts.isParenthesizedExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === at) ||
      ts.isObjectLiteralExpression(parent)
    ) {
      at = parent;
      continue;
    }
    return (
      ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === at
    );
  }
}
