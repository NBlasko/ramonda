import type MagicString from "magic-string";

/**
 * `@state` written by the build: each field the decorator marks becomes its signal, made where the field's
 * initializer ran and held in a slot of the instance, and a getter and a setter on the class that read and write
 * it — what `@state` does, with nothing defined on the instance. Measured (production build, node 24): a component
 * with five `@state` fields cost 6.5–6.7 µs to construct through the decorator, 1.4–1.6 µs written this way (measured
 * side by side, 2026-12-21); two reads 0.45 µs against 0.07–0.14.
 *
 * ```tsx
 * @state count = 0;
 * // becomes
 * ;[__ramondaS0 ??= Symbol("count")] = __ramondaState(this, "count", 0);
 * get count() { return this[__ramondaS0]?.get(); }
 * set count(v) { __ramondaWrite(this, "count", this[__ramondaS0], v); }
 * // and, once, after the class
 * __ramondaStateNames(Counter, ["count"]);
 * ```
 *
 * Only a field `@state` alone decorates, by a name it can read, in a class declaration: not `static`, not
 * `#private`, not a computed name, not `accessor`, with no other decorator beside it, and not in a class
 * expression — those keep the decorator, which does the same, slower.
 * `@ramonda/check` refuses the first three outright.
 */

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

/** The modules whose `state` export is `@state`: the package, and for core's own suite its own files. */
export const STATE_MODULES: readonly string[] = ["@ramonda/core"];

export interface StateWritten {
  /** The slot symbols, one statement each, to declare where the module's own code starts. */
  declarations: string;
  /** Whether any field was written, so the helpers are imported. */
  written: boolean;
}

/** The local names `state` is imported under from one of `modules`. */
function stateNames(program: Node, modules: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const statement of program.body as Node[]) {
    if (statement.type !== "ImportDeclaration") continue;
    const from = (statement.source as { value: string }).value;
    // The specifier itself, or one that ends in it after a `/`: `"../index"` for `"index"`, never `"./datastore"` for
    // `"store"`.
    if (!modules.some((module) => from === module || from.endsWith(`/${module}`))) continue;
    if (statement.importKind === "type") continue;
    for (const specifier of (statement.specifiers as Node[]) ?? []) {
      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue;
      const imported = specifier.imported as { name?: string; value?: string };
      if ((imported.name ?? imported.value) === "state") names.add((specifier.local as { name: string }).name);
    }
  }
  return names;
}

/**
 * The names a pattern binds — `a`, `{ a, b: c }`, `[a, ...d]`, `a = 1`, a parameter property's — collected into
 * `into`.
 */
function bindingsOf(pattern: Node | null | undefined, into: Set<string>): void {
  if (!pattern) return;
  switch (pattern.type) {
    case "Identifier":
      into.add(pattern.name as string);
      return;
    case "ObjectPattern":
      for (const property of pattern.properties as Node[])
        bindingsOf(property.type === "RestElement" ? property : (property.value as Node), into);
      return;
    case "ArrayPattern":
      for (const element of pattern.elements as (Node | null)[]) bindingsOf(element, into);
      return;
    case "AssignmentPattern":
      bindingsOf(pattern.left as Node, into);
      return;
    case "RestElement":
      bindingsOf(pattern.argument as Node, into);
      return;
    case "TSParameterProperty":
      bindingsOf(pattern.parameter as Node, into);
      return;
  }
}

/**
 * Every name the module binds outside its own imports, at any depth: a variable, a function and its parameters — a
 * `declare function` too — a class, a `catch` parameter, an enum, a namespace (`namespace state.inner` binds
 * `state`), an `import state = Other.track`, and an import inside a `declare module`. A `state` bound there may be
 * what a decorator names in its scope, and only scope tells — so a name in this set is left to the decorator, which
 * is right in every scope. The module's own imports are read by `stateNames`, and not walked here.
 */
function boundOutsideImports(node: unknown, into: Set<string>): Set<string> {
  if (node === null || typeof node !== "object") return into;
  if (Array.isArray(node)) {
    for (const child of node) boundOutsideImports(child, into);
    return into;
  }
  const typed = node as Node;
  switch (typed.type) {
    // Not the module's own — the caller leaves those out — but one in a `declare module "…"` block.
    case "ImportDeclaration":
      for (const specifier of (typed.specifiers as Node[]) ?? []) bindingsOf(specifier.local as Node, into);
      return into;
    case "TSImportEqualsDeclaration":
      bindingsOf(typed.id as Node, into);
      break;
    case "VariableDeclarator":
      bindingsOf(typed.id as Node, into);
      break;
    case "FunctionDeclaration":
    case "TSDeclareFunction":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      bindingsOf(typed.id as Node | null, into);
      for (const param of (typed.params as Node[]) ?? []) bindingsOf(param, into);
      break;
    case "ClassDeclaration":
    case "ClassExpression":
    case "TSEnumDeclaration":
      if ((typed.id as Node | null)?.type === "Identifier") bindingsOf(typed.id as Node, into);
      break;
    case "TSModuleDeclaration": {
      // `namespace a.b.c` binds `a`, the name on the left; `declare module "m"` binds none.
      let id = typed.id as Node | null;
      while (id?.type === "TSQualifiedName") id = id.left as Node;
      if (id?.type === "Identifier") bindingsOf(id, into);
      break;
    }
    case "CatchClause":
      bindingsOf(typed.param as Node | null, into);
      break;
  }
  for (const key in typed) {
    if (key === "type" || key === "start" || key === "end") continue;
    boundOutsideImports(typed[key], into);
  }
  return into;
}

/** Every class in the module, at any depth. */
function* classesIn(node: unknown): Generator<Node> {
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) yield* classesIn(child);
    return;
  }
  const typed = node as Node;
  if (typed.type === "ClassDeclaration" || typed.type === "ClassExpression") yield typed;
  for (const key in typed) {
    if (key === "type" || key === "start" || key === "end") continue;
    const child = typed[key];
    if (child !== null && typeof child === "object") yield* classesIn(child);
  }
}

/** A field `@state` alone decorates, under a name the build can write a getter for. */
function isWritable(member: Node, names: Set<string>): boolean {
  if (member.type !== "PropertyDefinition" || member.static === true || member.computed === true) return false;
  if (member.declare === true) return false;
  if ((member.key as Node).type !== "Identifier") return false;
  const decorators = (member.decorators as Node[] | undefined) ?? [];
  if (decorators.length !== 1) return false;
  const expression = decorators[0].expression as Node;
  return expression.type === "Identifier" && names.has(expression.name as string);
}

/**
 * Writes every `@state` field of the module as its signal, getter and setter. `undefined` when the module imports
 * no `@state` or no field takes it.
 */
export function writeStateFields(
  program: Node,
  out: MagicString,
  modules: readonly string[] = STATE_MODULES,
): StateWritten | undefined {
  const names = stateNames(program, modules);
  if (names.size === 0) return undefined;
  const bound = new Set<string>();
  for (const statement of program.body as Node[])
    if (statement.type !== "ImportDeclaration") boundOutsideImports(statement, bound);
  for (const name of bound) names.delete(name);
  if (names.size === 0) return undefined;

  const symbols: string[] = [];
  for (const definition of classesIn(program.body)) {
    // A declaration, by its name: the names are written by a statement after it. A static block or field inside a
    // class that also has other decorators makes esbuild rename the class (`_Widget`), and a class expression has
    // no name to write them by without wrapping it in a call, which would take its inferred name — so an
    // expression keeps the decorator.
    const named = definition.type === "ClassDeclaration" ? (definition.id as Node | null)?.name : undefined;
    if (typeof named !== "string") continue;
    const body = definition.body as Node;
    const fields: string[] = [];
    for (const member of body.body as Node[]) {
      if (!isWritable(member, names)) continue;
      const name = (member.key as Node).name as string;
      const slot = `__ramondaS${symbols.length}`;
      symbols.push(slot);
      // Made where the class is first evaluated, and held in a `var`: a class a hoisted function declares can be
      // evaluated before the module's body runs — in a circular import — when a `const` would not exist yet.
      const key = `${slot} ??= Symbol(${JSON.stringify(name)})`;
      fields.push(name);
      const quoted = JSON.stringify(name);
      const value = member.value as Node | null;
      const accessors =
        ` get ${name}() { return this[${slot}]?.get(); }` +
        ` set ${name}(value) { __ramondaWrite(this, ${quoted}, this[${slot}], value); }`;
      if (value === null) {
        out.overwrite(member.start, member.end, `;[${key}] = __ramondaState(this, ${quoted}, undefined);${accessors}`);
      } else {
        // The initializer stays as it was written, with its place in the source map.
        // The leading `;` ends a field above written without one: a line starting with `[` would continue it.
        out.overwrite(member.start, value.start, `;[${key}] = __ramondaState(this, ${quoted}, `);
        // A field written without its `;` ends where its initializer does: nothing there to write over.
        if (value.end < member.end) out.overwrite(value.end, member.end, `);${accessors}`);
        else out.appendLeft(value.end, `);${accessors}`);
      }
    }
    if (fields.length > 0)
      out.appendLeft(definition.end, `\n__ramondaStateNames(${named}, ${JSON.stringify(fields)});`);
  }
  if (symbols.length === 0) return undefined;
  return { declarations: `var ${symbols.join(", ")};\n`, written: true };
}
