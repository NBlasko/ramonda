import { dirname } from "node:path";
import ts from "typescript";
import { packageOf, packageRootOf } from "../fragment";
import type { ComponentGraph, GraphEdge } from "../graph";
import { declaredName, externals, type InstalledPackages, installedNear, packageIn } from "../installed";
import { splitWhere } from "./shapes";
import type { ComponentNode, ContextFact, ContextIssue } from "./types";

/**
 * A package's context that a component reads through the package's hook, when nothing the app takes from the
 * package can publish it: a `Query` with no `QueryClientProvider` anywhere.
 *
 * Asked of the imports and not of the tree. Where a provider stands in the tree depends on what every wrapper does
 * with what it is handed, and review after review found another shape of correct code reported. To mount a
 * package's provider an app has to import something of the package, or install another package that does. So it is
 * reported only when each import is known to hold no provider, and anything else is silence. A provider that is
 * there and in the wrong place is left to the page's own error.
 */
export function providedNowhere({
  reached,
  written,
  pathTo,
  contexts,
  edges,
  packages,
  program,
  sources,
  projectRoot,
}: {
  reached: ReadonlySet<ComponentNode>;
  /** Every component, hook and helper of the app, mounted or not. */
  written: readonly ComponentNode[];
  pathTo: ReadonlyMap<ComponentNode, string[]>;
  contexts: ReadonlyMap<string, ContextFact>;
  edges: readonly GraphEdge[];
  packages: InstalledPackages;
  program: ts.Program;
  sources: readonly ts.SourceFile[];
  projectRoot: string;
}): ContextIssue[] {
  const home = packageRootOf(`${projectRoot}/tsconfig.json`) ?? projectRoot;
  let taken: Taken | undefined;
  const answers = new Map<string, boolean>();

  // A hook or a tag that could not be followed may be any provider. A slot is the caller's, which is read there.
  const ids = new Set(written.map((node) => node.id));
  if (written.some((node) => node.opaque)) return [];
  if (edges.some((edge) => edge.kind === "unresolved" && edge.via !== "slot" && ids.has(edge.from))) return [];

  /** Whether the app has no way to publish this. */
  const isNowhere = (fact: ContextFact): boolean => {
    const known = answers.get(fact.id);
    if (known !== undefined) return known;
    const name = packageIn(fact.id);
    const roots = packageRoots(program, home);
    const own = [...roots].filter((root) => packageOf(root).name === name);
    const graph = own.length === 1 && own[0] !== home ? packages.at(own[0])?.graph : undefined;
    let answer = false;
    // Followed from the import, so it holds under any name: a default export has none of its own.
    if ([...written, ...reached].some((node) => node.provides.has(fact.id))) {
      answers.set(fact.id, false);
      return false;
    }
    if (graph !== undefined && ![...roots].some((root) => root !== home && externals(root).has(name))) {
      taken ??= takenIn(sources, program.getTypeChecker());
      answer = !mayPublish(fact, graph, own[0], taken, packages, program);
    }
    answers.set(fact.id, answer);
    return answer;
  };

  const issues: ContextIssue[] = [];
  for (const component of reached) {
    if (component.kind !== "component") continue;
    const told = new Set(component.consumes.keys());
    for (const used of component.uses) {
      for (const id of readBy(used)) {
        const fact = contexts.get(id);
        if (told.has(id) || fact === undefined || fact.optional || !isNowhere(fact)) continue;
        told.add(id);
        const at = edges.find((edge) => edge.from === component.id && edge.kind === "uses" && edge.to === used.id)?.at;
        const { line, column } = at === undefined ? component : splitWhere(at);
        issues.push({
          context: fact.label,
          consumer: component.name,
          file: component.file,
          line,
          column,
          path: pathTo.get(component) ?? [component.name],
        });
      }
    }
  }
  return issues;
}

/** Every context a hook reads, its own and those of the hooks it is built on. */
function readBy(hook: ComponentNode): Set<string> {
  const read = new Set<string>();
  const met = new Set([hook]);
  for (const one of met) {
    for (const id of one.consumes.keys()) read.add(id);
    for (const used of one.uses) met.add(used);
  }
  return read;
}

/** Where each package the program reads from is installed, and each that one of those depends on, however deep. */
function packageRoots(program: ts.Program, home: string): Set<string> {
  const roots = new Set([home]);
  const folders = new Set(program.getSourceFiles().map((file) => dirname(file.fileName)));
  for (const folder of folders) {
    const root = packageRootOf(`${folder}/index.ts`);
    if (root !== undefined) roots.add(root);
  }
  // A set grows while it is walked.
  for (const from of roots) {
    for (const installedAs of externals(from).values()) {
      const root = installedNear(installedAs, from);
      if (root !== undefined) roots.add(root);
    }
  }
  return roots;
}

/** What an app imports: each thing by what it is in the end, and the modules it takes whole. */
interface Taken {
  things: ReadonlySet<ts.Symbol>;
  whole: ReadonlySet<ts.Symbol>;
}

function takenIn(sources: readonly ts.SourceFile[], checker: ts.TypeChecker): Taken {
  const things = new Set<ts.Symbol>();
  const whole = new Set<ts.Symbol>();
  const take = (name: ts.Node): void => {
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol === undefined) return;
    const end = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    (end.flags & ts.SymbolFlags.Module ? whole : things).add(end);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportClause(node) && node.name) take(node.name);
    else if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node) || ts.isNamespaceImport(node)) take(node.name);
    // Passed on whole, by a file of the app that may itself be imported whole.
    else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      !(node.exportClause && ts.isNamedExports(node.exportClause))
    )
      take(node.moduleSpecifier);
    else if (ts.isExternalModuleReference(node)) take(node.expression);
    // `import("…")`: what is read from it is not followed.
    else if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      const module = checker.getSymbolAtLocation(node.arguments[0]);
      if (module) whole.add(module);
    }
    ts.forEachChild(node, visit);
  };
  for (const file of sources) visit(file);
  return { things, whole };
}

/** Whether something the app takes from the package at `root` may publish this context. */
function mayPublish(
  fact: ContextFact,
  graph: ComponentGraph,
  root: string,
  taken: Taken,
  packages: InstalledPackages,
  program: ts.Program,
): boolean {
  const checker = program.getTypeChecker();
  // A hook its own run could not read may be used by anything in it.
  if (graph.nodes.some((node) => node.opaque)) return true;

  // By the path, since a folder of the package may have a package.json of its own.
  const isInside = (file: ts.SourceFile | undefined): boolean =>
    file !== undefined &&
    file.fileName.startsWith(`${root}/`) &&
    !file.fileName.slice(root.length).includes("/node_modules/");
  const isThere = (symbol: ts.Symbol): boolean => isInside(symbol.declarations?.[0]?.getSourceFile());
  if ([...taken.whole].some(isThere)) return true;

  /** What a class extends, or nothing when that is the framework's own or the language's. */
  const baseOf = (declared: ts.ClassDeclaration): ts.Expression | undefined => {
    const clause = declared.heritageClauses?.find((one) => one.token === ts.SyntaxKind.ExtendsKeyword);
    const base = clause?.types[0]?.expression;
    const named = base && checker.getSymbolAtLocation(base);
    if (named === undefined) return base;
    const above = named.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(named) : named;
    const file = above.declarations?.[0]?.getSourceFile();
    if (file !== undefined && program.isSourceFileDefaultLibrary(file)) return undefined;
    return !isThere(above) && /^(Component|Hook)$/.test(declaredName(above)) ? undefined : base;
  };

  // What leads to a provider inside the package, and what has a tag that its own run could not follow.
  const leads = new Set([fact.id]);
  for (const edge of graph.edges) if (edge.kind === "unresolved" && edge.via !== "slot") leads.add(edge.from);
  // And what extends another class of its own: a graph does not say what a base class publishes.
  for (const file of program.getSourceFiles().filter(isInside)) {
    for (const declared of file.statements.filter(ts.isClassDeclaration)) {
      const symbol = declared.name && checker.getSymbolAtLocation(declared.name);
      if (symbol === undefined || baseOf(declared) === undefined) continue;
      for (const node of graph.nodes) if (node.name === declaredName(symbol)) leads.add(node.id);
    }
  }
  for (const id of leads) {
    for (const edge of graph.edges) if (edge.to === id && edge.kind !== "consumes") leads.add(edge.from);
  }

  /** Whether it is known what this is, and that it leads to no provider. */
  const isHarmless = (symbol: ts.Symbol): boolean => {
    if (!(symbol.flags & ts.SymbolFlags.Value)) return true;
    const node = packages.named(symbol)?.node;
    if (node !== undefined && graph.nodes.includes(node)) return !leads.has(node.id);
    const declared = symbol.declarations?.find(ts.isClassDeclaration);
    return declared === undefined ? isPlain(checker.getTypeOfSymbol(symbol)) : baseOf(declared) === undefined;
  };
  return [...taken.things].some((symbol) => isThere(symbol) && !isHarmless(symbol));
}

function isPlain(type: ts.Type): boolean {
  const { StringLike, NumberLike, BooleanLike, ESSymbolLike } = ts.TypeFlags;
  return (type.flags & (StringLike | NumberLike | BooleanLike | ESSymbolLike)) !== 0;
}
