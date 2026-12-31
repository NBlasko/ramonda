import ts from "typescript";
import type { RouteView, ComponentNode, ParamsOffRouteIssue, UnsuppliedKeyIssue, Reference } from "./types";
import { openingOf, jsxTagName, exits } from "./shapes";
import { positionOf, isThisUse } from "../syntax";

/**
 * What `Object.prototype` gives every object, so a read of one names no param.
 *
 * Module scope rather than inside the walk: a `const` below its own use site is in the temporal dead
 * zone when the walk reaches it, and this one was — `ReferenceError: Cannot access 'OBJECT_MEMBERS'
 * before initialization`, from reviewing this branch.
 */
const OBJECT_MEMBERS = new Set([
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "toString",
  "valueOf",
  "constructor",
]);

/**
 * The route tables, the outlets and what stands on a route.
 */
export function routeReader({
  checker,
  resolve,
  resolveLocal,
  componentAt,
}: {
  checker: ts.TypeChecker;
  resolve: (id: ts.Node) => ts.Symbol | undefined;
  resolveLocal: (id: ts.Node) => ts.Symbol | undefined;
  componentAt: (node: ts.Node, hops?: number) => ComponentNode | undefined;
}) {
  /**
   * Symbol of a `createRoutes(...)` binding → the tag names in its table, as NODES, each with the
   * PATTERN it is keyed by.
   *
   * The nodes rather than their text, because a view is resolved to a component by symbol and the
   * table is read in pass 1, before every class is known. The pattern comes along because it is the
   * only place the route's `:params` are written down, and it is thrown away everywhere else.
   */
  const routeTables = new Map<ts.Symbol, RouteView[]>();

  /** Tables another `createRoutes` takes as a part — see `viewsOf`; never stranded on their own. */
  const tablesTakenAsParts = new Set<ts.Symbol>();

  /** The routes a part under a condition holds, with the condition — see `LinkToConditionalRouteIssue`. */
  const conditionalRoutes = new Map<string, { condition: string; negated: boolean }[]>();

  /** Every link to a route this can read: `<Link href>`, a navigator's `push`/`replace`, `route()`. */
  const routeLinks: {
    owner: ComponentNode;
    href: string;
    /** What the href is matched against a pattern with: each `${…}` stands for one segment. */
    sample?: string;
    /** `route("/admin/:id", …)` names the route itself. */
    pattern?: string;
    guards: { condition: string; negated: boolean }[];
    node: ts.Node;
  }[] = [];

  /** Which of them some `<RouteOutlet routes={…}>` in this run actually named, and from where. */
  const mountedTables = new Map<ts.Symbol, ComponentNode[]>();

  /**
   * Whether some outlet in this run spreads props this cannot read.
   *
   * `<RouteOutlet {...props} />` may be handing over any table in the program, so once one of those
   * is here, “nothing hands this table to an outlet” is a claim nobody can make — the same sentence
   * `deadOnes` and the declaration rules already live by: a checker that cannot tell a missing
   * thing from an invisible one may not report either.
   */
  const unreadOutlet = { found: false };

  /**
   * Every `this.<member>.params(<pattern>)` in the program, with the component that wrote it.
   *
   * Collected during the class walk and judged after it, like every other question about ABSENCE:
   * whether an outlet is above this component is a fact about arrangements, and no arrangement is
   * known until every root has been descended.
   */
  const paramReads: (Omit<ParamsOffRouteIssue, "why" | "route" | "missing" | "path"> & {
    owner: ComponentNode;
  })[] = [];

  /** The same, for the argument-less door — collected and judged in exactly the same two steps. */
  const keyedReads: (Omit<UnsuppliedKeyIssue, "why" | "route" | "missing" | "path"> & {
    owner: ComponentNode;
  })[] = [];

  /** `const routes = createRoutes({ "/": <Home/> })` — the views are rendered by whichever
   * component hands this table to a `<RouteOutlet>`. */
  function collectRouteTable(node: ts.Node): void {
    if (!ts.isVariableDeclaration(node) || !node.initializer) return;
    if (!ts.isCallExpression(node.initializer) || !callsRouteFactory(node.initializer)) return;
    const symbol = node.name && ts.isIdentifier(node.name) ? checker.getSymbolAtLocation(node.name) : undefined;
    if (!symbol) return;
    routeTables.set(symbol, viewsOf(node.initializer));
    // A table another table takes as a part is reached through that one, and judged there.
    const take = (argument: ts.Expression): void => {
      let at = argument;
      while (ts.isParenthesizedExpression(at) || ts.isAsExpression(at) || ts.isSatisfiesExpression(at))
        at = at.expression;
      if (ts.isConditionalExpression(at)) {
        // Each arm's routes exist only where the condition says — the false arm's where it does not.
        const { condition, negated } = conditionOf(at.condition);
        for (const [arm, flipped] of [
          [at.whenTrue, false],
          [at.whenFalse, true],
        ] as const) {
          // A part inside a part needs both conditions — found by review, the outer one used to replace
          // the inner one, and a link under the outer alone was silent.
          for (const view of viewsOfPart(arm)) {
            if (view.route === undefined) continue;
            const needs = conditionalRoutes.get(view.route) ?? [];
            const guard = { condition, negated: negated !== flipped };
            if (!needs.some((one) => one.condition === guard.condition && one.negated === guard.negated))
              needs.push(guard);
            conditionalRoutes.set(view.route, needs);
          }
        }
        take(at.whenTrue);
        take(at.whenFalse);
        return;
      }
      if (!ts.isIdentifier(at)) return;
      const part = resolve(at);
      if (part) tablesTakenAsParts.add(part);
    };
    for (const argument of node.initializer.arguments) take(argument);
  }

  /**
   * A string written here, or held by a `const` one hop away.
   *
   * Extracting the routes into constants and using them on BOTH sides — in the table and in the
   * read — is the tidier way to write this, and reading only literals went silent on exactly that:
   * the tidier the code, the less was checked. One hop, and `const` only, because a `let` may hold
   * something else by the time it is used and this is a claim a build can fail on.
   */
  function literalStringOf(node: ts.Node | undefined): string | undefined {
    if (node === undefined) return undefined;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (!ts.isIdentifier(node)) return undefined;

    const declaration = resolve(node)?.declarations?.[0];
    if (declaration === undefined || !ts.isVariableDeclaration(declaration)) return undefined;
    if (!ts.isVariableDeclarationList(declaration.parent)) return undefined;
    if ((declaration.parent.flags & ts.NodeFlags.Const) === 0) return undefined;

    const written = declaration.initializer;
    return written !== undefined && (ts.isStringLiteral(written) || ts.isNoSubstitutionTemplateLiteral(written))
      ? written.text
      : undefined;
  }

  /**
   * The route pattern a view is keyed by — `"/users/:id"` in `{ "/users/:id": <UserPage /> }`.
   *
   * The ONLY place a route's `:params` are written down. Everything downstream of the table knows
   * which component an outlet mounts and, until this existed, nothing knew under which path — so
   * `params("/bar/:barId")` inside a page mounted at `/foo/:fooId` was a runtime throw that no
   * static reading could reach.
   *
   * Climbs to the nearest key rather than reading the object literal directly, because the scan
   * that finds views goes arbitrarily deep: `{ "/": <Layout><Home /></Layout> }` has two views under
   * one key, and both really are on that route.
   *
   * `undefined` for a key that is not a literal, which is what a table built in a loop has —
   * `table[page.path] = …` names its paths at runtime. Unknown, and therefore unjudged.
   */
  function routeKeyOf(node: ts.Node): string | undefined {
    for (let at: ts.Node | undefined = node; at !== undefined; at = at.parent) {
      if (ts.isPropertyAssignment(at)) {
        const name = at.name;
        // A COMPUTED key — `{ [USER_ROUTE]: <UserPage /> }` — is read through the same one hop as
        // the read side, so a table and a `params()` that share a constant are both understood.
        return literalStringOf(ts.isComputedPropertyName(name) ? name.expression : name);
      }
      if (ts.isBinaryExpression(at) && at.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const target = at.left;
        if (!ts.isElementAccessExpression(target)) return undefined;
        return literalStringOf(target.argumentExpression);
      }
      if (ts.isSourceFile(at)) return undefined;
    }
    return undefined;
  }

  /** The views one part of a table holds — `viewsOf`, for a single argument. */
  function viewsOfPart(part: ts.Expression): RouteView[] {
    return viewsOf(ts.factory.createCallExpression(ts.factory.createIdentifier("createRoutes"), undefined, [part]));
  }

  /**
   * A condition as one name to compare by: whitespace and parentheses dropped, and a leading `!`
   * turned into the polarity, so `!import.meta.env.DEV` is `import.meta.env.DEV`, negated.
   */
  function conditionOf(expression: ts.Expression): { condition: string; negated: boolean } {
    let at = expression;
    let negated = false;
    for (let hops = 0; ; ) {
      if (ts.isParenthesizedExpression(at)) at = at.expression;
      else if (ts.isPrefixUnaryExpression(at) && at.operator === ts.SyntaxKind.ExclamationToken) {
        negated = !negated;
        at = at.operand;
      } else if (ts.isIdentifier(at) && hops < 20) {
        // `const isAdmin = features.admin` and `if (isAdmin)` are one condition. Found reviewing the
        // rule's design: compared as text, a guard written through a name was told it was missing.
        const declaration = resolve(at)?.declarations?.[0];
        const list = declaration?.parent;
        if (
          declaration === undefined ||
          !ts.isVariableDeclaration(declaration) ||
          declaration.initializer === undefined ||
          list === undefined ||
          !ts.isVariableDeclarationList(list) ||
          (list.flags & ts.NodeFlags.Const) === 0
        )
          break;
        at = declaration.initializer;
        hops++;
      } else break;
    }
    const text = at.getText().replace(/\s+/g, "");
    // `import.meta.env.PROD` is `!import.meta.env.DEV`: the build that is not production is the
    // development one. Two spellings of one condition, compared as one.
    if (text === "import.meta.env.PROD") return { condition: "import.meta.env.DEV", negated: !negated };
    return { condition: text, negated };
  }

  /**
   * Every name a route table gives a view, however the table was built.
   *
   * Reading only the JSX written INSIDE `createRoutes(...)` covered a literal table and nothing
   * else — and this repository's documentation site builds its table in a loop, `table[page.path] =
   * __h(DocPage, { meta: page })`, over a hundred paths. Measured: its whole routing was invisible,
   * the walk reached 10 of 153 nodes, and the run still said every consumer had a provider above
   * it. It had judged almost nothing.
   *
   * So an identifier is followed to its declaration and to every WRITE into that binding, and a
   * view is read whether it is written as a tag or handed to the factory directly.
   */
  function viewsOf(call: ts.CallExpression, followed = new Set<ts.Node>([call])): RouteView[] {
    const found: RouteView[] = [];
    const take = (node: ts.Node): void => {
      const route = routeKeyOf(node);
      found.push(route === undefined ? { node } : { node, route });
    };
    const scan = (from: ts.Node): void => {
      ts.forEachChild(from, function walk(n) {
        const opening = openingOf(n);
        if (opening && jsxTagName(n)) take(opening.tagName);
        // `__h(DocPage, …)` — the same edge, written through the factory the JSX compiles to.
        if (ts.isCallExpression(n) && /^_*h$/.test(n.expression.getText())) {
          const first = n.arguments[0];
          if (first && ts.isIdentifier(first) && /^[A-Z]/.test(first.text)) take(first);
        }
        ts.forEachChild(n, walk);
      });
    };

    /**
     * Every argument is a PART — `createRoutes(tournamentRoutes, cond ? debugRoutes : undefined, { … })`,
     * see the router's `DESIGN-module-routes.md`. Read before it was: only the first argument, so a
     * page behind a condition's part was judged on no route at all.
     *
     * - a name holding another `createRoutes` is that table's parts, recursively;
     * - a condition is BOTH arms — which one a build keeps is not this reading's question;
     * - `undefined` adds nothing;
     * - any other name is a table written into one binding, a loop's for one — followed as before.
     */
    const part = (argument: ts.Expression): void => {
      let node = argument;
      while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))
        node = node.expression;
      if (ts.isConditionalExpression(node)) {
        part(node.whenTrue);
        part(node.whenFalse);
        return;
      }
      if (!ts.isIdentifier(node)) {
        scan(node);
        return;
      }
      if (node.text === "undefined") return;
      const declaration = resolve(node)?.declarations?.[0];
      const initializer = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
      if (initializer && ts.isCallExpression(initializer) && callsRouteFactory(initializer)) {
        if (followed.has(initializer)) return;
        followed.add(initializer);
        found.push(...viewsOf(initializer, followed));
        return;
      }
      if (initializer) scan(declaration as ts.Node);
      const file = declaration?.getSourceFile();
      const name = node.text;
      if (file) {
        ts.forEachChild(file, function walk(n) {
          if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
            const target = n.left;
            if (ts.isElementAccessExpression(target) && target.expression.getText() === name) scan(n);
          }
          ts.forEachChild(n, walk);
        });
      }
    };
    for (const argument of call.arguments) part(argument);
    return found;
  }

  /**
   * `<Link href="/debug">`, `this.nav.push("/admin")`, `route("/admin/:id", …)` — a link this can read,
   * with the conditions it sits under, judged after the walk by `linksOffTheirCondition`.
   *
   * Only what is WRITTEN is read: a literal, or a template whose `${…}` each stand for one segment. A
   * value worked out at runtime names no route this can quote back, and is left alone.
   */
  function collectRouteLink(node: ts.Node, cls: ts.ClassDeclaration, self: ComponentNode): void {
    const written = (value: ts.Expression | undefined): { href: string; sample: string } | undefined => {
      if (value === undefined) return undefined;
      const literal = literalStringOf(value);
      if (literal !== undefined) return { href: literal, sample: literal };
      if (!ts.isTemplateExpression(value)) return undefined;
      const parts = [value.head.text, ...value.templateSpans.map((span) => span.literal.text)];
      return { href: parts.join("${…}"), sample: parts.join("x") };
    };
    const add = (at: ts.Node, link: { href: string; sample?: string; pattern?: string }): void => {
      routeLinks.push({ owner: self, ...link, guards: guardsOf(at, cls), node: at });
    };

    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && knownAs(node.tagName).has("Link")) {
      const href = node.attributes.properties.find(
        (one): one is ts.JsxAttribute => ts.isJsxAttribute(one) && one.name.getText() === "href",
      );
      const value =
        href?.initializer === undefined
          ? undefined
          : ts.isJsxExpression(href.initializer)
            ? href.initializer.expression
            : href.initializer;
      const link = written(value);
      if (link) add(node, link);
      return;
    }
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    if (
      ts.isPropertyAccessExpression(callee) &&
      (callee.name.text === "push" || callee.name.text === "replace") &&
      navigatorMemberOf(callee.expression, cls) !== undefined
    ) {
      const link = written(node.arguments[0]);
      if (link) add(node, link);
      return;
    }
    if (ts.isIdentifier(callee) && knownAs(callee).has("route")) {
      const pattern = literalStringOf(node.arguments[0]);
      if (pattern !== undefined) add(node, { href: pattern, pattern });
    }
  }

  /** The conditions a node sits under inside its class: an `if`, a `&&`/`||`, a `? :`, an early return. */
  function guardsOf(node: ts.Node, cls: ts.ClassDeclaration): { condition: string; negated: boolean }[] {
    const guards: { condition: string; negated: boolean }[] = [];
    let child: ts.Node = node;
    for (let at = node.parent; at !== undefined && at !== cls; child = at, at = at.parent) {
      const under = (condition: ts.Expression, whenTrue: boolean): void => {
        // `a && b && <Link />` is under `a` and under `b` — found by review, the chain was read as one
        // condition and matched none.
        let at = condition;
        while (ts.isParenthesizedExpression(at)) at = at.expression;
        if (whenTrue && ts.isBinaryExpression(at) && at.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
          under(at.left, true);
          under(at.right, true);
          return;
        }
        const read = conditionOf(at);
        guards.push({ condition: read.condition, negated: read.negated !== !whenTrue });
      };
      // `if (!cond) return …;` above, in the same block: everything after it runs only under `cond`.
      // Found by review — the commonest way to write a debug-only render, and it was reported.
      if (ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseClause(at) || ts.isDefaultClause(at)) {
        for (const earlier of at.statements) {
          if (earlier === child) break;
          if (ts.isIfStatement(earlier) && earlier.elseStatement === undefined && exits(earlier.thenStatement))
            under(earlier.expression, false);
        }
      }
      if (ts.isIfStatement(at) && child !== at.expression) under(at.expression, child === at.thenStatement);
      else if (ts.isConditionalExpression(at) && child !== at.condition) under(at.condition, child === at.whenTrue);
      else if (ts.isBinaryExpression(at) && child === at.right) {
        if (at.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) under(at.left, true);
        if (at.operatorToken.kind === ts.SyntaxKind.BarBarToken) under(at.left, false);
      }
    }
    return guards;
  }

  /**
   * `this.nav.params("/users/:id")` — a claim about which route this component is standing on.
   *
   * Judged after the walk, in `walk`; collected here because only the class walk knows which member
   * holds a navigator. The receiver is followed to the member's own `this.use(X)` and `X` is
   * identified through `knownAs`, the router's existing identity mechanism — an alias is a
   * different binding with the same letters, and a rule that matches letters reports the fix.
   *
   * **The bare call is skipped on purpose.** `params()` names no pattern, so it claims no route and
   * `assertPattern` is never reached: that is the documented door for a component written against
   * no one route, and reporting it would report the answer.
   *
   * A pattern that is not a literal is skipped too — the claim is then a runtime value, and what it
   * names cannot be quoted back to the reader.
   */
  function collectParamsRead(node: ts.Node, cls: ts.ClassDeclaration, self: ComponentNode): void {
    if (!ts.isCallExpression(node)) return;
    const access = node.expression;
    if (!ts.isPropertyAccessExpression(access) || access.name.text !== "params") return;

    const pattern = literalStringOf(node.arguments[0]);
    const member = navigatorMemberOf(access.expression, cls);
    if (member === undefined) return;

    if (pattern === undefined) {
      const claimed = keysClaimedAt(node);
      if (claimed !== undefined) {
        keyedReads.push({
          owner: self,
          component: self.name,
          member,
          how: claimed.how,
          keys: claimed.keys,
          ...positionOf(node),
        });
      }
      return;
    }

    paramReads.push({
      owner: self,
      component: self.name,
      member,
      pattern,
      ...positionOf(node),
    });
  }

  /**
   * The keys an argument-less `params()` claims are always there, read off the syntax.
   *
   * Three spellings, and each one names a key AT the call: a type argument, a destructuring of the
   * result, a property taken from it. Nothing here asks the compiler for a type — a type LITERAL's
   * members are text, which is all this needs, and a named interface is not followed (see below).
   *
   * **What counts as a claim, and what does not.** `{ teamId?: string }` and `const { teamId = "" }`
   * are questions: their author has written down that the key may be absent, which is the honest way
   * to read params under routes that disagree. A rest element names nothing. And a read taken off a
   * VARIABLE later — `const p = params(); p.teamId` — is not judged at all: that is the escape the
   * router's own message points at, and it stays open on purpose.
   *
   * **Two limits, named rather than hidden.** A type argument that is a NAME (`params<TeamParams>()`)
   * says nothing here; resolving it to a declaration and reading its members is possible and is left
   * for the day somebody wants it. And a key built from an expression (`params()[key]`) is unknowable
   * by definition.
   */
  function keysClaimedAt(node: ts.CallExpression): { how: UnsuppliedKeyIssue["how"]; keys: string[] } | undefined {
    /**
     * A type argument DECIDES, including when it decides nothing.
     *
     * Measured on the first version, which fell through to the spellings below when the argument
     * held no required key: `params<{ userId?: string }>().userId` and `params<TeamParams>().userId`
     * were both reported as `property` reads. The first overrode the author's own `?` and the second
     * overrode the limit two paragraphs up. Whoever writes a type argument has said what the keys
     * are, and the property they then read is that type's business, not a second claim.
     */
    const argument = node.typeArguments?.[0];
    if (argument !== undefined) {
      if (!ts.isTypeLiteralNode(argument)) return undefined;
      const keys = argument.members
        .filter((member): member is ts.PropertySignature => ts.isPropertySignature(member))
        .filter((member) => member.questionToken === undefined)
        .map((member) => (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) ? member.name.text : ""))
        .filter((name) => name !== "");
      return keys.length > 0 ? { how: "type", keys } : undefined;
    }

    const parent = node.parent;
    if (parent !== undefined && ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)) {
      const keys = parent.name.elements
        .filter((element) => element.dotDotDotToken === undefined && element.initializer === undefined)
        .map((element) => {
          const named = element.propertyName ?? element.name;
          return ts.isIdentifier(named) || ts.isStringLiteral(named) ? named.text : "";
        })
        .filter((name) => name !== "");
      if (keys.length > 0) return { how: "destructured", keys };
    }

    if (parent !== undefined && ts.isPropertyAccessExpression(parent) && parent.expression === node) {
      // A member every object has is not a claim about a param. `params().hasOwnProperty("teamId")`
      // is the ordinary way to ask whether a key is there AT ALL, and reporting it as a claim on a
      // key called `hasOwnProperty` turns a careful read into a fault — measured, on a fixture that
      // keeps the case.
      if (OBJECT_MEMBERS.has(parent.name.text)) return undefined;
      return { how: "property", keys: [parent.name.text] };
    }

    return undefined;
  }

  /**
   * The member name behind the receiver of a `.params(…)` call, when it holds a navigator.
   *
   * `this.nav` is the ordinary spelling. `const n = this.nav` one line up is the other one people
   * write, and reading only the first went silent on it — the same shape of miss as reading only a
   * literal pattern, so both are followed the same one hop and no further.
   */
  function navigatorMemberOf(receiver: ts.Expression, cls: ts.ClassDeclaration, hop = 0): string | undefined {
    if (ts.isPropertyAccessExpression(receiver) && receiver.expression.kind === ts.SyntaxKind.ThisKeyword) {
      return holdsANavigator(cls, receiver.name.text) ? receiver.name.text : undefined;
    }
    /**
     * Bounded, and it is not a precaution. `const a = b; const b = a;` in one body is a ring, and
     * this walked it until the stack gave out — measured, `RangeError: Maximum call stack size
     * exceeded`, with the CLI dying rather than reporting anything at all. TypeScript refuses that
     * pair, but this package does not typecheck by design and runs over projects whose types are
     * loose or absent, so "tsc would have caught it" is not a guard this may lean on.
     *
     * A bound rather than a seen-set because the answer is one hop deep in every real spelling:
     * `const n = this.nav`. Anything further is a shape nobody writes.
     */
    if (!ts.isIdentifier(receiver) || hop >= 4) return undefined;

    const declaration = resolve(receiver)?.declarations?.[0];
    if (declaration === undefined || !ts.isVariableDeclaration(declaration)) return undefined;
    if (!ts.isVariableDeclarationList(declaration.parent)) return undefined;
    if ((declaration.parent.flags & ts.NodeFlags.Const) === 0) return undefined;

    const written = declaration.initializer;
    return written === undefined ? undefined : navigatorMemberOf(written, cls, hop + 1);
  }

  /** Whether `this.<member>` was initialised with `this.use(Navigator)`, whatever it was imported as. */
  function holdsANavigator(cls: ts.ClassDeclaration, member: string): boolean {
    for (const one of cls.members) {
      if (!ts.isPropertyDeclaration(one)) continue;
      if (!ts.isIdentifier(one.name) || one.name.text !== member) continue;
      const call = one.initializer;
      if (call === undefined || !ts.isCallExpression(call) || !isThisUse(call)) continue;
      const named = call.arguments[0];
      return named !== undefined && knownAs(named).has("Navigator");
    }
    return false;
  }

  /**
   * Every name a binding is known by, from the one written HERE back to the one its source gave it.
   *
   * The router's members are matched by name — deliberately, and it is the only thing that can be
   * matched: a kit is a SHAPE, not a package. `kit-source` builds its own `createRouter` returning
   * `{ RouteOutlet: Outlet }`, `vendor-kit` publishes one, and `@acme/kit` in the fixtures is
   * nobody's `@ramonda/router`. A module test would refuse all three, which is why
   * `importedFromCore` is not the helper for this question.
   *
   * But a NAME as written is not a name: `const { RouteOutlet: Outlet } = createRouter(routes)` and
   * `import { RouteOutlet as Outlet } from "@ramonda/router"` are both ordinary, and both used to
   * make the tag invisible — measured, the table then looked handed to nothing and its whole
   * section of pages was reported unreachable. The role name lives at the SOURCE, in the import
   * specifier's `propertyName` or the binding element's, so that is what is read.
   *
   * Bounded, and the bound is past anything written on purpose: a chain that renames in a ring
   * would otherwise not end.
   *
   * Asked of every TAG, and that is the whole cost of this: `apps/docs`, 155 components, 1.29 s
   * before and 1.36 s after. Skipping the lowercase host tags — most of the tags on that site —
   * was tried and measured at 1.36 s, unchanged, so it is not here: the symbol lookups the checker
   * memoises are not what the seventy milliseconds are.
   */
  function knownAs(id: ts.Node, hops = 0): Set<string> {
    const names = new Set<string>();
    if (!ts.isIdentifier(id) || hops > 20) return names;
    names.add(id.text);

    for (const declaration of resolveLocal(id)?.declarations ?? []) {
      // `import { RouteOutlet as Outlet }` and `const { RouteOutlet: Outlet } = kit` — the same
      // fact, written two ways, and in both the source's name is the one before the rename.
      if (ts.isImportSpecifier(declaration) && declaration.propertyName) names.add(declaration.propertyName.text);
      if (ts.isBindingElement(declaration) && declaration.propertyName && ts.isIdentifier(declaration.propertyName))
        names.add(declaration.propertyName.text);
      // `const Outlet = RouteOutlet` — a plain rebinding, and the only one that needs a second hop.
      if (ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isIdentifier(declaration.initializer))
        for (const name of knownAs(declaration.initializer, hops + 1)) names.add(name);
    }

    // The end of the alias chain, which is where a re-export lands: `export { RouteOutlet } from …`
    // in an app's own `ui` module hands on the router's own binding under whatever name it likes.
    for (const declaration of resolve(id)?.declarations ?? []) {
      const named = (declaration as { name?: ts.Node }).name;
      if (named !== undefined && ts.isIdentifier(named)) names.add(named.text);
    }
    return names;
  }

  /** `createRoutes(...)`, whatever the file called it. */
  function callsRouteFactory(call: ts.CallExpression): boolean {
    const callee = ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;
    return knownAs(callee).has("createRoutes");
  }

  /**
   * The route table an expression hands over, however many names it passes through.
   *
   * `routes={routes}` was the only shape read, and it is not the only shape written: a table held
   * on a field (`<RouteOutlet routes={this.table} />`), one taken through a local a line up, and
   * one reached off a config object all resolved to a binding that is not itself a
   * `createRoutes(…)`, so the outlet named nothing. The table was then reported handed to no
   * outlet at all and every page in it reported dead — a checker reporting correct code, on the
   * arrangement a routed app is most likely to have.
   *
   * A declaration is followed to its INITIALISER, which is one walk that answers all of them: a
   * `const`, a class field, and a property of an object literal are the same hop three times. What
   * it does not do is guess — a value with no initialiser here, or one built by a call, comes back
   * `undefined`, and `undefined` means "not knowable", never "no table".
   */
  function routeTableAt(expression: ts.Expression, seen = new Set<ts.Node>()): ts.Symbol | undefined {
    if (seen.has(expression) || seen.size > 20) return undefined;
    seen.add(expression);

    if (ts.isParenthesizedExpression(expression)) return routeTableAt(expression.expression, seen);
    // A cast says nothing about which table this is. `routes={table as RouteConfig}` is the shape a
    // kit's own typing produces, and stopping at it lost the table.
    if (ts.isAsExpression(expression) || ts.isNonNullExpression(expression))
      return routeTableAt(expression.expression, seen);

    if (!ts.isIdentifier(expression) && !ts.isPropertyAccessExpression(expression)) return undefined;
    const symbol = resolve(expression);
    if (symbol === undefined) return undefined;
    if (routeTables.has(symbol)) return symbol;

    for (const declaration of symbol.declarations ?? []) {
      const initializer = (declaration as { initializer?: ts.Expression }).initializer;
      if (initializer === undefined) continue;
      const found = routeTableAt(initializer, seen);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** `routes` as written on the tag, or as an object spread onto it hands it over. */
  function routesGivenTo(opening: ts.JsxSelfClosingElement | ts.JsxOpeningElement): ts.Symbol | undefined {
    for (const attr of opening.attributes.properties) {
      if (ts.isJsxAttribute(attr) && attr.name.getText() === "routes") {
        const value = attr.initializer;
        if (!value || !ts.isJsxExpression(value) || !value.expression) continue;
        const found = routeTableAt(value.expression);
        if (found !== undefined) return found;
        continue;
      }
      if (!ts.isJsxSpreadAttribute(attr)) continue;
      const spread = objectSpreadOnto(attr.expression);
      if (spread === undefined) {
        // Unreadable, and that is recorded rather than ignored: this tag may be handing over the
        // very table something else is about to be reported for.
        unreadOutlet.found = true;
        continue;
      }
      for (const property of spread.properties) {
        if (property.name?.getText() !== "routes") continue;
        // `{ routes }` and `{ routes: table }` are the same fact. The shorthand is the one an
        // author actually writes, and reading only the long form left it unread.
        const held = ts.isPropertyAssignment(property)
          ? property.initializer
          : ts.isShorthandPropertyAssignment(property)
            ? property.name
            : undefined;
        const found = held === undefined ? undefined : routeTableAt(held);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  }

  /** The object literal a spread carries, when it is written down somewhere this can reach. */
  function objectSpreadOnto(expression: ts.Expression): ts.ObjectLiteralExpression | undefined {
    if (ts.isObjectLiteralExpression(expression)) return expression;
    if (!ts.isIdentifier(expression) && !ts.isPropertyAccessExpression(expression)) return undefined;
    for (const declaration of resolve(expression)?.declarations ?? []) {
      const initializer = (declaration as { initializer?: ts.Expression }).initializer;
      if (initializer !== undefined && ts.isObjectLiteralExpression(initializer)) return initializer;
    }
    return undefined;
  }

  function routeViewsOf(opening: ts.JsxSelfClosingElement | ts.JsxOpeningElement): {
    table?: ts.Symbol;
    views: Reference[];
  } {
    if (!knownAs(opening.tagName).has("RouteOutlet")) return { views: [] };
    const symbol = routesGivenTo(opening);
    const views = symbol ? routeTables.get(symbol) : undefined;
    if (!views || !symbol) return { views: [] };
    return {
      table: symbol,
      views: views.map((view) => ({
        target: componentAt(view.node),
        site: view.node,
        ...(view.route === undefined ? {} : { route: view.route }),
      })),
    };
  }

  return {
    collectRouteTable,
    callsRouteFactory,
    routeTables,
    collectParamsRead,
    collectRouteLink,
    routeViewsOf,
    mountedTables,
    unreadOutlet,
    tablesTakenAsParts,
    paramReads,
    conditionalRoutes,
    routeLinks,
    keyedReads,
  };
}
