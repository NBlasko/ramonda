/**
 * Proves, before the app is ever opened, that every context consumer has a matching provider
 * ABOVE it — on every path the source can be read to produce.
 *
 * Why static and not only the runtime diagnostic: the runtime one (RMD003) can only speak when a
 * branch actually renders. A consumer behind a condition nobody exercised, or inside a chunk
 * nobody loaded, ships with the fault undetected. The commonest way to get there is a reorder —
 * the provider moves, the consumer stays where it was, and the page still renders because the
 * context quietly falls back to its default.
 *
 * **It only reports what it can prove.** Anything it cannot resolve — a component chosen from a
 * variable, a registry, a prop — makes it go quiet for that path rather than guess. That is what
 * makes it safe to fail a build on: a report here is a real broken path, never a maybe.
 */
import { moduleBoundaries, moduleMap } from "./modules";
import { moduleWeight } from "./moduleWeight";
import { dirname, relative, sep } from "node:path";
import { toAuthorEdits } from "./authorEdits";
import ts from "typescript";
import { packageRootOf } from "./fragment";
import { installedPackages } from "./installed";
import type { GraphEdge } from "./graph";
import { positionOf } from "./syntax";
import { SERVER_ENTRIES } from "./rules/first-render";
import { stablePropsOf } from "./rules/fresh-object-in-props";
import {
  activate,
  applyClass,
  applyElement,
  applyModule,
  applyProject,
  applyTree,
  CLASS_RULES,
  ELEMENT_RULES,
  emptyFindings,
  idTableFor,
  MODULE_RULES,
  PROJECT_RULES,
  rootsIn,
  TREE_RULES,
} from "./rules";
import {
  type AnalyzeResult,
  type AnnotatedSite,
  type ComponentNode,
  type ContextFact,
  type UnresolvedIssue,
} from "./analyze/types";
import { createProgram, samePath } from "./analyze/program";
import { baseExpression, componentKind, insideAnExport } from "./analyze/classes";
import { bindingName, calleeName, flagOf, isKitDestructure, labelOf } from "./analyze/shapes";
import { symbolReader } from "./analyze/symbols";
import { splicer } from "./analyze/splice";
import { placesIn } from "./analyze/places";
import { directiveReader, staleIgnoresIn } from "./analyze/directives";
import { referenceReader } from "./analyze/references";
import { slotReader } from "./analyze/slots";
import { edgeWriter } from "./analyze/edges";
import { routeReader } from "./analyze/routes";
import { helperReader } from "./analyze/helpers";
import { bodyReader } from "./analyze/bodies";
import { resolverFor } from "./analyze/resolver";
import { arrangementJudge } from "./analyze/judge";
import { providedNowhere } from "./analyze/providedNowhere";
import { libraryGraph } from "./analyze/libraryGraph";
export type {
  ContextIssue,
  UnresolvedIssue,
  StaleIgnore,
  AnnotatedSite,
  UnreachableIssue,
  UnreachableRouteIssue,
  LinkToConditionalRouteIssue,
  UnsuppliedKeyIssue,
  ParamsOffRouteIssue,
  SecondProviderIssue,
  RenderCycleIssue,
  ClassAsChildIssue,
  AnalyzeResult,
} from "./analyze/types";
export { createProgram } from "./analyze/program";
export { arrangementsVisitedSoFar } from "./analyze/judge";

/**
 * Every issue shape, re-exported wholesale.
 *
 * This was a list of every name, typed out twice in this file — once to import and once to send on —
 * and neither copy did anything but pass a type through. What they DID do was collide: a rule added
 * on one branch and a rule added on another meet here, in a sorted list, every single time. Two
 * merges have now been spent hand-resolving lists that held no decision, and one of them auto-merged
 * into duplicate keys with no marker to show for it.
 *
 * `export type *` says the same thing and cannot go stale. What a rule must still be added to is the
 * registry in `./rules` — one list, and a real one: the ids in it are what `Findings` is keyed by,
 * so it cannot be discovered at runtime without losing the literal types this package is built on.
 */
export type * from "./rules";

/**
 * A test, as the PROJECT sees it — the path is relative to the directory holding the tsconfig.
 *
 * Relative and not absolute, because a project can live inside another project's test tree: this
 * package's own fixtures sit under `src/__tests__/fixtures/`, and each is analysed through its own
 * tsconfig, where nothing is a test.
 *
 * A graph describes what a project SHIPS. A test's `bootstrap` is not the app's root — measured,
 * `@ramonda/form` came out as an app because its tests mount one — and a class written to be
 * checked is not a component the package publishes: with tests in, core's fragment carried
 * `LazyThing` from a fixture directory, and query counted 109 components against a real 12.
 */
export const isTest = (relativePath: string): boolean =>
  /(^|\/)(__tests__|tests?)\//.test(relativePath) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(relativePath);

/** What a caller may hand `analyzeProject` besides the tsconfig. */
export interface AnalyzeOptions {
  /**
   * Files by absolute path, read from here instead of the disk — a new file is added to the project,
   * an existing one is replaced. Nothing is written.
   *
   * For a tool that asks about code BEFORE it is saved: the MCP server's `check_code`, where an
   * agent checks what it is about to write. Measured before it was built: a helper planted in a file
   * no disk holds is reported at its line, by the same rules, in the same run as the project.
   */
  files?: Readonly<Record<string, string>>;
  /**
   * Also weigh each module — `DESIGN-module-weight.md`. It costs a full type check, which a plain run
   * does not do, so it is asked for: `ramonda-check --modules`.
   */
  weigh?: boolean;
}

export function analyzeProject(tsconfigPath: string, options: AnalyzeOptions = {}): AnalyzeResult {
  const { program, notes } = createProgram(tsconfigPath, options.files);
  const result = analyzeProgram(program, notes);
  const given = new Map(Object.entries(options.files ?? {}).map(([path, text]) => [samePath(path), text]));
  toAuthorEdits(result.findings, program, (file) => given.get(samePath(file)) ?? ts.sys.readFile(file));
  if (options.weigh !== true) return result;
  // Weighed on a program of its own, built as the project's type check builds it — the rules' program
  // is narrowed, and a share of it is a share of a different check.
  const own = createProgram(tsconfigPath, options.files, "weight").program;
  return { ...result, modules: moduleWeight(own, moduleMap(own)) };
}

/**
 * The same analysis, over a program the caller already has.
 *
 * `analyzeProject` reads a tsconfig and builds one. A caller that has built its own cannot use it,
 * and building a second is not a detail: the program IS the cost of a run — the rules themselves
 * are close to free — so a tool with N programs would pay for 2N.
 *
 * Written for `scripts/check-examples.mjs`, which builds ONE PROGRAM PER PREAMBLE SET (24 of them)
 * because every ambient declaration lands in the same global scope and a single program would make
 * the sections collide. Handing those programs here costs nothing beyond the rules, and keeps the
 * checker looking at exactly what the type-check looked at, which a re-derived tsconfig could not
 * promise.
 *
 * `notes` are the things a run wants to say about the program it was given — a graph fragment that
 * was refused, a package whose declarations could not be read. A caller that built its own program
 * has none to hand over, so it defaults to empty.
 */
export function analyzeProgram(
  program: ts.Program,
  notes: string[] = [],
  options: Pick<AnalyzeOptions, "weigh"> = {},
): AnalyzeResult {
  const moduleLayout = moduleMap(program);
  // FIRST, before any rule asks the checker for a type: a type once created is not created again, and
  // measured after the rules a module's count lost 98% of its work (`DESIGN-module-weight.md`).
  const weights = options.weigh === true ? moduleWeight(program, moduleLayout) : undefined;
  const checker = program.getTypeChecker();

  const { resolve, resolveLocal, resolveStep, bindingSymbol } = symbolReader({ checker });

  /** Whether this program renders on a server — set where the imports are read, below. */
  const serverRendering = { found: false };
  /** The graphs of the packages this program is built on. */
  const packages = installedPackages(notes);

  /** Symbol id → the context it belongs to, and which half of the pair it is. */
  const providerSymbols = new Map<ts.Symbol, ContextFact>();
  const consumerSymbols = new Map<ts.Symbol, ContextFact>();
  const contexts = new Map<string, ContextFact>();

  /** Every component and hook class, by the symbol of its declaration — see `ComponentNode.id`. */
  const components = new Map<ts.Symbol, ComponentNode>();
  /** The same, by the class itself: what a walk over the source meets. */
  const nodeOfClass = new Map<ts.ClassDeclaration, ComponentNode>();
  /** `const { Link } = createRouter(routes)` sites, resolved once the classes are all in. */
  const kitDestructures: ts.VariableDeclaration[] = [];
  /** What every rule found, one list per rule id. See `Findings`. */
  const findings = emptyFindings();
  const unresolved: UnresolvedIssue[] = [];
  const annotated: AnnotatedSite[] = [];
  /**
   * Functions that return JSX, written outside any component class.
   *
   * `function Row(item) { return <li><Cell /></li> }` mounts `Cell` wherever it is called, and
   * nothing attributed those tags to anything before: JSX outside a component class was read only
   * inside a route table or a `bootstrap` argument, and everything else was invisible rather than
   * a hole. Kept out of `components`, because a helper is not one and the printed count says so.
   */
  const helpers = new Map<ts.Symbol, ComponentNode>();
  /** One node per `<RouteOutlet routes={…}>` site, so two outlets do not merge their views. */
  const outletSites = new Map<string, ComponentNode>();
  /** Every edge as it is found, including the ones that resolve to nothing. */
  const edges: GraphEdge[] = [];

  const { readsOfInstalled, splicedComponent, splicedFor, splicedNodes } = splicer({
    packages,
    notes,
    contexts,
    edges,
    components,
    helpers,
    outletSites,
  });

  /**
   * Where the project is rooted, asked of the PROGRAM rather than of a path.
   *
   * A program built from a tsconfig carries its path in `configFilePath`, which is what
   * `analyzeProject` produces. One built by hand — `ts.createProgram(files, options)` — has none,
   * and its current directory is the honest answer: nothing else about it says where the project
   * begins. Only used to shorten paths in a report, so the fallback costs a longer path and nothing
   * else.
   */
  const configPath = program.getCompilerOptions().configFilePath;
  const projectRoot = typeof configPath === "string" ? dirname(configPath) : program.getCurrentDirectory();

  const { whereOf, idFor, pathOf, owner } = placesIn({ projectRoot });

  const { readDirective, directiveAt, silenced, usedDirectives } = directiveReader({ unresolved, annotated, program });

  const {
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
  } = referenceReader({ checker, resolve, components, splicedComponent, pathOf, program });

  const { slotFromParameter, slotsOf, slotPathOf } = slotReader({ resolve });

  const { edge, unresolvedEdge, mount } = edgeWriter({
    edges,
    whereOf,
    slotFromParameter,
    readDirective,
    directiveAt,
    unresolved,
    annotated,
  });

  const {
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
  } = routeReader({ checker, resolve, resolveLocal, componentAt });

  const { collectHelper, helperBodies, collectCall, helperAt, readElsewhere } = helperReader({
    resolve,
    helpers,
    mount,
    checker,
    idFor,
    callsRouteFactory,
    routeTables,
  });

  const {
    readClassBody,
    collectRoot,
    walkJsx,
    collectFactory,
    resolveHookContexts,
    roots,
    rootMounts,
    outletSiteNodes,
    rootNodes,
  } = bodyReader({
    pathOf,
    whereOf,
    componentAt,
    edge,
    resolve,
    helpers,
    unresolvedEdge,
    whyUnresolved,
    namesAnElement,
    mount,
    initializerBehind,
    registryComponents,
    outletSites,
    components,
    providerSymbols,
    consumerSymbols,
    splicedFor,
    splicedComponent,
    slotFromParameter,
    collectCall,
    collectParamsRead,
    collectRouteLink,
    routeViewsOf,
    mountedTables,
    readElsewhere,
    namedWhereAnElementWasMeant,
    helperAt,
    bindingsIn,
    slotPathOf,
    edges,
    readDirective,
    lazyTargets,
    whyLazyUnresolved,
    splicedNodes,
    notes,
  });

  const sources = program
    .getSourceFiles()
    .filter(
      (f) =>
        !f.isDeclarationFile &&
        !f.fileName.includes("node_modules") &&
        !isTest(relative(projectRoot, f.fileName).split(sep).join("/")),
    );

  const { resolver, markup } = resolverFor({
    program,
    checker,
    resolve,
    resolveLocal,
    resolveStep,
    serverRendering,
    sources,
    packages,
    readsOfInstalled,
    splicedComponent,
  });

  /**
   * Which Ramonda packages this project imports at all, read once from the source.
   *
   * A rule declaring `needs` is dropped from the run unless its package is in here. That was one
   * boolean — `usesRouter` — written for the one rule that had the question, and the reason it is
   * a set now is that the question is not special: a rule about a form, a query or a lens will ask
   * the same thing, and each would otherwise arrive with its own scan and its own `if`.
   *
   * **An IMPORT and not a mounted component,** because a kit hides the mount: an app imports
   * `@ramonda/router` in one file, builds `Navigator` and `Link` there, and every component sees
   * those instead. A subpath counts as the package — `@ramonda/router/server` means the router is
   * present just as plainly.
   */
  const imported = new Set<string>();

  /**
   * Whether anything in this project renders on a server — a fact some rules are only true under.
   *
   * Read from the same import statements and by the same argument as `imported`: an IMPORT, not a
   * mounted anything. The four names are core's server-side entries plus `hydrateRoot`, which is
   * the client half of the same story — a project that hydrates was rendered on a server by
   * definition, whatever it imports to do it.
   *
   * A browser-only project is not a project where these rules are quietly skipped; it is a project
   * where they are not asked. `@state` holding a `Map` is perfectly correct with no blob to cross,
   * so a rule about it has no premise there at all — the same stance `needs` takes about a rule
   * whose package is absent.
   */
  let rendersOnServer = false;
  // Hung on the holder the resolver reads — see its note: a `let` closed over 370 lines above its
  // declaration works only while nothing asks before this line. Found by review.
  serverRendering.found = false;

  for (const file of sources) {
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const specifier = statement.moduleSpecifier.text;
      if (!specifier.startsWith("@ramonda/")) continue;
      const [scope, name] = specifier.split("/");
      imported.add(`${scope}/${name}`);

      // `@ramonda/server` exists for one purpose, so importing it is the answer on its own.
      if (`${scope}/${name}` === "@ramonda/server") rendersOnServer = serverRendering.found = true;

      const clause = statement.importClause?.namedBindings;
      if (clause !== undefined && ts.isNamedImports(clause)) {
        for (const element of clause.elements) {
          if (SERVER_ENTRIES.has((element.propertyName ?? element.name).text))
            rendersOnServer = serverRendering.found = true;
        }
      }
    }
  }

  /**
   * `@ramonda/build` is imported by `vite.config.ts` and nothing else, and a tsconfig leaves that file
   * out — so no import says the build plugin is there. The project's own `package.json` does, and
   * that is the fact `unexposed-env-read` stands on: a Ramonda app on plain Vite still exposes `VITE_*`.
   * Found by review of a bug list: the rule said it could not ask this, so it called itself a warning
   * after every rule had become an error.
   */
  if (typeof configPath === "string") {
    const root = packageRootOf(configPath);
    const raw = root === undefined ? undefined : ts.sys.readFile(`${root}/package.json`);
    try {
      const pkg = raw === undefined ? {} : (JSON.parse(raw) as Record<string, unknown>);
      const declares = ["dependencies", "devDependencies", "peerDependencies"].some(
        (field) => typeof pkg[field] === "object" && pkg[field] !== null && "@ramonda/build" in (pkg[field] as object),
      );
      if (declares) imported.add("@ramonda/build");
    } catch {
      // A package.json that does not parse says nothing about the build; the import set stands.
    }
  }

  /**
   * The per-class rules this project runs.
   *
   * Filtered once rather than per class: `needs` is a fact about the project, and asking it 68
   * times for one component would be the same answer 68 times. `exempt` is per class and is applied
   * by `applyClass` — see the note on it.
   */
  const rules = activate(CLASS_RULES, imported, rendersOnServer);

  /**
   * The per-ELEMENT rules, run from the same pass as the per-file ones.
   *
   * Every JSX element in the project, host tags and components alike — the rules themselves decide
   * which tag they are about, and a component tag answers `undefined` to that question. Walking
   * from the file rather than from a component is deliberate: markup written in a plain helper
   * function is markup all the same, and an accessibility fault does not become acceptable for
   * having been written outside a class.
   */
  const elementRules = activate(ELEMENT_RULES, imported, rendersOnServer);

  const readElements = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node))
      applyElement(elementRules, node, findings, resolver, silenced);
    ts.forEachChild(node, readElements);
  };

  /**
   * The per-FILE rules, and one pass over the sources to run them.
   *
   * Their own loop rather than a line inside one of the passes below: those walk looking for
   * classes and roots, and a question about what a module imports has no class to hang off. One
   * pass over the files is also the cheapest shape — a rule sees each file once, however many
   * components are in it.
   */
  const moduleRules = activate(MODULE_RULES, imported, rendersOnServer);

  /**
   * The per-RENDER rules, from the same pass again.
   *
   * A render is one top-level JSX tree in the source, so the subjects are found by walking the file
   * and stopping at the first markup on each path — everything below a root belongs to that root.
   * From the FILE rather than from a class, for the same reason the element rules do: markup
   * written in a plain helper function is markup all the same.
   */
  const treeRules = activate(TREE_RULES, imported, rendersOnServer);

  /**
   * The per-PROJECT rules — the fifth subject, and the only one that needs the whole source set
   * read before any of it can be answered.
   *
   * The table is built here, ahead of the loop below, because the question these rules ask is about
   * ABSENCE: "nothing anywhere carries this id". That cannot be answered from a file that has not
   * been opened, so the collecting and the asking are two passes rather than one. Every other
   * family answers from the subject in front of it and needs no such thing.
   *
   * Built only when a rule would read it — the walk is one pass over every file, and a project
   * whose rules are all gated off should not pay for it.
   */
  const projectRules = activate(PROJECT_RULES, imported, rendersOnServer);
  if (projectRules.length > 0) applyProject(projectRules, idTableFor(sources, resolver), findings, silenced);

  for (const file of sources) {
    if (elementRules.length > 0) readElements(file);
    if (treeRules.length > 0)
      for (const root of rootsIn(file)) applyTree(treeRules, root, findings, resolver, silenced);

    applyModule(moduleRules, file, { resolve: resolver, resolveLocal, resolveStep }, findings, silenced);
  }

  // ── Pass 1: the context pairs, the route tables, and every component class by symbol ────────
  for (const file of sources) {
    ts.forEachChild(file, function visit(node) {
      collectContextPair(node);
      if (isKitDestructure(node)) kitDestructures.push(node);
      collectRouteTable(node);
      collectClass(node);
      ts.forEachChild(node, visit);
    });
  }

  // After every class is known: a kit's key names a component, and `componentAt` has to be able to
  // find it. Resolving during the walk would answer only for the classes collected so far.
  for (const node of kitDestructures) resolveKitDestructure(node);

  // ── Pass 1.5: functions that return JSX, which are edges nothing owned before ────────────────
  for (const file of sources) {
    let insideComponent = 0;
    ts.forEachChild(file, function visit(node) {
      const entering = ts.isClassDeclaration(node) && componentKind(node, checker) !== undefined;
      if (entering) insideComponent += 1;
      collectHelper(node, insideComponent > 0);
      ts.forEachChild(node, visit);
      if (entering) insideComponent -= 1;
    });
  }

  // ── Pass 2: what each component provides, consumes and renders ──────────────────────────────
  for (const file of sources) {
    ts.forEachChild(file, function visit(node) {
      if (ts.isClassDeclaration(node) && node.name) {
        const symbol = checker.getSymbolAtLocation(node.name);
        const self = symbol && components.get(symbol);
        if (self) {
          readClassBody(node, self);
          applyClass(rules, node, { self, resolve: resolver, resolveLocal, resolveStep }, findings, silenced);
        }
      }
      collectRoot(node);
      ts.forEachChild(node, visit);
    });
  }

  // ── Pass 2.5: what each helper renders, and who calls it ────────────────────────────────────
  for (const helper of helpers.values()) {
    const declaration = helperBodies.get(helper);
    if (!declaration) continue;
    /**
     * The body ITSELF, not its children.
     *
     * `const header = () => <Legend />` stores the element as the body, and iterating its children
     * reaches the tag name and the attributes but never the element — so the helper came out with
     * no edges at all, and no hole either. A block body falls through to `forEachChild` inside
     * `walkJsx` and is unaffected.
     */
    walkJsx(declaration, helper, helper);
    (function visit(node: ts.Node) {
      collectCall(node, helper);
      // The factory too: a helper may mount everything it mounts without writing one tag.
      collectFactory(node, helper);
      if (node !== declaration && helperAt(node) !== undefined) return;
      ts.forEachChild(node, visit);
    })(declaration);
  }

  /**
   * The three non-composition checks were tried over test files too, and it was WRONG.
   *
   * The reviewer's point stands on its face — a function literal in a class field is a fault
   * wherever it is written, and `main` reported them in tests. Measured, though: restoring it fails
   * `@ramonda/core`'s own build on `class Bad { fn = () => … }` and `Widget.handler`, both written
   * to be bad because they are what their test is ABOUT. A gate that fails on a fixture written to
   * fail is one people switch off, which is the argument this package's README opens with.
   *
   * So the exclusion stays for all four checks, and the cost is written down rather than hidden:
   * a real fault written in a test file is not reported.
   */

  resolveHookContexts();

  const { judge, hasOwnRoot, reached, pathTo } = arrangementJudge({
    components,
    helpers,
    unreadOutlet,
    routeTables,
    tablesTakenAsParts,
    mountedTables,
    paramReads,
    conditionalRoutes,
    routeLinks,
    keyedReads,
    owner,
    projectRoot,
    rootMounts,
    contexts,
    outletSiteNodes,
  });
  const verdicts = judge();
  verdicts.issues.push(
    ...providedNowhere({
      reached,
      written: [...components.values(), ...helpers.values()],
      pathTo,
      contexts,
      edges,
      packages,
      program,
      sources,
      projectRoot,
    }),
  );
  // Last: every report has asked for its directive by now, the graph's unresolved tags included.
  // Judged over the same files every rule is: a test may import whatever it needs to render. Before
  // the stale ignores, and through the same silencer a rule uses: an ignore on a boundary report was
  // once never asked for, so it silenced nothing and was then listed as silencing nothing.
  const judged = new Set(sources.map((source) => source.fileName));
  const boundaries = moduleBoundaries(moduleLayout, (file) => judged.has(file), silenced);
  const staleIgnores = sources.flatMap((source) => staleIgnoresIn(source, usedDirectives));

  const graph = libraryGraph({
    resolver,
    nodeOfClass,
    whereOf,
    pathOf,
    packages,
    sources,
    checker,
    splicedNodes,
    components,
    contexts,
    helpers,
    outletSites,
    rootNodes,
    owner,
    projectRoot,
    hasOwnRoot,
    markup,
    edges,
  });

  return {
    ...verdicts,
    findings,
    unresolved,
    annotated,
    staleIgnores,
    ...boundaries,
    ...(weights === undefined ? {} : { modules: weights }),
    classesAsChildren,
    counts: {
      components: components.size,
      contexts: contexts.size,
      roots: roots.size,
    },
    graph,
    notes,
  };

  /**
   * `const { Router, RouteOutlet, Link } = createRouter(routes)` — a kit of components handed back by
   * a factory, destructured once and used as tags everywhere after.
   *
   * `@ramonda/router` handed its components back this way until it took a registered table instead,
   * and a library may still ship a factory of that shape (`vendor-kit`). Every tag written from one
   * used to be a hole. A hole is an ERROR here, so a scaffolded routed project
   * could not build at all — and nothing BELOW an unresolved tag is judged, so most of the app went
   * unexamined with it.
   *
   * **Nothing is guessed**, and the two branches are the two ways a factory can be in front of you.
   *
   * INSTALLED — the factory is declared in a `.d.ts` and its package ships a fragment. `componentAt`
   * already answers a direct import that way, by taking the symbol's name to the fragment; the same
   * two facts sit one step apart here, the callee being the package's and the key being its name.
   * It has to read the fragment rather than the factory's return type, because the type is where the
   * answer stops being there: `@ramonda/router` publishes `Router: typeof Router` but
   * `Link: ComponentClassKind<TypedLinkProps<…>>`, the latter having gone through `as unknown as`.
   *
   * FROM SOURCE — the factory is in this program, so there is no fragment and no need for one: the
   * `return { … }` is right there, and a key names a class exactly as a tag does. This is not the
   * rarer half. It is how this repository builds its own apps, which is why the first version passed
   * every fixture and still failed the docs site.
   */
  function resolveKitDestructure(node: ts.VariableDeclaration): void {
    const initializer = node.initializer as ts.CallExpression;
    const name = node.name as ts.ObjectBindingPattern;

    const callee = initializer.expression;
    const factory = ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee) ? resolve(callee) : undefined;
    if (!factory) return;

    const spliced = splicedFor(factory);
    const literal = spliced ? undefined : returnedObject(factory.declarations?.[0]);
    if (!spliced && !literal) return;

    for (const element of name.elements) {
      if (!ts.isIdentifier(element.name)) continue;
      // `const { Link: Anchor } = …` — the KEY is what the package named, the local name is the
      // caller's business, and it is the key that has to match.
      const key = element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName : element.name;

      // Exported or not. A kit's members are routinely NOT exported — that is the point of handing
      // them back through a factory rather than the entry — so the exported-only rule the first
      // version had was wrong for the one shape this exists to resolve. What keeps it honest is that
      // the FACTORY is the package's own, and the key is the package's own name for what it handed over.
      const member = spliced
        ? (spliced.components.get(key.text) ?? spliced.internals.get(key.text))
        : memberNamed(literal as ts.ObjectLiteralExpression, key.text);
      if (!member) continue;

      const local = checker.getSymbolAtLocation(element.name);
      if (local) components.set(local, member);
    }
  }

  /** `const [Theme, ThemeConsumer] = createContext({...}, { label: "Theme" })` */
  function collectContextPair(node: ts.Node): void {
    if (!ts.isVariableDeclaration(node) || !node.initializer) return;
    if (!ts.isCallExpression(node.initializer)) return;
    if (calleeName(node.initializer) !== "createContext") return;
    if (!ts.isArrayBindingPattern(node.name)) return;

    const pos = positionOf(node);
    const label = labelOf(node.initializer) ?? bindingName(node.name, 1) ?? bindingName(node.name, 0) ?? "context";
    const providerName = bindingName(node.name, 0);
    /**
     * ONE identity, and it is the graph's.
     *
     * It used to be `<absolute file>:<line>` internally and a graph id in the artifact. A spliced
     * fragment can only speak the graph id, so a package's `consumes` naming a context declared
     * outside it could never meet the local `provides` that satisfies it — the app failed the
     * build against correct code. Named after the PROVIDER binding, because that is what an app
     * mounts and what a message tells you to mount.
     */
    const id = idFor(pos.file, providerName ?? label);
    const fact: ContextFact = {
      id,
      graphId: id,
      at: whereOf(node),
      provider: providerName,
      consumer: bindingName(node.name, 1),
      label,
      optional: flagOf(node.initializer, "optional"),
      single: flagOf(node.initializer, "single"),
    };
    contexts.set(id, fact);

    const [providerEl, consumerEl] = node.name.elements;
    const provider = bindingSymbol(providerEl);
    const consumer = bindingSymbol(consumerEl);
    if (provider) providerSymbols.set(provider, fact);
    if (consumer) consumerSymbols.set(consumer, fact);
  }

  function collectClass(node: ts.Node): void {
    if (!ts.isClassDeclaration(node) || !node.name) return;
    const kind = componentKind(node, checker);
    if (!kind) {
      /**
       * A heritage clause that is a CALL — `class Panel extends withTheme(Component)`.
       *
       * Answering it needs a TYPE, and this resolver is on symbols, so the class is not a
       * component here. Dropping it in silence made the omission invisible: it rendered nothing,
       * consumed nothing and was reachable from nothing, so no rule could notice. Said out loud
       * instead, which is what the design asks for.
       */
      const base = baseExpression(node);
      if (base && ts.isCallExpression(base)) {
        const at = positionOf(node);
        notes.push(
          `${pathOf(at.file)}:${at.line}:${at.column} — \`${node.name.text}\` extends a call, which needs a type to follow, so it is not in the graph`,
        );
      }
      return;
    }
    const symbol = checker.getSymbolAtLocation(node.name);
    if (!symbol || components.has(symbol)) return;
    const pos = positionOf(node);
    const made: ComponentNode = {
      id: idFor(pos.file, node.name.text),
      kind,
      name: node.name.text,
      file: pos.file,
      line: pos.line,
      column: pos.column,
      provides: new Set(),
      consumes: new Map(),
      mounts: [],
      slotHoles: [],
      slots: slotsOf(node),
      stableProps: [...stablePropsOf(node.name, resolver)],
      exported: (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0 || insideAnExport(node),
      uses: new Set(),
      opaque: false,
      usesChildren: node.getText().includes("children"),
    };
    components.set(symbol, made);
    nodeOfClass.set(node, made);
  }
}
