import type { ClassAsChildIssue, ComponentNode, Reference } from "./types";
import ts from "typescript";
import { unwrapAs, ALIAS_HOPS, SLOT_DEPTH } from "./shapes";
import { positionOf } from "../syntax";

/**
 * The component a tag, an argument or a name comes to.
 */
export function referenceReader({
  checker,
  resolve,
  components,
  splicedComponent,
  pathOf,
  program,
}: {
  checker: ts.TypeChecker;
  resolve: (id: ts.Node) => ts.Symbol | undefined;
  components: Map<ts.Symbol, ComponentNode>;
  splicedComponent: (symbol: ts.Symbol) => ComponentNode | undefined;
  pathOf: (file: string) => string;
  program: ts.Program;
}) {
  const classesAsChildren: ClassAsChildIssue[] = [];

  /**
   * The object literal a function hands back, if it plainly hands one back.
   *
   * Two shapes and no more: `return { … }` in a body, and a concise arrow `() => ({ … })`. A factory
   * that builds its result any other way is one this cannot read, and it says so by resolving
   * nothing rather than by guessing.
   */
  function returnedObject(declaration: ts.Declaration | undefined): ts.ObjectLiteralExpression | undefined {
    const fn =
      declaration && (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration))
        ? declaration
        : declaration &&
            ts.isVariableDeclaration(declaration) &&
            declaration.initializer &&
            (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))
          ? declaration.initializer
          : undefined;
    if (!fn) return undefined;

    const body = fn.body;
    if (!body) return undefined;
    if (!ts.isBlock(body))
      return ts.isParenthesizedExpression(body) && ts.isObjectLiteralExpression(body.expression)
        ? body.expression
        : undefined;

    let found: ts.ObjectLiteralExpression | undefined;
    for (const statement of body.statements) {
      if (ts.isReturnStatement(statement) && statement.expression) {
        const expression = unwrapAs(statement.expression);
        if (ts.isObjectLiteralExpression(expression)) found = expression;
      }
    }
    return found;
  }

  /** What a key of that object NAMES, with the `as` casts peeled off. */
  function memberNamed(literal: ts.ObjectLiteralExpression, key: string): ComponentNode | undefined {
    for (const property of literal.properties) {
      if (!property.name || !ts.isIdentifier(property.name) || property.name.text !== key) continue;
      if (ts.isShorthandPropertyAssignment(property)) return componentAt(property.name);
      if (ts.isPropertyAssignment(property)) return componentAt(unwrapAs(property.initializer));
    }
    return undefined;
  }

  /**
   * Whether every value this expression can hold is a string — an intrinsic element.
   *
   * One hop to a local const, and both arms of a ternary, which is how a tag chosen between two
   * elements is written. Anything else is unknown, and unknown is a hole rather than a guess.
   */
  function namesAnElement(expression: ts.Expression, seen = new Set<ts.Node>()): boolean {
    // A chain of aliases can close on itself — `const A = B; const B = A;` — and the guard, not a
    // depth, is what ends it. Found when the tag path started asking this too.
    if (seen.has(expression)) return false;
    seen.add(expression);
    if (ts.isStringLiteralLike(expression)) return true;
    if (ts.isConditionalExpression(expression)) {
      return (
        namesAnElement(unwrapAs(expression.whenTrue), seen) && namesAnElement(unwrapAs(expression.whenFalse), seen)
      );
    }
    if (ts.isIdentifier(expression)) {
      const behind = initializerBehind(expression);
      if (behind !== undefined && behind !== expression && namesAnElement(unwrapAs(behind), seen)) return true;
    }
    return stringTyped(expression);
  }

  /**
   * Whether the TYPE says every value is a string, where the syntax cannot — `node.t` read from a
   * parsed content tree, `headingTag()` returning `"h1" | "h2"`. Read from the syntax alone, the docs
   * site's code block was an unresolved component and carried an ignore for a design that is right.
   * `any` and `unknown` are not string types, and a union with a component is not all strings: those
   * prove nothing and stay holes.
   */
  function stringTyped(expression: ts.Expression): boolean {
    const type = checker.getTypeAtLocation(expression);
    const parts = type.isUnion() ? type.types : [type];
    return parts.every((part) => (part.flags & ts.TypeFlags.StringLike) !== 0);
  }

  /**
   * `REGISTRY[key]` — every component a literal map's values name.
   *
   * The key is decided at run time and the map is not: what MAY be mounted is the union of its
   * values, which is the same `may reach` the whole walk is on. `undefined` means this is not that
   * shape, so the caller records a hole.
   */
  function registryComponents(expression: ts.Expression): ComponentNode[] | undefined {
    if (!ts.isElementAccessExpression(expression)) return undefined;
    const declaration = resolve(unwrapAs(expression.expression))?.declarations?.[0];
    const registry =
      declaration && (ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration))
        ? declaration.initializer
        : undefined;
    if (!registry || !ts.isObjectLiteralExpression(registry)) return undefined;

    const found: ComponentNode[] = [];
    for (const property of registry.properties) {
      if (ts.isPropertyAssignment(property)) {
        const target = componentAt(unwrapAs(property.initializer));
        if (target) found.push(target);
        continue;
      }
      /**
       * `{ Counter, ComputeDemo }` — a shorthand, and the symbol at that name is the PROPERTY, not
       * the value. Asking the checker for the property's symbol finds no class and the whole
       * registry reads as empty, which is how the documentation site's forty demos stayed
       * unreachable while the map sat in front of it.
       */
      if (ts.isShorthandPropertyAssignment(property)) {
        let symbol = checker.getShorthandAssignmentValueSymbol(property);
        // …and that symbol is the local binding, which for `{ Counter }` beside
        // `import { Counter } from "./Counter"` is the IMPORT. One more hop reaches the class.
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        const target = symbol ? (components.get(symbol) ?? splicedComponent(symbol)) : undefined;
        if (target) found.push(target);
      }
    }
    return found.length > 0 ? found : undefined;
  }

  /**
   * `{Named}` where `<Named />` was meant.
   *
   * A class among children renders nothing and says nothing — measured in core, the page comes up
   * without it and no record is emitted, because a class is a function and the check for an object
   * among children never sees it. Nothing legitimate has this shape: handing a component over is an
   * ATTRIBUTE, and that is a binding rather than a child.
   */
  function namedWhereAnElementWasMeant(child: ts.Node): void {
    if (!ts.isJsxExpression(child) || !child.expression) return;
    const look = (expression: ts.Expression, depth: number): void => {
      if (depth > 2) return;
      const target = componentAt(unwrapAs(expression));
      if (target) {
        classesAsChildren.push({ name: target.name, ...positionOf(expression) });
        return;
      }
      // `{cond && Named}` and `{cond ? Named : null}` are the same mistake behind a branch.
      if (ts.isConditionalExpression(expression)) {
        look(expression.whenTrue, depth + 1);
        look(expression.whenFalse, depth + 1);
        return;
      }
      if (
        ts.isBinaryExpression(expression) &&
        expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ) {
        look(expression.right, depth + 1);
        return;
      }
      if (ts.isArrayLiteralExpression(expression)) for (const element of expression.elements) look(element, depth + 1);
    };
    look(child.expression, 0);
  }

  /** The component a name in value position refers to, resolved through an import alias. */
  function componentAt(node: ts.Node, hops = 0): ComponentNode | undefined {
    if (!ts.isIdentifier(node)) return undefined;
    const symbol = resolve(node);
    if (!symbol) return undefined;
    const direct = components.get(symbol) ?? splicedComponent(symbol);
    if (direct) return direct;

    /**
     * `const Alias = Reader` and then `<Alias />`.
     *
     * One hop to what the name was declared with, which is the same hop already made for a loader,
     * for a binding and for a factory's registry — a tag was the one place without it, and it was
     * reported as a hole. Nothing is guessed: the initializer NAMES a class, and a name is all this
     * ever follows.
     */
    // Bounded, because two constants that name each other are a runtime error and ordinary syntax:
    // following one into the other without spending a hop runs the stack out. The same fault the
    // review found in the binding walk, and the `slots` fixture caught it here within the minute.
    if (hops >= ALIAS_HOPS) return undefined;
    const behind = initializerBehind(node);
    if (!behind || behind === node) return undefined;
    if (ts.isIdentifier(behind) || ts.isPropertyAccessExpression(behind)) return componentAt(behind, hops + 1);
    return undefined;
  }

  /**
   * Why a name did not reach a component, said precisely enough to act on.
   *
   * The distinction that matters is between "nothing declares this" and "it is declared in a
   * package this run does not read" — the second is what a manifest exists to close, and telling
   * a reader to go looking for a missing class when the class is in `node_modules` sends them
   * nowhere.
   */
  function whyUnresolved(node: ts.Node | undefined, what: string): string {
    if (!node) return `${what} is not a component element`;
    const text = node.getText();
    if (!ts.isIdentifier(node)) return `\`${text}\` is not a plain name, so nothing can say what it mounts`;
    const declaration = resolve(node)?.declarations?.[0];
    if (!declaration) return `\`${text}\` does not resolve to a declaration`;
    const file = declaration.getSourceFile();
    if (file.isDeclarationFile || file.fileName.includes("node_modules")) {
      return `\`${text}\` is declared in ${pathOf(file.fileName)}, which this run does not read`;
    }
    if (ts.isVariableDeclaration(declaration)) {
      return `\`${text}\` is a variable, and what it holds cannot be read from where it is declared`;
    }
    if (ts.isParameter(declaration)) return `\`${text}\` is a parameter, so only a caller can say what it mounts`;
    return `\`${text}\` does not name a component class`;
  }

  /**
   * `<AsyncLoad lazy={…} namedExport="Page" />` — the component in another chunk.
   *
   * This is the largest edge kind an app has and it is not a tag: the documentation site reaches 75
   * of its 76 lazily-loaded components through one attribute. Nothing is guessed — the module is a
   * string LITERAL, which `ts.resolveModuleName` answers, and `namedExport` is a string literal
   * saying which export to take, so the class is named rather than inferred.
   *
   * **The constraint is not ours to impose.** A bundler can only split what it can see statically,
   * so a loader this cannot read is one no bundler could split either.
   */
  function lazyTargets(opening: ts.JsxOpeningLikeElement): Reference[] | undefined {
    const attribute = opening.attributes.properties.find(
      (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === "lazy",
    );
    const loader =
      attribute?.initializer && ts.isJsxExpression(attribute.initializer)
        ? attribute.initializer.expression
        : undefined;
    if (!attribute || !loader) return undefined;

    const named = opening.attributes.properties.find(
      (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === "namedExport",
    );
    const asked = named?.initializer;
    if (
      asked &&
      !(
        ts.isStringLiteral(asked) ||
        (ts.isJsxExpression(asked) && asked.expression && ts.isStringLiteral(asked.expression))
      )
    ) {
      return [{ target: undefined, site: attribute }];
    }
    const exportName = asked
      ? ts.isStringLiteral(asked)
        ? asked.text
        : ((asked as ts.JsxExpression).expression as ts.StringLiteral).text
      : "default";

    const { literals, computed } = importsUnder(loader);
    const references: Reference[] = literals.map((literal) => ({
      target: classExported(literal, exportName),
      site: literal,
    }));
    // A specifier built at runtime: no bundler can split it either, so there is nothing to name.
    for (let i = 0; i < computed; i += 1) references.push({ target: undefined, site: attribute });
    if (references.length === 0) references.push({ target: undefined, site: attribute });
    return references;
  }

  /**
   * Every `import("…")` a loader can reach, written where it may be.
   *
   * Three shapes, all measured in this repository: written in the JSX; behind ONE hop to a static
   * field or a module const, which is where `RMD020` pushes it (a fresh arrow in the JSX is a new
   * prop on every render); and a literal registry indexed by a runtime key, which is a union of its
   * values. The body is searched rather than read as a single expression, because a loader that
   * retries or races still reaches its module — and `may reach` is the semantics wanted anyway.
   */
  function importsUnder(expression: ts.Expression): { literals: ts.StringLiteralLike[]; computed: number } {
    const found = scanImports(expression);
    if (found.literals.length > 0 || found.computed > 0) return found;

    if (ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression)) {
      const behind = initializerBehind(expression);
      return behind ? scanImports(behind) : found;
    }
    if (ts.isElementAccessExpression(expression)) {
      const registry = initializerBehind(expression.expression);
      if (!registry || !ts.isObjectLiteralExpression(registry)) return found;
      const union = { literals: [] as ts.StringLiteralLike[], computed: 0 };
      for (const property of registry.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const value = scanImports(property.initializer);
        union.literals.push(...value.literals);
        union.computed += value.computed;
      }
      return union;
    }
    return found;
  }

  function scanImports(node: ts.Node): { literals: ts.StringLiteralLike[]; computed: number } {
    const literals: ts.StringLiteralLike[] = [];
    let computed = 0;
    (function scan(current: ts.Node) {
      if (ts.isCallExpression(current) && current.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const specifier = current.arguments[0];
        if (specifier && ts.isStringLiteralLike(specifier)) literals.push(specifier);
        else computed += 1;
      }
      ts.forEachChild(current, scan);
    })(node);
    return { literals, computed };
  }

  /** One hop: the value a name was declared with, when the declaration carries an initializer. */
  function initializerBehind(expression: ts.Expression): ts.Expression | undefined {
    if (!ts.isIdentifier(expression) && !ts.isPropertyAccessExpression(expression)) return undefined;
    const declaration = resolve(expression)?.declarations?.[0];
    if (!declaration) return undefined;
    if (
      ts.isVariableDeclaration(declaration) ||
      ts.isPropertyDeclaration(declaration) ||
      ts.isPropertyAssignment(declaration)
    ) {
      // Through a cast: `Reader as unknown as typeof Reader` is the same class with another type, and
      // is how a package narrows one — `@ramonda/router` exports `Link` and `Navigator` that way.
      return declaration.initializer && unwrapAs(declaration.initializer);
    }
    return undefined;
  }

  /**
   * The component a module exports under a name.
   *
   * The specifier resolves against the file it is WRITTEN in, not the one holding the JSX — the
   * loaders of the documentation site live in a generated module, and measuring from the JSX
   * resolved 0 of its 75 pages while measuring from the module resolves all 75.
   */
  function classExported(specifier: ts.StringLiteralLike, exportName: string): ComponentNode | undefined {
    const resolved = ts.resolveModuleName(
      specifier.text,
      specifier.getSourceFile().fileName,
      program.getCompilerOptions(),
      ts.sys,
    ).resolvedModule;
    if (!resolved) return undefined;
    const file = program.getSourceFile(resolved.resolvedFileName);
    const moduleSymbol = file && checker.getSymbolAtLocation(file);
    if (!moduleSymbol) return undefined;
    let symbol = checker.getExportsOfModule(moduleSymbol).find((s) => s.name === exportName);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.declarations?.find(ts.isClassLike);
    const declared = declaration?.name && checker.getSymbolAtLocation(declaration.name);
    if (!declared) return undefined;
    // The module may be one this run does not read, in which case its package's fragment is where
    // the class is declared — a lazily loaded page from an INSTALLED package resolved to nothing
    // before, and the whole chunk went unjudged.
    return components.get(declared) ?? splicedComponent(declared);
  }

  /**
   * What a tag hands to the mounted component's slots — `<Slot view={Reader} />`.
   *
   * Walked to any DEPTH, keyed by the path it was found at: `view`, `spec.toolbar.right.inner`,
   * `spec.columns[].cell`. Depth costs nothing here — it is an object literal, an array and a
   * ternary, all of them syntax — and it is what makes a slot at depth five the same mechanism as
   * one at depth one, with a longer string. A ternary hands over BOTH arms, because the question
   * is what may reach, not what will.
   */
  function bindingsIn(opening: ts.JsxOpeningLikeElement): Map<string, ComponentNode[]> {
    const found = new Map<string, ComponentNode[]>();
    const add = (path: string, target: ComponentNode): void => {
      const already = found.get(path);
      if (already) already.push(target);
      else found.set(path, [target]);
    };

    const dig = (expression: ts.Expression, path: string, depth: number): void => {
      if (depth > SLOT_DEPTH) return;
      const target = componentAt(expression);
      if (target) {
        add(path, target);
        return;
      }
      // One hop through a module constant, which is where RMD020 pushes anything built the same
      // way on every render — `spec={SPEC}` rather than the literal in the JSX.
      // `depth + 1`, like every other branch: two constants that name each other are a runtime
      // error and ordinary syntax, and following them with the depth unchanged recursed until the
      // stack gave out — a build step that dies with a trace instead of a diagnostic, taking every
      // other check in the run with it.
      const behind = initializerBehind(expression);
      if (behind && behind !== expression) {
        dig(behind, path, depth + 1);
        return;
      }
      if (ts.isObjectLiteralExpression(expression)) {
        for (const property of expression.properties) {
          if (ts.isPropertyAssignment(property))
            dig(property.initializer, `${path}.${property.name.getText()}`, depth + 1);
          else if (ts.isShorthandPropertyAssignment(property))
            dig(property.name, `${path}.${property.name.text}`, depth + 1);
        }
        return;
      }
      if (ts.isArrayLiteralExpression(expression)) {
        for (const element of expression.elements) dig(element, `${path}[]`, depth + 1);
        return;
      }
      if (ts.isConditionalExpression(expression)) {
        dig(expression.whenTrue, path, depth);
        dig(expression.whenFalse, path, depth);
        return;
      }
      if (ts.isParenthesizedExpression(expression)) dig(expression.expression, path, depth);
    };

    for (const attribute of opening.attributes.properties) {
      if (!ts.isJsxAttribute(attribute) || !attribute.initializer) continue;
      if (!ts.isJsxExpression(attribute.initializer) || !attribute.initializer.expression) continue;
      dig(attribute.initializer.expression, attribute.name.getText(), 1);
    }
    return found;
  }

  /** Why a loader named nothing, said where a reader can act on it. */
  function whyLazyUnresolved(site: ts.Node): string {
    if (ts.isStringLiteralLike(site)) return `\`${site.text}\` exports no component under the name this asks for`;
    return 'the loader has no `import("…")` with a literal specifier, so nothing can name what it loads';
  }

  return {
    classesAsChildren,
    returnedObject,
    memberNamed,
    componentAt,
    whyUnresolved,
    namesAnElement,
    initializerBehind,
    registryComponents,
    namedWhereAnElementWasMeant,
    bindingsIn,
    lazyTargets,
    whyLazyUnresolved,
  };
}
