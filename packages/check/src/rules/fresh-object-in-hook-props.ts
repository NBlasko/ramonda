import ts from "typescript";
import {
  argumentsOf,
  computedKeyOf,
  contains,
  hookNamed,
  isLocalRead,
  isStatic,
  isThisUse,
  memberName,
  positionOf,
} from "../syntax";
import { heritage } from "./render-reach";
import { freshnessOf, shorten, unwrap } from "./follow-value";
import { stablePropsOf } from "./fresh-object-in-props";
import { ownerThisIn, type PropsCallback, propsCallbackOf } from "./props-callback";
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
 * among the props, and a use of the owner somewhere in the callback that can make it run again.
 *
 * A reactive read is `@state` or `@compute` on this class or a base, anything under `this.props`,
 * or a field holding another hook — all four measured. Which uses of the owner reach one is not
 * asked: any use counts — see `reactiveReadIn` for why, and for the one cost, a plain field.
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
 * read** — anything `propsCallbackOf` cannot name: a parameter, a library's function, a value built
 * by a call. Written at the `use` or handed by name, it is read.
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
 * Where the props callback uses its owner, or the owner's props: what may make it run again.
 *
 * ANY use counts — a member read, a method called, the owner handed to a function, destructured,
 * compared — and the answer is the worst case. Thirteen review rounds tried to prove which uses read
 * a signal: following methods, getters and helpers, then trusting a helper's signature, then closed
 * lists of where the owner may stand and which calls may be followed. Every round found a new way
 * a function taken off the owner runs somewhere the walk did not look, because the question is what
 * running the code does. So the use itself is the read.
 *
 * Three uses are not counted: one inside what the value is made of; one inside a function in the
 * props, which runs later — see `functionRuns`; and a method or plain field handed to the hook as it
 * is, `onSubmit: this.save`, which reads nothing — see `handedAsIs`. The parameter
 * destructured reads what it names at the call, so a name it takes that the value is not made of
 * counts where it is taken.
 *
 * The cost is a plain field used any other way: `n: self.plain + 1` reads no signal, and is counted.
 * `@StableProps` answers it as it answers a real read, and a literal that never changes can live
 * outside the callback.
 *
 * Answers the use as WRITTEN, because the report has to name it: "rebuilt whenever `self.theme`
 * changes" is a sentence a reader can act on.
 */
export function reactiveReadIn(
  body: PropsCallback,
  cls: ts.ClassDeclaration,
  resolve: RuleContext["resolve"],
  outside?: ts.Node | readonly ts.Node[],
): string | undefined {
  const excluded = outside === undefined ? [] : Array.isArray(outside) ? outside : [outside as ts.Node];
  // What names the owner: the callback's parameter, and a local that is the owner itself — `const s =
  // self`, `const { save } = this` — so a destructure of it reads as the parameter's does (nineteenth
  // review). `bound` is what they bind: the owner itself, or every name a destructure of it takes.
  const roots = new Set<ts.Node>();
  const bound = new Set<ts.Node>();
  const bind = (at: ts.ParameterDeclaration | ts.VariableDeclaration | ts.BindingElement): void => {
    bound.add(at);
    if (!ts.isIdentifier(at.name)) {
      for (const element of at.name.elements) if (ts.isBindingElement(element)) bind(element);
    }
  };
  const parameters = ts.isFunctionLike(body) ? argumentsOf(body) : [];
  for (const parameter of parameters) {
    roots.add(parameter);
    bind(parameter);
  }
  /**
   * Whether a `this` is the callback's: no `function`, method or class of its own stands between. What
   * is evaluated where the object or class is built is the exception: a method's computed NAME (bug
   * list #14), and a class's `extends`, its decorators, and a member's computed name or decorators
   * (seventeenth review).
   */
  // Only an arrow (or a bound `function`) written in the class has the owner for `this`; in any other
  // callback it is undefined (twenty-sixth and twenty-seventh reviews). Refused by
  // `dynamic-shape-in-hook-props`; not taken for the owner here.
  const thisIsOwner = ownerThisIn(body, cls);
  const isOwnThis = (node: ts.Node): boolean => thisIsOwner && isCallbacksOwn(node);
  /** Whether a `this` or `arguments` is the callback's own: nothing with its own stands between. */
  const isCallbacksOwn = (node: ts.Node): boolean => {
    let before: ts.Node | undefined;
    for (
      let child: ts.Node = node, at = node.parent;
      at !== undefined && at !== body;
      before = child, child = at, at = at.parent
    ) {
      if (ts.isFunctionLike(at) && !ts.isArrowFunction(at)) {
        if ("name" in at && at.name === child) continue;
        // A decorator on the method runs as the class is built (eighteenth review). Not one on a
        // parameter: the standard decorators have none, and nothing in this repo can parse one.
        if (ts.isDecorator(child)) continue;
        return false;
      }
      if (ts.isClassLike(at)) {
        if (ts.isHeritageClause(child) || ts.isDecorator(child)) continue;
        if (ts.isClassElement(child) && before !== undefined && (child.name === before || ts.isDecorator(before))) {
          continue;
        }
        return false;
      }
    }
    return true;
  };
  // A local whose source is the owner itself, through parentheses and casts — to a fixed point, so
  // `const t = s` with `const s = self` is one too.
  const locals: ts.VariableDeclaration[] = [];
  (function collect(at: ts.Node): void {
    if (ts.isVariableDeclaration(at) && at.initializer !== undefined) locals.push(at);
    ts.forEachChild(at, collect);
  })(body);
  for (let changed = true, pass = 0; changed && pass < 10; pass++) {
    changed = false;
    for (const local of locals) {
      if (roots.has(local) || local.initializer === undefined) continue;
      const source = unwrap(local.initializer);
      const isOwner =
        (source.kind === ts.SyntaxKind.ThisKeyword && isOwnThis(source)) ||
        (ts.isIdentifier(source) &&
          isLocalRead(source) &&
          (resolve(source)?.declarations?.some((one) => roots.has(one)) ?? false));
      if (isOwner) {
        roots.add(local);
        bind(local);
        changed = true;
      }
    }
  }
  /** Whether a node is one the value is made of, or inside one. */
  const insideExcluded = (node: ts.Node): boolean => {
    for (let at: ts.Node | undefined = node; at !== undefined && at !== body; at = at.parent) {
      if (excluded.includes(at)) return true;
    }
    return false;
  };
  /**
   * Locals the value is made of whose source uses the owner in any way — `const s = self`, `const p =
   * self.props`, `const [s] = [self]`, `const s = c ? self : other` — when the value is made of them:
   * their source is not walked, so a use of the local outside the value is a use of the owner (fifteenth
   * review). Any use, not only the owner itself: which expressions hand the owner on is the same open
   * question as the calls, and four rounds of review found one more each time (eighteenth review). The
   * cost: `const id = self.props.id` used again beside the value is counted, though it reads nothing more.
   */
  const holding = new Map<ts.Node, boolean>();
  const holdsOwner = (declared: ts.Node): boolean => {
    const known = holding.get(declared);
    if (known !== undefined) return known;
    holding.set(declared, false);
    // What the binding is taken from — `const [s] = [self]` takes `self` (sixteenth review).
    const part =
      ts.isVariableDeclaration(declared) || ts.isBindingElement(declared)
        ? sourceOfBinding(declared, resolve)
        : undefined;
    const holds = part !== undefined && part.values.some((value) => insideExcluded(value) && usesOwner(value));
    holding.set(declared, holds);
    return holds;
  };
  /** `this`, a name the parameter binds, or a local the value is made of that holds the owner, read here. */
  const isOwnerUse = (node: ts.Node): boolean =>
    ((node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword) && isOwnThis(node)) ||
    // `arguments` of a `function` callback holds the owner (twenty-second review). Refused there too, by
    // `dynamic-shape-in-hook-props`; counted here so no rule reads it as nothing.
    (ts.isIdentifier(node) &&
      node.text === "arguments" &&
      // A name read, not `loose.arguments` (thirty-first review).
      isLocalRead(node) &&
      !ts.isArrowFunction(body) &&
      isCallbacksOwn(node) &&
      resolve(node)?.declarations === undefined) ||
    (ts.isIdentifier(node) &&
      isLocalRead(node) &&
      (resolve(node)?.declarations?.some((one) => bound.has(one) || holdsOwner(one)) ?? false));
  const usesOwner = (node: ts.Node): boolean => {
    let uses = false;
    (function look(at: ts.Node): void {
      if (uses || isTypeOnly(at)) return;
      if (isOwnerUse(at)) uses = true;
      else ts.forEachChild(at, look);
    })(node);
    return uses;
  };

  const { bags, functionRuns } = runModelOf(body, resolve);

  const declaring = [cls, ...heritage(cls, resolve)];
  /**
   * Whether reading this member off the owner runs no code and reads no signal: the nearest instance
   * declaration, in source — a `.d.ts` keeps no decorators, so a `@state` there looks plain — is a
   * method or a plain field, by the closed list below. Never `props`, whose every key is a signal.
   *
   * And every class in the program that extends it: a subclass that redeclares the member as a
   * `@state` makes reading it read a signal on its instances (TODO item 7, the twenty-fifth review's
   * boundary). A method cannot be redeclared as a getter: TypeScript refuses it (TS2423).
   */
  const inert = (name: string): boolean => {
    if (name === "props") return false;
    const named = declaring
      .map((one) =>
        one.members.filter(
          (member) =>
            memberName(member) === name &&
            !(
              ts.canHaveModifiers(member) &&
              ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
            ),
        ),
      )
      .find((members) => members.length > 0);
    if (named === undefined) return false;
    // A closed list: a method with no decorator, or a field written with a value and with no decorator,
    // no `declare` — which emits nothing, so the base's `@state` is what runs — and no `accessor`, whose
    // getter a decorator may replace (sixteenth review).
    const plain = (member: ts.ClassElement): boolean => {
      if (member.getSourceFile().isDeclarationFile) return false;
      if (ts.canHaveDecorators(member) && (ts.getDecorators(member)?.length ?? 0) > 0) return false;
      if (ts.isMethodDeclaration(member)) return true;
      return (
        ts.isPropertyDeclaration(member) &&
        member.initializer !== undefined &&
        !ts
          .getModifiers(member)
          ?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword || m.kind === ts.SyntaxKind.AccessorKeyword) &&
        !(ts.isCallExpression(member.initializer) && isThisUse(member.initializer))
      );
    };
    if (!named.every(plain)) return false;
    // What an instance of this class may really be: a subclass that redeclares the member as a `@state`
    // makes reading it read a signal on its instances (TODO item 7, the twenty-fifth review's boundary).
    // Only a decorator or an `accessor` makes it one: a `declare` emits nothing, and a bare
    // redeclaration is a plain field (round 1 of fix/hook-props-followups).
    // Core's `@state` or `@compute`, or a decorator of the app's own, which may make one; not core's
    // others — `@persist` alone defines nothing (round 2 of fix/hook-props-followups).
    const signal = (member: ts.ClassElement): boolean =>
      (ts.canHaveDecorators(member) &&
        (ts.getDecorators(member) ?? []).some((decorator) => {
          const named = resolve.coreName(
            ts.isCallExpression(decorator.expression) ? decorator.expression.expression : decorator.expression,
          );
          return named === undefined || named === "state" || named === "compute";
        })) ||
      (ts.canHaveModifiers(member) &&
        (ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.AccessorKeyword) ?? false));
    return resolve
      .subclassesOf(cls)
      .every((sub) =>
        sub.members.every((member) => memberName(member) !== name || isStatic(member) || !signal(member)),
      );
  };
  /**
   * Whether a value is handed to the hook as it is: in the props, not called, nothing read off it, and
   * not spread — a spread reads every key it copies.
   */
  const asIsInBag = (value: ts.Node): boolean => {
    const { outer, parent } = outerOf(value);
    if (
      ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
        parent.expression === outer) ||
      (ts.isCallExpression(parent) && parent.expression === outer)
    ) {
      return false;
    }
    for (let at: ts.Node = outer; at !== body && at.parent !== undefined; at = at.parent) {
      if (bags.includes(at)) break;
      if (ts.isSpreadAssignment(at) || ts.isSpreadElement(at) || ts.isJsxSpreadAttribute(at)) return false;
    }
    return inBag(outer, bags, resolve, false);
  };
  /** A name the parameter's own destructure takes straight off the owner: its key. */
  const topKeyOf = (declared: ts.Node): string | undefined =>
    ts.isBindingElement(declared) && roots.has(declared.parent.parent) ? keyOf(declared) : undefined;
  /**
   * Whether a use of the owner hands an inert member to the hook as it is — `onSubmit: this.save`,
   * `key: this.key`, or `onSubmit: save` from `({ save })`: it reads nothing (the gate: the form docs
   * hand a method over this way).
   */
  const handedAsIs = (use: ts.Node): boolean => {
    // Directly off the owner only — `this`, the parameter, or a name its destructure takes — never
    // through a local, which may hold the props (eighteenth review: `const p = self.props` and then
    // `p.save`, silent because the OWNER has a `save`).
    if (ts.isIdentifier(use)) {
      const declared = resolve(use)?.declarations?.find((one) => bound.has(one));
      if (declared === undefined) return false;
      if (!roots.has(declared)) {
        // A name a destructure of the owner takes: inert when its key is. Deeper, it is a prop's value.
        const key = topKeyOf(declared);
        return key !== undefined && inert(key) && asIsInBag(use);
      }
    }
    const { outer, parent } = outerOf(use);
    // `self.save`, and `self["save"]` — one member however the key is written (nineteenth review).
    if (ts.isPropertyAccessExpression(parent) && parent.expression === outer) {
      return inert(parent.name.text) && asIsInBag(parent);
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === outer) {
      const key = literalKey(parent.argumentExpression, resolve);
      return key !== undefined && inert(key) && asIsInBag(parent);
    }
    // The owner itself, handed to the hook as it is: reading it reads nothing (nineteenth review).
    return asIsInBag(use);
  };

  let found: string | undefined;
  (function look(node: ts.Node): void {
    if (found !== undefined) return;
    // A type is not run: `typeof self.load` reads nothing (fifteenth review).
    if (isTypeOnly(node)) return;
    // A use INSIDE the value is what the value is made of: `key: ["todo", self.props.id]` differs
    // whenever `id` does, which is the point of it.
    if (excluded.includes(node)) return;
    // A function that does not run while the callback does uses nothing here; a method's computed key
    // is read all the same, while the bag is built.
    if (node !== body && isFunctionNode(node) && !functionRuns(node)) {
      const key = computedKeyOf(node);
      if (key !== undefined) look(key);
      return;
    }
    // A default belongs to its binding: `{ page = self.tick }` with the value made of `page` is made of
    // the default too. Only the default: the names nested under it are asked as any are (eighteenth
    // review: `{ props: { id, save } = {} }` hid `save`).
    if (ts.isBindingElement(node) && node.initializer !== undefined && usedIn(excluded, node, resolve)) {
      // A computed key is read at the destructure whatever the default (twenty-second review).
      if (node.propertyName !== undefined) look(node.propertyName);
      look(node.name);
      return;
    }
    // The parameter destructured reads what it names at the call: a name the value is not made of — a
    // rest copy reads every field, whatever the value takes from it.
    if (ts.isBindingElement(node) && bound.has(node) && ts.isIdentifier(node.name)) {
      if (node.dotDotDotToken !== undefined) {
        found = `...${node.name.text}`;
        return;
      }
      // An inert member taken is read as it is handed over, where it is used — see `handedAsIs`.
      const key = topKeyOf(node);
      if (!usedIn(excluded, node, resolve) && !(key !== undefined && inert(key))) {
        found = node.name.text;
        return;
      }
    }
    // A local that is the owner itself: only what it binds is asked, as the parameter's is — its source
    // is the owner, named, not read.
    if (ts.isVariableDeclaration(node) && roots.has(node)) {
      look(node.name);
      return;
    }
    // A local destructure: a name taken from something the value is made of that the owner reaches is
    // read here too, when the value is not made of that name — `const { id, page } = self.props` with a
    // key made of `id`, at any depth and through a literal written there (seventeenth review). A rest
    // copy reads every field, whatever the value takes from it.
    if (ts.isVariableDeclaration(node) && !ts.isIdentifier(node.name) && node.initializer !== undefined) {
      const beside = leavesOf(node.name).find(
        (one) =>
          (one.dotDotDotToken !== undefined || !usedIn(excluded, one, resolve)) &&
          (sourceOfBinding(one, resolve)?.values.some((value) => insideExcluded(value) && usesOwner(value)) ?? false),
      );
      if (beside !== undefined) {
        found = beside.name.getText();
        return;
      }
    }
    if (isOwnerUse(node)) {
      if (!handedAsIs(node)) found = useAt(node);
      return;
    }
    ts.forEachChild(node, look);
  })(body);
  return found;
}

/**
 * What a value in a props callback is made of: the value, and every local in the callback it is built
 * from, however many deep.
 */
function madeOfValue(written: ts.Node, callback: ts.Node, resolve: RuleContext["resolve"]): ts.Node[] {
  // The value, and — when it is a local built in the callback, `const key = [...]; return { key }`
  // — that local's initialiser: what it reads is what it is made of too. Found by review.
  // Followed through every local it is built from, however many deep: `const id = …; const key =
  // [id]` is one value made of `id`. The second review found one local was not enough.
  // A condition that chooses the value is part of it, like any read in it: `c ? { dense: true } :
  // { dense: false }` changes content when `c` does, as `{ dense: c }` does (round 1 of
  // fix/hook-props-followups: leaving the condition out reported values whose content really moves).
  const madeOf: ts.Node[] = [written];
  const add = (node: ts.Node): void => {
    if (!madeOf.includes(node)) madeOf.push(node);
  };
  const inCallback = (node: ts.Node) => {
    for (let at: ts.Node | undefined = node; at !== undefined; at = at.parent) if (at === callback) return true;
    return false;
  };
  // Of a destructure, only what the binding is taken from: the matching element of an array or
  // object written there, or — for anything else — the source itself; what the pattern takes
  // BESIDE it is asked by `reactiveReadIn`, at the destructure. Excluding the whole initialiser hid `page` in
  // `const { id, page } = self.props` and `self.tick` in `const [id, t] = [self.props.id,
  // self.tick]` (review of fix/trial-findings-4, item 1).
  const followed = new Set<ts.Node>();
  for (let index = 0; index < madeOf.length && index < 50; index++) {
    (function locals(node: ts.Node): void {
      if (ts.isIdentifier(node)) {
        const declared = resolve(node)?.declarations?.[0];
        const calledHere = ts.isCallExpression(node.parent) && node.parent.expression === node;
        const part = declared === undefined ? undefined : sourceOfBinding(declared, resolve);
        if (declared !== undefined && part !== undefined && inCallback(part.declaration) && !followed.has(declared)) {
          followed.add(declared);
          for (const value of part.values) add(value);
          // The computed key a binding is taken by picks the value: part of it (TODO item 6b).
          for (let at: ts.Node = declared; ts.isBindingElement(at); at = at.parent.parent) {
            if (at.propertyName !== undefined && ts.isComputedPropertyName(at.propertyName)) {
              add(at.propertyName.expression);
            }
          }
        }
        // A function declared in the callback and called here builds the value: what it reads is what
        // the value is made of (TODO item 6a).
        if (
          declared !== undefined &&
          inCallback(declared) &&
          ts.isCallExpression(node.parent) &&
          node.parent.expression === node
        ) {
          const fn = ts.isFunctionDeclaration(declared)
            ? declared
            : ts.isVariableDeclaration(declared) && isConstDeclaration(declared) && declared.initializer !== undefined
              ? unwrap(declared.initializer)
              : undefined;
          if (
            fn !== undefined &&
            (ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
            fn.body !== undefined &&
            !followed.has(fn)
          ) {
            followed.add(fn);
            // Its whole body, a side read included: taking only what it returns dropped every read
            // that shapes a returned local — a `let` set under an `if`, an `Object.assign` — and was
            // undone after three rounds of finding such shapes (round 6 of fix/hook-props-followups).
            add(fn.body);
          }
        }
        // A `let` called here may hold any function given to it: every one is what the value is made
        // of, whole (round 5).
        if (
          declared !== undefined &&
          calledHere &&
          ts.isVariableDeclaration(declared) &&
          !isConstDeclaration(declared) &&
          ts.isIdentifier(declared.name) &&
          inCallback(declared)
        ) {
          for (const one of referencesOf(declared, declared.name, resolve)) {
            const { outer, parent } = outerOf(one);
            if (
              ts.isBinaryExpression(parent) &&
              parent.left === outer &&
              parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
            ) {
              add(parent.right);
            }
          }
        }
        // A default is what the binding is when the source has none — in the parameter's
        // destructure too, which has no source here.
        if (
          declared !== undefined &&
          ts.isBindingElement(declared) &&
          declared.initializer !== undefined &&
          inCallback(declared) &&
          !madeOf.includes(declared.initializer)
        ) {
          add(declared.initializer);
        }
      }
      ts.forEachChild(node, locals);
    })(madeOf[index]);
  }
  return madeOf;
}

/**
 * What runs while a props callback does — ONE model for every rule that walks a callback (TODO item 5:
 * the clock, field-read-before and cached-read walks used `isHandedOver`, and disagreed with this one).
 * Memoised per callback and per program: the answers depend on nothing else.
 */
export interface RunModel {
  /** The object literals the callback hands back — its bag. */
  bags: ts.Node[];
  /** Whether a function written in the callback runs while it does. */
  functionRuns(fn: ts.Node): boolean;
  /** Whether the code at a node runs while the callback does. */
  codeRuns(node: ts.Node): boolean;
}

const runModels = new WeakMap<RuleContext["resolve"], WeakMap<ts.Node, RunModel>>();

/**
 * A getter written in the bag runs while the callback does: core reads the props inside `use()`, and
 * keeps what it read — measured, a getter reading a field declared below gives `undefined`, and the
 * hook's render still sees `undefined` (round 3 of fix/hook-props-followups; round 2 had it run later).
 */
export function runModelOf(body: PropsCallback, resolve: RuleContext["resolve"]): RunModel {
  let perProgram = runModels.get(resolve);
  if (perProgram === undefined) runModels.set(resolve, (perProgram = new WeakMap()));
  const kept = perProgram.get(body);
  if (kept !== undefined) return kept;

  /** The object literals the callback hands back — its bag. */
  const bags = returnedObjects(body, resolve);
  /** Whether the code at a node runs while the callback does — see `functionRuns`. */
  const codeRuns = (node: ts.Node): boolean => {
    const around = enclosingFunction(node);
    return around === undefined || around === body || !ts.isFunctionLike(around) ? true : functionRuns(around);
  };
  const deciding = new Map<ts.Node, boolean>();
  /**
   * Whether a function written in the callback runs while it does. A closed list, not a model of the
   * program: it does NOT run when it is a value in the bag — however deep, in an object, an array or
   * the markup, and through `Object.keys` — or when every use of the local that holds it does not run
   * it; it DOES run everywhere else, called or not. A getter written in the bag runs when the bag is
   * read, and what it calls runs with it.
   */
  // A function being decided does not run by its own call, inside itself: only a call from outside it
  // makes it run (twentieth review: a recursive helper only handed over was counted). An answer of
  // "does not run" reached through such a cut is not kept, as the cut may have hidden a caller.
  const pending = new Set<ts.Node>();
  let cut = false;
  const functionRuns = (fn: ts.Node): boolean => {
    const known = deciding.get(fn);
    if (known !== undefined) return known;
    if (pending.has(fn)) {
      cut = true;
      return false;
    }
    // A getter written in the bag itself runs: core reads the props inside `use()` (measured, round 3).
    // One nested deeper does not — core reads only the top level (round 4).
    if (ts.isGetAccessorDeclaration(fn) && ts.isObjectLiteralExpression(fn.parent) && bags.includes(fn.parent)) {
      deciding.set(fn, true);
      return true;
    }
    pending.add(fn);
    const cutBefore = cut;
    cut = false;
    const named = ts.isFunctionDeclaration(fn) ? fn : undefined;
    const runs =
      named !== undefined
        ? named.name === undefined || referencesOf(named, named.name, resolve).some((one) => valueRuns(one))
        : valueRuns(fn);
    pending.delete(fn);
    if (runs || !cut) deciding.set(fn, runs);
    cut = cutBefore || cut;
    return runs;
  };
  /**
   * Whether the function a node holds is run: called or handed to a call, where that code runs; not in
   * the bag, nor under `void`, a statement on its own or a comparison; through a local, when a use of
   * the local runs it; and anywhere else, where that code runs.
   *
   * A member of a local object is not told from its siblings: a call of any member runs them all. That
   * is a closed answer, where following each function by its key was not — it was taken by a name, a
   * spread, a branch, a later write, a nested write, a destructure, and every review round found a new
   * way for a sibling to be run unseen (rounds 4–7 of fix/hook-props-followups, 1–3 of fix/router-lock-
   * and-shapes). The cost is a known boundary: `o.id()` counts `o.now` as run, though only `o.now`
   * handed over is reported then; two locals, one for each, is the way out.
   *
   * Only TESTED — a condition, `!`, `typeof` — a value runs nothing, whether a function, a local holding
   * one or a member read off it: `if (o.size)`, `if (!o)` (rounds 5–8 of fix/router-lock-and-shapes).
   * Anywhere else it may: `o.fns[0]()`, `for (const f of o.fns)`, a template, a destructure.
   */
  const valueRuns = (node: ts.Node, depth = 0): boolean => {
    // Named in a type — `ReturnType<typeof f>` — it is not run (twenty-second review).
    for (let at = node.parent; at !== undefined && at !== body; at = at.parent) if (isTypeOnly(at)) return false;
    const at = chosenFrom(node);
    const around = at.parent;
    // `Object.freeze` hands back what it is given, and runs nothing in it: what it is, the freeze is
    // (round 2 of fix/hook-props-followups).
    if (ts.isCallExpression(around) && around.arguments[0] === at && isFreeze(around, resolve) && depth < 20) {
      return valueRuns(around, depth + 1);
    }
    // A member read off a local object runs nothing by itself: `o.run` handed over is handed over, and
    // `o.run()` runs (round 2 of fix/hook-props-followups) — and so does every member of `o`, above.
    if (ts.isPropertyAccessExpression(around) && around.expression === at && depth < 20) {
      return valueRuns(around, depth + 1);
    }
    // A spread runs the iterator of what it spreads, however its key is spelled — unless it is an array,
    // whose iterator is the library's (rounds 1–2 of fix/spread-runs-and-playground-slash: `seed: [...o]`
    // was read as only handed over).
    // Through every literal that holds it, as well as at once: `[...{ *[Symbol.iterator]() { … } }]`;
    // `Object.freeze`, as `heldIn` steps through it, and `??`, `||`, `&&` (round 4). What is asked about
    // is the ARM it is in — `[...(c ? [fn] : list)]` spreads `[fn]` as an array (round 5); and a spread
    // child in markup, `<div>{...o}</div>`, is a spread too.
    // What `chosenFrom` already stepped through, `more ?? fns`, is on the path too.
    const path = new Set<ts.Node>();
    for (let below: ts.Node = node; below !== at; below = below.parent) path.add(below);
    // Only the object spread itself: a handler a level further in is not its iterator (round 7).
    let objects = 0;
    for (
      let held: ts.Node = at;
      held.parent !== undefined && passesOn(held.parent, held, resolve);
      held = held.parent
    ) {
      path.add(held);
      const spread = held.parent;
      if (ts.isObjectLiteralExpression(spread)) objects += 1;
      const spreads = ts.isSpreadElement(spread)
        ? spread.expression
        : ts.isJsxExpression(spread) && spread.dotDotDotToken !== undefined
          ? spread.expression
          : undefined;
      const arm = spreads === undefined || objects > 1 ? undefined : armOn(spreads, path, resolve);
      if (arm !== undefined && spreadsAnObject(arm, resolve)) return codeRuns(spread);
    }
    if (
      ((ts.isCallExpression(around) || ts.isNewExpression(around)) &&
        around.arguments?.includes(at as ts.Expression) &&
        !readsKeysOnly(around, resolve)) ||
      (ts.isCallExpression(around) && around.expression === at)
    ) {
      return codeRuns(around);
    }
    if (ts.isVoidExpression(around) || ts.isExpressionStatement(around) || isComparison(around, at)) return false;
    // Written over, `src = [1, 2]`: a plain write replaces what the local held and runs none of it. The
    // local itself only — `o.x = 1` may run a setter — and not `src += x`, which reads it first and may
    // convert it (round 1 of fix/assignment-target-and-playground-url).
    if (
      ts.isIdentifier(at) &&
      ts.isBinaryExpression(around) &&
      around.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      around.left === at
    ) {
      return false;
    }
    // Returned by the callback: handed to the hook, which runs it later — a bag held by a `let` too
    // (round 1 of fix/hook-props-followups: `let p = { on: () => … }; return p`).
    if ((ts.isReturnStatement(around) && enclosingFunction(around) === body) || around === body) return false;
    if (inBag(at, bags, resolve)) return false;
    // Held by a local — itself, or inside an object or an array it holds, through `Object.freeze` too:
    // it runs when a use of the local runs it, whatever key it is under. `const opts = { run }` put in
    // the bag does not.
    const root = heldIn(at, resolve);
    const holder = root.parent;
    if (ts.isVariableDeclaration(holder) && holder.initializer === root && ts.isIdentifier(holder.name) && depth < 20) {
      const name = holder.name;
      return referencesOf(holder, name, resolve).some((one) => valueRuns(one, depth + 1));
    }
    // A member only tested — a condition, `!`, `typeof` — runs nothing.
    return onlyReadAsAValue(around, at) ? false : codeRuns(at);
  };

  const model: RunModel = { bags, functionRuns, codeRuns };
  perProgram.set(body, model);
  return model;
}

/** The names a destructure takes, at any depth. */
function leavesOf(pattern: ts.BindingPattern): ts.BindingElement[] {
  return pattern.elements.flatMap((element) => {
    if (ts.isOmittedExpression(element)) return [];
    return ts.isIdentifier(element.name) ? [element] : leavesOf(element.name);
  });
}

/**
 * A use of the owner as a reader would name it: the member read off it — down to the prop, under
 * `props` — and the call, when it is called; the call it is handed to; or the owner itself.
 */
function useAt(node: ts.Node): string {
  let at = node;
  const step = (): boolean => {
    const { outer, parent } = outerOf(at);
    if (
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === outer
    ) {
      at = parent;
      return true;
    }
    return false;
  };
  if (step()) {
    const name = ts.isPropertyAccessExpression(at) ? at.name.text : undefined;
    if (name === "props") step();
    const { outer, parent } = outerOf(at);
    if (ts.isCallExpression(parent) && parent.expression === outer) at = parent;
  } else {
    const { outer, parent } = outerOf(node);
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.includes(outer as ts.Expression)
    ) {
      at = parent;
    }
  }
  return shorten(at as ts.Expression);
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
      "a hook — a context Provider above all — is handed an object or array built inside its props callback, where the callback also uses its owner or its props — any use, as any may read something reactive — so the value is rebuilt and every consumer of that key wakes with contents that did not change",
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
      "is reported where the callback also uses its owner or its props: any use counts, because\n" +
      "which ones reach a signal is not something a checker can settle. One that only computes with\n" +
      "a plain field is reported too, and the same fix answers it.\n\n" +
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
      const callback = propsCallbackOf(call.arguments[1], cls, resolve);
      if (callback === undefined) continue;
      // An installed hook can be judged only where its package's graph says what it declared — a
      // missing declaration and an invisible one are otherwise the same, and neither may be reported.
      if (!declarationIsReadable(hook, resolve) && resolve.installedStableProps(hook) === undefined) continue;

      const settled = stablePropsOf(hook, resolve);
      // Every literal the callback may hand back: one finder for the bag, shared with what reads the
      // callback (twenty-seventh review: a `const` bag or a branch was read by one and not the other).
      for (const bag of returnedObjects(callback, resolve)) {
        if (!ts.isObjectLiteralExpression(bag)) continue;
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
          const madeOf = madeOfValue(written, callback, resolve);
          const rebuiltBecauseOf = reactiveReadIn(callback, cls, resolve, madeOf);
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
    }

    return found;
  },
} as const satisfies Rule<FreshObjectInHookPropsIssue>;

/**
 * Where a local's value comes from, for `madeOf`: a plain `const id = …` is its initialiser; a binding in
 * a destructure is followed down a literal written there, level by level, to the part it takes. Where
 * that cannot be pinned, it is every part that may be it: each spread that may hold the key, and the
 * property or element that may; a source not written out there is taken whole. Never the literal around
 * them: what is beside the part taken is read here, not taken (sixteenth and seventeenth reviews).
 */
function sourceOfBinding(
  declared: ts.Declaration,
  resolve: RuleContext["resolve"],
): { declaration: ts.VariableDeclaration; values: ts.Node[] } | undefined {
  if (ts.isVariableDeclaration(declared)) {
    return declared.initializer === undefined ? undefined : { declaration: declared, values: [declared.initializer] };
  }
  if (!ts.isBindingElement(declared)) return undefined;
  // The path from the declaration down to the binding — one element per level of nesting.
  const path: ts.BindingElement[] = [];
  let at: ts.Node = declared;
  while (ts.isBindingElement(at)) {
    path.unshift(at);
    at = at.parent.parent;
  }
  if (!ts.isVariableDeclaration(at) || at.initializer === undefined) return undefined;
  const holder = at;
  /** Parts the walk stopped at: the binding is taken from inside one of them. */
  const done: ts.Node[] = [];
  let current: ts.Node[] = [at.initializer];
  for (const element of path) {
    const next: ts.Node[] = [];
    for (const node of current) {
      const source = unwrap(node as ts.Expression);
      if (ts.isArrayBindingPattern(element.parent)) {
        // A rest binding is made of every element from its index on, so it keeps the whole source.
        if (element.dotDotDotToken !== undefined || !ts.isArrayLiteralExpression(source)) {
          done.push(node);
          continue;
        }
        const index = element.parent.elements.indexOf(element);
        const firstSpread = source.elements.findIndex(ts.isSpreadElement);
        if (firstSpread < 0 || index < firstSpread) {
          const taken = source.elements[index];
          if (taken !== undefined) next.push(taken);
          continue;
        }
        for (const one of source.elements.slice(firstSpread)) {
          if (ts.isSpreadElement(one)) done.push(one.expression);
          else next.push(one);
        }
        continue;
      }
      // Matched by what the key IS, not how it is written: `"id"`, `["id"]` and `id` are one key
      // (seventh review: a quoted key matched nothing, and the whole source was taken as made of).
      const key = keyOf(element);
      if (element.dotDotDotToken !== undefined || key === undefined || !ts.isObjectLiteralExpression(source)) {
        done.push(node);
        continue;
      }
      const properties = source.properties;
      // A getter or a method of that key: what the binding is, is what it runs — the whole literal
      // (twenty-first review: matching nothing took no source, and the value's own read was counted).
      if (
        properties.some(
          (one) =>
            !ts.isPropertyAssignment(one) &&
            !ts.isShorthandPropertyAssignment(one) &&
            !ts.isSpreadAssignment(one) &&
            one.name !== undefined &&
            keyText(one.name, resolve) === key,
        )
      ) {
        done.push(node);
        continue;
      }
      let lastMatch = -1;
      properties.forEach((one, index) => {
        if (
          (ts.isPropertyAssignment(one) || ts.isShorthandPropertyAssignment(one)) &&
          keyText(one.name, resolve) === key
        ) {
          lastMatch = index;
        }
      });
      const matched = properties[lastMatch];
      if (matched !== undefined && (ts.isPropertyAssignment(matched) || ts.isShorthandPropertyAssignment(matched))) {
        next.push(ts.isPropertyAssignment(matched) ? matched.initializer : matched.name);
      }
      // A spread after the last property of that key may carry it instead.
      properties.forEach((one, index) => {
        if (index > lastMatch && ts.isSpreadAssignment(one)) done.push(one.expression);
      });
    }
    current = next;
  }
  done.push(...current);
  return done.length === 0 ? undefined : { declaration: holder, values: done };
}

/**
 * A key written as a string, or held by a `const` that holds one — `self["save"]` and `self[k]` with
 * `const k = "save"` name one member (twentieth review).
 */
function literalKey(expression: ts.Expression, resolve: RuleContext["resolve"]): string | undefined {
  const at = unwrap(expression);
  if (ts.isStringLiteralLike(at)) return at.text;
  if (!ts.isIdentifier(at)) return undefined;
  const declared = resolve(at)?.declarations?.[0];
  if (
    declared === undefined ||
    !ts.isVariableDeclaration(declared) ||
    declared.initializer === undefined ||
    (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) === 0
  ) {
    return undefined;
  }
  const value = unwrap(declared.initializer);
  return ts.isStringLiteralLike(value) ? value.text : undefined;
}

/** A type, which never runs — not an instantiation expression, `self.make<number>`, which does. */
function isTypeOnly(node: ts.Node): boolean {
  return ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node);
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

/** The nearest function around a node. */
function enclosingFunction(node: ts.Node): ts.Node | undefined {
  for (let at = node.parent; at !== undefined; at = at.parent) if (ts.isFunctionLike(at)) return at;
  return undefined;
}

/**
 * Whether a name resolves only to the language's own library — `Function.prototype.call`, `Map#get` —
 * not a method of that name. An installed package's `.d.ts` is not it: its methods may run what the
 * app handed them (twelfth review). Which files are the library is asked of the program, not of the
 * checker's own compiler: a program another copy built keeps its library elsewhere (twenty-second
 * review).
 */
function isLibraryMember(name: ts.MemberName, resolve: RuleContext["resolve"]): boolean {
  const declarations = resolve(name)?.declarations ?? [];
  return declarations.length > 0 && declarations.every((one) => resolve.isDefaultLibrary(one.getSourceFile()));
}

/**
 * A property name's key as `propertyKey` reads it, and a computed one held by a `const` too — `[k]` with
 * `const k = "id"` (twenty-second review).
 */
function keyText(name: ts.PropertyName, resolve: RuleContext["resolve"]): string | undefined {
  return propertyKey(name) ?? (ts.isComputedPropertyName(name) ? literalKey(name.expression, resolve) : undefined);
}

/** A property name's key — `id`, `"id"`, `["id"]`, `1` alike — or `undefined` when only known at run time. */
function propertyKey(name: ts.PropertyName): string | undefined {
  const key = ts.isComputedPropertyName(name) ? name.expression : name;
  if (ts.isIdentifier(key) && key === name) return key.text;
  if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return key.text;
  return undefined;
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
 * A function a walk meets: an arrow, a function, or a method, getter or setter of an object literal.
 * Whether it runs is the run model's answer — a getter at the top of the bag does, since core reads the
 * bag while it still tracks (eighth review); one nested deeper, or in a local nobody reads, does not
 * (round 7 of fix/hook-props-followups: this walk still ran every getter).
 */
function isFunctionNode(node: ts.Node): boolean {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ((ts.isMethodDeclaration(node) || ts.isAccessor(node)) && ts.isObjectLiteralExpression(node.parent))
  );
}

/** Up from a value through the literals that hold it — an object, an array, a cast, `Object.freeze` — never another call. */
function heldIn(node: ts.Node, resolve: RuleContext["resolve"]): ts.Node {
  let at = node;
  for (;;) {
    const around = at.parent;
    const frozen = ts.isCallExpression(around) && around.arguments[0] === at && isFreeze(around, resolve);
    if (!frozen && !holdsAsValue(around, at)) return at;
    at = around;
  }
}

/** Whether a variable is declared `const`. */
function isConstDeclaration(declaration: ts.VariableDeclaration): boolean {
  return ts.isVariableDeclarationList(declaration.parent) && (declaration.parent.flags & ts.NodeFlags.Const) !== 0;
}

/** The object literals a callback hands back: what it returns, or its concise body. */
export function returnedObjects(callback: PropsCallback, resolve: RuleContext["resolve"]): ts.Node[] {
  if (callback.body === undefined) return [];
  const found: ts.Node[] = [];
  // A closed list (eighth review): the literal returned, an arm of `?:`, `||`, `??` or `&&` around it,
  // or a `const` or `let` whose ONE use is the return. A local used anywhere else may have its functions called.
  const take = (value: ts.Expression, depth = 0): void => {
    const at = unwrap(value);
    if (depth > 20) return;
    if (ts.isObjectLiteralExpression(at)) found.push(at);
    // `Object.freeze(bag)` hands the bag back (round 2 of fix/hook-props-followups).
    else if (ts.isCallExpression(at) && at.arguments.length > 0 && isFreeze(at, resolve))
      take(at.arguments[0], depth + 1);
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
        // A `let` too: its ONE use is the return, so nothing writes it (round 4).
        declared.initializer !== undefined &&
        // Declared in the callback: a module's `const` is built once, not by the callback (twenty-
        // eighth review).
        contains(callback, declared) &&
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
export function chosenFrom(node: ts.Node): ts.Node {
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
    const holds = holdsAsValue(around, at);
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
    // `Object.freeze` hands back what it is given, and runs nothing in it.
    if (ts.isCallExpression(around) && around.arguments[0] === at && isFreeze(around, resolve)) {
      at = around;
      continue;
    }
    if (!holds) return false;
    at = around;
  }
}

/** Whether a call is the library's `Object.freeze`, which hands back what it is given. */
function isFreeze(call: ts.CallExpression, resolve: RuleContext["resolve"]): boolean {
  const callee = unwrap(call.expression);
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Object" &&
    callee.name.text === "freeze" &&
    isLibraryMember(callee.name, resolve)
  );
}

/** One step up that hands a value on as it is: a literal holding it, `Object.freeze`, `??`, `||`, `&&`. */
function passesOn(around: ts.Node, at: ts.Node, resolve: RuleContext["resolve"]): boolean {
  return (
    holdsAsValue(around, at) ||
    (ts.isCallExpression(around) && around.arguments[0] === at && isFreeze(around, resolve)) ||
    (ts.isBinaryExpression(around) &&
      [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(
        around.operatorToken.kind,
      ))
  );
}

/**
 * Down from a spread's value to the arm on `path`: through casts, branches, `??`/`||`/`&&` and a freeze.
 * `undefined` when the path is the LEFT of `&&`: that reaches the spread only when falsy, and a falsy
 * value is never spread (round 7).
 */
function armOn(
  value: ts.Expression,
  path: ReadonlySet<ts.Node>,
  resolve: RuleContext["resolve"],
): ts.Expression | undefined {
  let at = value;
  for (;;) {
    if (
      ts.isParenthesizedExpression(at) ||
      ts.isAsExpression(at) ||
      ts.isSatisfiesExpression(at) ||
      ts.isNonNullExpression(at) ||
      ts.isTypeAssertionExpression(at)
    ) {
      at = at.expression;
    } else if (ts.isConditionalExpression(at) && (path.has(at.whenTrue) || path.has(at.whenFalse))) {
      at = path.has(at.whenTrue) ? at.whenTrue : at.whenFalse;
    } else if (ts.isBinaryExpression(at) && (path.has(at.right) || path.has(at.left))) {
      if (path.has(at.left) && at.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return undefined;
      at = path.has(at.left) ? at.left : at.right;
    } else if (ts.isCallExpression(at) && path.has(at.arguments[0]) && isFreeze(at, resolve)) {
      at = at.arguments[0];
    } else return at;
  }
}

/**
 * Whether a spread's value is PROVABLY an object written in the callback, by what it is written as: an
 * object literal, past any cast or `Object.freeze`, in either arm of a branch, `??` or `||` (one path
 * is enough for a fault), the right of `&&` (its left reaches the spread only when falsy), or behind a
 * local whose initializer leads to one. Only that may carry an iterator the app wrote here; a spread of
 * it runs that iterator.
 *
 * Anything else is read as main always read it: handed over. The other way round — "runs unless
 * provably an array" — reported correct code in every review round (`fns ?? []`, a `let` array, a
 * branch with `undefined`), and the type was no help: a cast changes it (rounds 1–6 of
 * fix/spread-runs-and-playground-slash). Known boundary: an iterable written outside the callback.
 */
function spreadsAnObject(value: ts.Expression, resolve: RuleContext["resolve"], depth = 0): boolean {
  const written = unwrap(value);
  if (ts.isObjectLiteralExpression(written)) return true;
  if (depth >= 20) return false;
  if (ts.isConditionalExpression(written)) {
    return (
      spreadsAnObject(written.whenTrue, resolve, depth + 1) || spreadsAnObject(written.whenFalse, resolve, depth + 1)
    );
  }
  if (ts.isBinaryExpression(written)) {
    const op = written.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return spreadsAnObject(written.right, resolve, depth + 1);
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
      return spreadsAnObject(written.left, resolve, depth + 1) || spreadsAnObject(written.right, resolve, depth + 1);
    }
    return false;
  }
  if (ts.isCallExpression(written) && written.arguments.length > 0 && isFreeze(written, resolve)) {
    return spreadsAnObject(written.arguments[0], resolve, depth + 1);
  }
  // A member of an object written here, `o.items`: what that member is written as (a missed one is
  // only silence, never a false report).
  if (ts.isPropertyAccessExpression(written)) {
    return objectsWritten(written.expression, resolve, depth + 1).some((owner) =>
      owner.properties.some(
        (one) =>
          ts.isPropertyAssignment(one) &&
          ts.isIdentifier(one.name) &&
          one.name.text === written.name.text &&
          spreadsAnObject(one.initializer, resolve, depth + 1),
      ),
    );
  }
  return objectsWritten(written, resolve, depth).length > 0;
}

/**
 * The object literals a value can be, past casts and `Object.freeze`, in either arm of a branch, and
 * through the initializer of a `const` (a `let` may be given an array later, round 7).
 */
function objectsWritten(
  value: ts.Expression,
  resolve: RuleContext["resolve"],
  depth: number,
): ts.ObjectLiteralExpression[] {
  const written = unwrap(value);
  if (ts.isObjectLiteralExpression(written)) return [written];
  if (depth >= 20) return [];
  if (ts.isConditionalExpression(written)) {
    return [
      ...objectsWritten(written.whenTrue, resolve, depth + 1),
      ...objectsWritten(written.whenFalse, resolve, depth + 1),
    ];
  }
  if (ts.isCallExpression(written) && written.arguments.length > 0 && isFreeze(written, resolve)) {
    return objectsWritten(written.arguments[0], resolve, depth + 1);
  }
  if (!ts.isIdentifier(written)) return [];
  const declared = resolve(written)?.declarations?.[0];
  return declared !== undefined &&
    ts.isVariableDeclaration(declared) &&
    ts.isVariableDeclarationList(declared.parent) &&
    (declared.parent.flags & ts.NodeFlags.Const) !== 0 &&
    declared.initializer !== undefined
    ? objectsWritten(declared.initializer, resolve, depth + 1)
    : [];
}

/**
 * Whether a node holds what is in it as a value, running nothing: an object, an array, a spread, a
 * cast, a branch of a conditional, and the markup. One list for the bag and for a local, so a handler
 * in markup held by a local is held as it is in the bag (twentieth review).
 */
function holdsAsValue(around: ts.Node, at: ts.Node): boolean {
  return (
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
    ts.isJsxFragment(around)
  );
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

/**
 * Whether a value is only tested where it is, and nothing can run: the test of an `if`, a loop, a
 * `switch` or a ternary, `!`, `typeof`, the object of `in`, the value of `instanceof`. Not a template, arithmetic, `+x` or an ordering — each converts an object and
 * may call its `toString` or `valueOf` — nor an assignment, `&&`, `||` or `??`, which hand the value on
 * (rounds 6–7 of fix/router-lock-and-shapes).
 */
function onlyReadAsAValue(around: ts.Node, at: ts.Node): boolean {
  if (
    (ts.isIfStatement(around) ||
      ts.isWhileStatement(around) ||
      ts.isDoStatement(around) ||
      ts.isSwitchStatement(around)) &&
    around.expression === at
  ) {
    return true;
  }
  if (ts.isForStatement(around) && around.condition === at) return true;
  // `"k" in o` reads keys; `x instanceof C` asks the prototype chain (round 9).
  if (ts.isBinaryExpression(around)) {
    const op = around.operatorToken.kind;
    if (op === ts.SyntaxKind.InKeyword && around.right === at) return true;
    if (op === ts.SyntaxKind.InstanceOfKeyword && around.left === at) return true;
  }
  if (ts.isConditionalExpression(around) && around.condition === at) return true;
  if (ts.isTypeOfExpression(around)) return true;
  return ts.isPrefixUnaryExpression(around) && around.operator === ts.SyntaxKind.ExclamationToken;
}

/** Whether `at` is an operand of `===` or `!==`, or of `==` or `!=` against `null` or `undefined`. */
function isComparison(around: ts.Node, at: ts.Node): boolean {
  if (!ts.isBinaryExpression(around) || (around.left !== at && around.right !== at)) return false;
  const op = around.operatorToken.kind;
  if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken) return true;
  if (op !== ts.SyntaxKind.EqualsEqualsToken && op !== ts.SyntaxKind.ExclamationEqualsToken) return false;
  // Loose equality converts an object to compare it with a string or a number, and may call its
  // `toString`; against `null` or `undefined` it converts nothing (round 8 of fix/router-lock-and-shapes).
  const other = around.left === at ? around.right : around.left;
  return other.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(other) && other.text === "undefined");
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
