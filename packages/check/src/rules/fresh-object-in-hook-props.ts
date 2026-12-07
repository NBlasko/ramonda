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
  taken: readonly TakenBeside[] = [],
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
  const followInto = (name: string, called: boolean): string | undefined => {
    for (const declaration of declaring) {
      const member = declaration.members.find((one) => memberName(one) === name);
      if (member === undefined) continue;
      // A method only when CALLED: `run: this.currentPage` hands it over and reads nothing. A getter
      // runs on the read itself.
      const runs = called ? ts.isMethodDeclaration(member) : ts.isGetAccessorDeclaration(member);
      if (!runs || !(ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member))) return undefined;
      if (member.body === undefined) return undefined;
      if (walked.has(member)) return undefined;
      walked.add(member);
      return reactiveReadIn(member, cls, resolve, undefined, [], walked);
    }
    return undefined;
  };
  const isOwner = owner.is;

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
    const member = ts.isIdentifier(node) && isLocalRead(node) ? owner.member(node) : undefined;
    if (member !== undefined) {
      if (member === "props" || reactive.has(member)) {
        found = (node as ts.Identifier).text;
        return;
      }
    }
    // Through the owner, or through the parameter's rest copy — `{ ...all }` read `all.tick` at the call.
    if (
      ts.isPropertyAccessExpression(node) &&
      (isOwner(node.expression) || owner.isRest(node.expression)) &&
      ts.isIdentifier(node.name)
    ) {
      const written = node.expression.getText();
      // Every prop is a signal, so any read under `this.props` counts — named down to the prop
      // itself when one is written, because "this.props changes" is not a sentence anyone can act
      // on and `this.props.id` is.
      if (node.name.text === "props") {
        const parent = node.parent;
        found =
          ts.isPropertyAccessExpression(parent) && parent.expression === node
            ? `${written}.props.${parent.name.getText()}`
            : "a prop";
        return;
      }
      if (reactive.has(node.name.text)) {
        found = `${written}.${node.name.text}`;
        return;
      }
      // A method called, or a plain getter read, through the owner: followed into.
      const called = ts.isCallExpression(node.parent) && node.parent.expression === node;
      if (isOwner(node.expression) && followInto(node.name.text, called) !== undefined) {
        found = called ? `${node.getText()}()` : node.getText();
        return;
      }
    }
    ts.forEachChild(node, look);
  })(body);
  if (found !== undefined) return found;

  // The parameter destructured reads what it names AT THE CALL, used or not, and a rest copy reads every
  // `@state` it copies. Measured in core: `({ tick: _unused })` ran again when `tick` moved, and
  // `({ ...all })` when an `@state` nothing read moved — where `(self) => …` with the same read inside a
  // handed-over function did not (review of fix/trial-findings-4, item 3). Asked last, so a read
  // written out still names itself.
  const parameter = followed === undefined && ts.isFunctionLike(body) ? argumentsOf(body)[0] : undefined;
  if (parameter !== undefined && ts.isObjectBindingPattern(parameter.name)) {
    const named = new Set<string>();
    for (const element of parameter.name.elements) {
      if (element.dotDotDotToken !== undefined) continue;
      const key = (element.propertyName ?? element.name).getText();
      named.add(key);
      if ((states.has(key) || computes.has(key)) && !usedIn(excluded, element, resolve)) return element.name.getText();
    }
    // Only `@state` for the copy: an own field. A field holding a hook is copied as the reference —
    // its signals are read through it, not by copying it — and a `@compute` is a getter on the
    // prototype, which a copy of own members never calls. Measured: the copy's own keys were
    // `props`, the two `@state` fields and the two hook fields.
    const rest = parameter.name.elements.find((one) => one.dotDotDotToken !== undefined);
    if (rest !== undefined && [...states].some((member) => !named.has(member))) return `...${rest.name.getText()}`;
  }

  // What a destructure took BESIDE the binding the value is made of: `const { id, page } = self.props`
  // reads `page` as plainly as `self.props.page` would, though only `id` is in the value.
  for (const { from, keys } of taken) {
    const written = from.getText();
    for (const key of keys) {
      if (isOwner(from) || owner.isRest(from)) {
        if (key === "props") return `${written}.props`;
        if (reactive.has(key)) return `${written}.${key}`;
      }
      if (
        ts.isPropertyAccessExpression(from) &&
        from.name.text === "props" &&
        (isOwner(from.expression) || owner.isRest(from.expression))
      )
        return `${written}.${key}`;
    }
  }
  return undefined;
}

/**
 * A destructure of something that is not written out — `const { id, page } = self.props` — and the
 * keys it takes beside the one a value is made of. Excluding `self.props` for `id` must not hide
 * `page`, which moving runs the callback again with `id` unchanged.
 */
export interface TakenBeside {
  from: ts.Expression;
  keys: readonly string[];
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
        // object written there, or — for anything else — the source itself, with the keys taken beside
        // it asked about separately (`TakenBeside`). Excluding the whole initialiser hid `page` in
        // `const { id, page } = self.props` and `self.tick` in `const [id, t] = [self.props.id,
        // self.tick]` (review of fix/trial-findings-4, item 1).
        const taken: TakenBeside[] = [];
        const followed = new Set<ts.Node>();
        for (let index = 0; index < madeOf.length && index < 50; index++) {
          (function locals(node: ts.Node): void {
            if (ts.isIdentifier(node)) {
              const declared = resolve(node)?.declarations?.[0];
              const part = declared === undefined ? undefined : sourceOfBinding(declared);
              if (part !== undefined && inCallback(part.declaration) && !followed.has(declared as ts.Node)) {
                followed.add(declared as ts.Node);
                if (!madeOf.includes(part.value)) madeOf.push(part.value);
                if (part.beside !== undefined) taken.push(part.beside);
              }
            }
            ts.forEachChild(node, locals);
          })(madeOf[index]);
        }
        // A key taken beside one binding may be the next binding the value is made of.
        const madeOfNames = new Set(
          [...followed].flatMap((one) => (ts.isBindingElement(one) ? [(one.propertyName ?? one.name).getText()] : [])),
        );
        const beside = taken.map(({ from, keys }) => ({ from, keys: keys.filter((key) => !madeOfNames.has(key)) }));
        const rebuiltBecauseOf = reactiveReadIn(call.arguments[1], cls, resolve, madeOf, beside);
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
 * otherwise the source itself, with the other keys the pattern takes from it.
 */
function sourceOfBinding(
  declared: ts.Declaration,
): { declaration: ts.VariableDeclaration; value: ts.Node; beside?: TakenBeside } | undefined {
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
  const keys = pattern.elements.flatMap((one) =>
    one === declared || one.dotDotDotToken !== undefined || !ts.isIdentifier(one.propertyName ?? one.name)
      ? []
      : [(one.propertyName ?? one.name).getText()],
  );
  return { declaration: holder, value: holder.initializer, beside: { from: source, keys } };
}

/** Whether a name this binding declares is read inside any of these nodes — what a value is made of. */
function usedIn(nodes: readonly ts.Node[], binding: ts.BindingElement, resolve: RuleContext["resolve"]): boolean {
  let used = false;
  for (const node of nodes) {
    (function look(at: ts.Node): void {
      if (used) return;
      if (ts.isIdentifier(at) && resolve(at)?.declarations?.includes(binding)) {
        used = true;
        return;
      }
      ts.forEachChild(at, look);
    })(node);
  }
  return used;
}
