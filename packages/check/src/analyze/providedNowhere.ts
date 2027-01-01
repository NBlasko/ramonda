import { dirname } from "node:path";
import ts from "typescript";
import { packageOf, packageRootOf } from "../fragment";
import type { ComponentGraph, GraphEdge } from "../graph";
import { externals, type InstalledPackages, installedNear, packageIn } from "../installed";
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
      const publishers = publishersOf(fact, graph, filesUnder(program, own[0]));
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
 * The names in a package that lead to a provider of this context, whatever the way: what publishes it, what
 * mounts or uses that, and what extends it, which a graph does not say. What the package could not say of itself
 * counts too: a component with a tag its own run could not follow, and a function or an object it gives out, whose
 * body is not installed. `undefined` when it has a hook of that kind, which may be used by anything.
 */
function publishersOf(
  fact: ContextFact,
  graph: ComponentGraph,
  files: readonly ts.SourceFile[],
): Set<string> | undefined {
  if (graph.nodes.some((node) => node.opaque)) return undefined;
  const classes = files.flatMap((file) => file.statements.filter(ts.isClassDeclaration));
  // `export { QueryClientProvider as ClientProvider }`
  const renamed = files
    .flatMap((file) => file.statements.filter(ts.isExportDeclaration))
    .flatMap(({ exportClause }) => (exportClause && ts.isNamedExports(exportClause) ? [...exportClause.elements] : []));
  const ids = new Set([fact.id]);
  for (const edge of graph.edges) if (edge.kind === "unresolved" && edge.via !== "slot") ids.add(edge.from);
  const names = new Set(files.flatMap((file) => file.statements.flatMap(unreadIn)));
  if (fact.provider !== undefined) names.add(fact.provider);
  for (let before = -1; before !== ids.size + names.size; ) {
    before = ids.size + names.size;
    for (const edge of graph.edges) {
      if (edge.to !== undefined && edge.kind !== "consumes" && ids.has(edge.to)) ids.add(edge.from);
    }
    for (const node of graph.nodes) {
      if (node.kind === "context" || !(ids.has(node.id) || (node.name !== undefined && names.has(node.name)))) continue;
      ids.add(node.id);
      for (const name of [node.name, ...(node.givenAs ?? [])]) if (name !== undefined) names.add(name);
    }
    for (const { propertyName, name } of renamed)
      if (propertyName && names.has(propertyName.text)) names.add(name.text);
    for (const declared of classes) {
      const base = declared.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword);
      if (declared.name && base?.types.some((type) => names.has(type.expression.getText())))
        names.add(declared.name.text);
    }
  }
  return names;
}

/** The functions and constants a statement of a `.d.ts` declares, but for those that give a plain value. */
function unreadIn(statement: ts.Statement): string[] {
  const declared = ts.isFunctionDeclaration(statement)
    ? [statement]
    : ts.isVariableStatement(statement)
      ? statement.declarationList.declarations
      : [];
  return declared.flatMap(({ name, type }) =>
    name && ts.isIdentifier(name) && !/^(string|number|boolean|void)$/.test(type?.getText() ?? "") ? [name.text] : [],
  );
}

function filesUnder(program: ts.Program, root: string): ts.SourceFile[] {
  return program.getSourceFiles().filter((file) => packageRootOf(file.fileName) === root);
}

/** Every name an app writes, and every string, since `<AsyncLoad namedExport="…">` names a class in one. */
function namesIn(sources: readonly ts.SourceFile[]): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) names.add(node.text);
    ts.forEachChild(node, visit);
  };
  for (const file of sources) visit(file);
  return names;
}
