import ts from "typescript";
import {
  argumentsOf,
  callbackOwner,
  computedKeyOf,
  hookNamed,
  isHandedOver,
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
  /** Set when following a method or getter: its owner is `this`, and these are already walked. */
  followed?: Set<ts.Node>,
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
  const walked = followed ?? new Set<ts.Node>([body]);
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
      if (walked.has(member)) return undefined;
      walked.add(member);
      return reactiveReadIn(member, cls, resolve, undefined, walked);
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
      if (declared.initializer === undefined) break;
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
    if (declared === undefined || !ts.isBindingElement(declared)) return undefined;
    const holder = declared.parent.parent;
    if (!ts.isObjectBindingPattern(declared.parent) || !ts.isVariableDeclaration(holder)) return undefined;
    return holder.initializer !== undefined && isOwner(holder.initializer) ? keyOf(declared) : undefined;
  };
  /** The owner's props: `this.props`, `self["props"]`, a destructured `props`, or an alias of one. */
  const isProps = (expression: ts.Expression): boolean => {
    const at = aliased(expression);
    const access = memberAccess(at);
    if (access !== undefined) return access.name === "props" && (isOwner(access.on) || owner.isRest(access.on));
    return ts.isIdentifier(at) && memberOf(at) === "props";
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
  ): string | undefined => {
    const named = new Set<string>();
    for (const element of pattern.elements) {
      if (element.dotDotDotToken !== undefined) continue;
      const key = keyOf(element);
      if (key === undefined) continue;
      named.add(key);
      const label = path !== undefined ? `${path}.${key}` : ts.isIdentifier(element.name) ? element.name.text : key;
      const reads = ofProps || states.has(key) || computes.has(key) || followInto(key, false) !== undefined;
      if (reads) {
        if (!usedIn(excluded, element, resolve)) return label;
        continue;
      }
      if (key === "props" && ts.isObjectBindingPattern(element.name)) {
        const inner = readByPattern(element.name, true, path === undefined ? undefined : `${path}.props`);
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

  let found: string | undefined;
  (function look(node: ts.Node): void {
    if (found !== undefined) return;
    // A read INSIDE the value is what the value is made of: `key: ["todo", self.props.id]` differs
    // whenever `id` does, which is the point of it. Only a read elsewhere can run the callback again
    // and rebuild the value with nothing in it changed.
    if (excluded.includes(node)) return;
    // A function handed over in the bag is not run by the callback, so what it reads is not read here —
    // but a method's computed key is, while the bag is built.
    if (isHandedOver(node)) {
      const key = computedKeyOf(node);
      if (key !== undefined) look(key);
      return;
    }
    // A default belongs to its binding: `{ page = self.tick }` with the value made of `page` is made
    // of the default too.
    if (ts.isBindingElement(node) && node.initializer !== undefined && usedIn(excluded, node, resolve)) return;
    // A local destructure of the owner or of its props reads what it names, here.
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer !== undefined) {
      const source = unwrap(node.initializer);
      const read = isOwner(source)
        ? readByPattern(node.name, false, source.getText())
        : isProps(source)
          ? readByPattern(node.name, true, source.getText())
          : undefined;
      if (read !== undefined) {
        found = read;
        return;
      }
    }
    // The props are read when something is read OFF them, or when they are handed on — a function
    // given them, or a spread, reads what it likes. Not when compared, and not by a destructure or an
    // alias: the one names what it reads, and the other's own uses are asked.
    if (
      isProps(node as ts.Expression) &&
      (ts.isIdentifier(node) ? isLocalRead(node) : memberAccess(node) !== undefined)
    ) {
      const { outer, parent } = outerOf(node);
      const readOff =
        (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === outer;
      if (readOff || handedOn(node)) {
        found = ts.isIdentifier(node) ? node.text : readOff ? parent.getText() : "a prop";
      }
      return;
    }
    // The owner handed on — `readsTick(self)`, `{ ...self }` — is read by whatever takes it.
    if (
      (node.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(node) && isLocalRead(node))) &&
      isOwner(node as ts.Expression) &&
      handedOn(node)
    ) {
      found = node.getText();
      return;
    }
    // A name a destructure of the owner took: a signal is read where it is taken, and a field called.
    if (ts.isIdentifier(node) && isLocalRead(node)) {
      const member = memberOf(node);
      if (member !== undefined && reactive.has(member)) {
        found = node.text;
        return;
      }
      const call = member === undefined ? undefined : callOf(node);
      if (member !== undefined && call !== undefined && followInto(member, true, true) !== undefined) {
        found = call.getText();
        return;
      }
    }
    // A member through the owner, an alias of it or the parameter's rest copy — `.x`, `.#x`, `["x"]`.
    // A signal is read; a method called or a getter read is followed into, but not as an
    // assignment's target, which runs the setter. Named as written, a call with its arguments.
    const access = memberAccess(node);
    const viaOwner = access !== undefined && isOwner(access.on);
    if (access !== undefined && (viaOwner || owner.isRest(access.on))) {
      if (reactive.has(access.name)) {
        found = node.getText();
        return;
      }
      if (!isAssignedTo(node)) {
        const call = callOf(node);
        if (followInto(access.name, call !== undefined, !viaOwner) !== undefined) {
          found = (call ?? node).getText();
          return;
        }
      }
    }
    ts.forEachChild(node, look);
  })(body);
  if (found !== undefined) return found;

  // The parameter destructured reads what it names AT THE CALL — see `readByPattern`. Asked last, so
  // a read written out still names itself.
  const parameter = followed === undefined && ts.isFunctionLike(body) ? argumentsOf(body)[0] : undefined;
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
  const key = (declared.propertyName ?? declared.name).getText();
  if (ts.isObjectLiteralExpression(source)) {
    const property = source.properties.find(
      (one): one is ts.PropertyAssignment | ts.ShorthandPropertyAssignment =>
        (ts.isPropertyAssignment(one) || ts.isShorthandPropertyAssignment(one)) && one.name.getText() === key,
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
      if (
        ts.isPropertyAccessExpression(at) &&
        ts.isIdentifier(at.expression) &&
        resolve(at.expression)?.declarations?.includes(rest)
      ) {
        read.add(at.name.text);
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

/**
 * Whether this is handed on, to be read by something else: an argument to a call or a `new`, or a
 * spread. A function given the owner or its props reads what it likes, and nothing here can see what.
 */
function handedOn(node: ts.Node): boolean {
  const { outer, parent } = outerOf(node);
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    return parent.arguments?.some((one) => one === outer) ?? false;
  }
  return ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent);
}

/** A member named off an expression — `.x`, `.#x`, or `["x"]` with a literal key — or `undefined`. */
function memberAccess(node: ts.Node): { name: string; on: ts.Expression } | undefined {
  if (ts.isPropertyAccessExpression(node)) {
    return ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name)
      ? { name: node.name.text, on: node.expression }
      : undefined;
  }
  if (ts.isElementAccessExpression(node)) {
    const key = node.argumentExpression;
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
