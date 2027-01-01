import { dirname } from "node:path";
import ts from "typescript";
import { packageOf, packageRootOf } from "../fragment";
import type { ComponentGraph, GraphEdge } from "../graph";
import { declaredName, externals, type InstalledPackages, installedNear, packageIn } from "../installed";
import { splitWhere } from "./shapes";
import type { ComponentNode, ContextFact, ContextIssue } from "./types";

/**
 * A package's context that a component reads through the package's hook, when the app never names a thing that
 * publishes it: a `Query` with no `QueryClientProvider` anywhere.
 *
 * Asked of the names and not of the tree. Where a provider stands in the tree depends on what every wrapper does
 * with what it is handed, and five reviews each found another shape of correct code reported. To mount a
 * provider an app has to write its name, whatever the shape, or install another package that does it. A provider
 * that is named and stands in the wrong place is left to the page's own error.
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
  let named: ReadonlySet<string> | undefined;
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
      named ??= namesIn(sources);
      const given = givenOut(name, sources, program.getTypeChecker());
      const publishers = publishersOf(fact, graph, filesUnder(program, own[0]), given);
      answer = publishers !== undefined && ![...publishers].some((one) => named?.has(one));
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

/**
 * What an app can write to reach a provider of this context, of all the package gives out: what publishes it, what
 * mounts or uses that, and what extends it, which a graph does not say. What the package could not say of itself
 * counts too: a component with a tag its own run could not follow, and a function or an object, whose body is not
 * installed. `undefined` when it has a hook of that kind, which may be used by anything.
 */
function publishersOf(
  fact: ContextFact,
  graph: ComponentGraph,
  files: readonly ts.SourceFile[],
  given: readonly GivenOut[],
): Set<string> | undefined {
  if (graph.nodes.some((node) => node.opaque)) return undefined;
  const classes = files.flatMap((file) => file.statements.filter(ts.isClassDeclaration));
  const ids = new Set([fact.id]);
  for (const edge of graph.edges) if (edge.kind === "unresolved" && edge.via !== "slot") ids.add(edge.from);
  const names = new Set<string>();
  const known = new Set<string>();
  for (let before = -1; before !== ids.size + names.size; ) {
    before = ids.size + names.size;
    for (const edge of graph.edges) {
      if (edge.to !== undefined && edge.kind !== "consumes" && ids.has(edge.to)) ids.add(edge.from);
    }
    for (const node of graph.nodes) {
      if (node.kind === "context") continue;
      const called = [node.name, ...(node.givenAs ?? [])].filter((name) => name !== undefined);
      for (const name of called) known.add(name);
      if (!ids.has(node.id) && !called.some((name) => names.has(name))) continue;
      ids.add(node.id);
      for (const name of called) names.add(name);
    }
    for (const declared of classes) {
      const base = declared.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword);
      if (declared.name && base?.types.some((type) => names.has(type.expression.getText())))
        names.add(declared.name.text);
    }
  }
  return new Set(
    given
      .filter(({ declared, isRead }) => names.has(declared) || (!isRead && !known.has(declared)))
      .map(({ written }) => written),
  );
}

/** One export of a package, by what an app writes for it and by what it is called where it is declared. */
interface GivenOut {
  written: string;
  declared: string;
  /** A class, which the graph has if it is a component or a hook, or a plain value. */
  isRead: boolean;
}

/** What the modules of a package that these files import give out. */
function givenOut(name: string, sources: readonly ts.SourceFile[], checker: ts.TypeChecker): GivenOut[] {
  const modules = new Map<ts.Symbol, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && (node.text === name || node.text.startsWith(`${name}/`))) {
      const module = checker.getSymbolAtLocation(node);
      if (module) modules.set(module, node.text);
    }
    ts.forEachChild(node, visit);
  };
  for (const file of sources) visit(file);

  return [...modules].flatMap(([module, from]) =>
    checker.getExportsOfModule(module).flatMap((exported) => {
      const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      if (!(symbol.flags & (ts.SymbolFlags.Value | ts.SymbolFlags.Alias))) return [];
      const written = exported.name === "default" ? defaultOf(from) : exported.name;
      const plain =
        ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.ESSymbolLike;
      const isRead =
        (symbol.flags & ts.SymbolFlags.Class) !== 0 || (checker.getTypeOfSymbol(symbol).flags & plain) !== 0;
      return [{ written, declared: declaredName(symbol), isRead }];
    }),
  );
}

/** An app calls a default import what it likes, so it is noted by where it comes from. */
const defaultOf = (module: string): string => `default of ${module}`;

function filesUnder(program: ts.Program, root: string): ts.SourceFile[] {
  return program.getSourceFiles().filter((file) => packageRootOf(file.fileName) === root);
}

/** Every name an app writes, and every string, since `<AsyncLoad namedExport="…">` names a class in one. */
function namesIn(sources: readonly ts.SourceFile[]): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) names.add(node.text);
    if (ts.isImportDeclaration(node) && node.importClause?.name && ts.isStringLiteral(node.moduleSpecifier)) {
      names.add(defaultOf(node.moduleSpecifier.text));
    }
    ts.forEachChild(node, visit);
  };
  for (const file of sources) visit(file);
  return names;
}
