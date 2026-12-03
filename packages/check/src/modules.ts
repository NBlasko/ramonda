import { dirname, join, relative, sep } from "node:path";
import ts from "typescript";

/**
 * Where a file is, for the module boundaries (`DESIGN-module-boundaries.md`).
 *
 * - `module` — under `src/modules/<name>/`: PUBLIC in the module's own folder, private in a subfolder.
 * - `loose` — directly in `src/modules/`, in no module's folder.
 * - `app` — anywhere else in `src/`.
 * - `outside` — not in `src/` at all: a generated `css-system`, a script. Anything may import it.
 */
export type Place =
  | { kind: "module"; name: string; public: boolean }
  | { kind: "loose" }
  | { kind: "app" }
  | { kind: "outside" };

/** One file reaching another, and how it was spelled. */
export interface ImportEdge {
  from: string;
  to: string;
  /**
   * `import` (and `import … = require(…)`), `import type` (a type is an import too — the design
   * decided it), `export … from`, `import()`.
   */
  spelling: "import" | "type" | "export" | "dynamic";
  line: number;
  column: number;
}

export interface ModuleMap {
  /** On only where `src/modules/` exists: an app opts in by creating the folder. */
  enabled: boolean;
  /** The project: the folder of the program's `tsconfig`. */
  root: string;
  placeOf(file: string): Place;
  /** Every import between this project's own files, resolved the way TypeScript resolves it. */
  edges: ImportEdge[];
  /** This project's own files — a file that imports nothing is still somewhere. */
  files: string[];
}

/**
 * The module map of a program — one reader every boundary report asks, so no two of them can answer
 * "which module is this file in" differently.
 *
 * The project is the folder of the program's `tsconfig`. Imports are RESOLVED, not read as text: a
 * path alias from `tsconfig` reaches the same file a relative path does, and a package — anything in
 * `node_modules`, any declaration file, anything outside the project — is not an edge, because no
 * boundary is about it.
 */
export function moduleMap(program: ts.Program): ModuleMap {
  const options = program.getCompilerOptions();
  const configFile = options.configFilePath;
  const root = typeof configFile === "string" ? dirname(configFile) : program.getCurrentDirectory();
  const src = join(root, "src");
  const modules = join(src, "modules");
  const enabled = ts.sys.directoryExists(modules);

  const placeOf = (file: string): Place => {
    const inSrc = relative(src, file);
    if (inSrc.startsWith("..") || inSrc === file) return { kind: "outside" };
    const inModules = relative(modules, file);
    if (inModules.startsWith("..")) return { kind: "app" };
    const parts = inModules.split(sep).join("/").split("/");
    if (parts.length === 1) return { kind: "loose" };
    return { kind: "module", name: parts[0], public: parts.length === 2 };
  };

  const edges: ImportEdge[] = [];
  const files: string[] = [];
  if (!enabled) return { enabled, root, placeOf, edges, files };

  const cache = ts.createModuleResolutionCache(root, (name) => name, options);
  const ours = (file: string) =>
    !file.includes(`${sep}node_modules${sep}`) &&
    !file.includes("/node_modules/") &&
    !file.endsWith(".d.ts") &&
    !relative(root, file).startsWith("..");

  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || !ours(source.fileName)) continue;
    files.push(source.fileName);
    const add = (specifier: ts.Node, spelling: ImportEdge["spelling"]) => {
      if (!ts.isStringLiteralLike(specifier)) return;
      const resolved = ts.resolveModuleName(specifier.text, source.fileName, options, ts.sys, cache).resolvedModule;
      if (resolved === undefined || resolved.isExternalLibraryImport || !ours(resolved.resolvedFileName)) return;
      const { line, character } = source.getLineAndCharacterOfPosition(specifier.getStart(source));
      edges.push({
        from: source.fileName,
        to: resolved.resolvedFileName,
        spelling,
        line: line + 1,
        column: character + 1,
      });
    };
    ts.forEachChild(source, function visit(node) {
      if (ts.isImportDeclaration(node)) {
        add(node.moduleSpecifier, node.importClause?.isTypeOnly ? "type" : "import");
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        // `import x = require("…")` — older, still TypeScript, and an import like any other.
        add(node.moduleReference.expression, node.isTypeOnly ? "type" : "import");
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
        add(node.moduleSpecifier, "export");
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (node.arguments[0] !== undefined) add(node.arguments[0], "dynamic");
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
        add(node.argument.literal, "type");
      }
      ts.forEachChild(node, visit);
    });
  }
  edges.sort((a, b) => (a.from === b.from ? a.line - b.line : a.from < b.from ? -1 : 1));
  return { enabled, root, placeOf, edges, files };
}

/** An import of a file in another module's subfolder. */
export interface PrivateFileImport {
  /** The module whose private file it is. */
  module: string;
  to: string;
  file: string;
  line: number;
  column: number;
}

/** A module importing a file of the app. */
export interface ModuleImportingTheApp {
  module: string;
  to: string;
  file: string;
  line: number;
  column: number;
}

/** Modules that import each other, named in full — the first name again at the end. */
export interface ModuleCycle {
  cycle: string[];
  /** Where the cycle's first import is written: the first module's import of the second. */
  file: string;
  line: number;
  column: number;
}

/** A file directly in `src/modules/`, in no module's folder. */
export interface LooseModuleFile {
  file: string;
  line: number;
  column: number;
}

export interface ModuleBoundaries {
  privateFileImports: PrivateFileImport[];
  modulesImportingTheApp: ModuleImportingTheApp[];
  moduleCycles: ModuleCycle[];
  looseModuleFiles: LooseModuleFile[];
}

/** Where a report is written, which is where its `ramonda-check-ignore` goes. */
interface At {
  file: string;
  line: number;
  column: number;
}

/**
 * Asks whether a `ramonda-check-ignore` on the report's line silences it — the analyzer's own
 * silencer, so the reason is recorded and the directive counts as used, as it is for every rule.
 */
export type BoundarySilencer = (id: string, at: At) => boolean;

/**
 * The four reports of `DESIGN-module-boundaries.md`, from the map. `judged` says which files are
 * judged at all — the analyzer's own sources, so a test may import whatever it needs to render.
 *
 * An app moving to modules starts with faults, and an ignore is for a fault being fixed, so each
 * report asks `silenced` first. A cycle is not one line: its ignore goes on the import that is
 * GOING, wherever that is in the cycle. Each module-to-module import inside a group that reaches
 * itself asks once; the ones silenced leave the graph, and whatever cycle the rest still holds is
 * reported, at an import that stays. An ignore on an import in no cycle is never asked, so it is
 * listed as silencing nothing.
 */
export function moduleBoundaries(
  map: ModuleMap,
  judged: (file: string) => boolean,
  silenced: BoundarySilencer = () => false,
): ModuleBoundaries {
  const found: ModuleBoundaries = {
    privateFileImports: [],
    modulesImportingTheApp: [],
    moduleCycles: [],
    looseModuleFiles: [],
  };
  if (!map.enabled) return found;

  /** Every import from one module to another, judged files only. */
  const crossing: { from: string; to: string; edge: ImportEdge }[] = [];
  for (const edge of map.edges) {
    if (!judged(edge.from)) continue;
    const from = map.placeOf(edge.from);
    const to = map.placeOf(edge.to);
    const at = { file: edge.from, line: edge.line, column: edge.column };
    if (
      to.kind === "module" &&
      !to.public &&
      !(from.kind === "module" && from.name === to.name) &&
      !silenced("private-file-of-another-module", at)
    ) {
      found.privateFileImports.push({ module: to.name, to: edge.to, ...at });
    }
    if (from.kind === "module" && to.kind === "app" && !silenced("module-imports-the-app", at)) {
      found.modulesImportingTheApp.push({ module: from.name, to: edge.to, ...at });
    }
    if (from.kind === "module" && to.kind === "module" && from.name !== to.name) {
      crossing.push({ from: from.name, to: to.name, edge });
    }
  }

  found.looseModuleFiles = [...new Set(map.files)]
    .filter((file) => judged(file) && map.placeOf(file).kind === "loose")
    .sort()
    .map((file) => ({ file, line: 1, column: 1 }))
    .filter((at) => !silenced("file-in-no-module", at));

  // Only an import inside a group that reaches itself can be the one a cycle loses — so only those
  // ask, and an ignore anywhere else stays unasked, which is what makes it stale.
  const groupOf = new Map<string, number>();
  stronglyConnected(graphOf(crossing)).forEach((members, group) => {
    for (const member of members) groupOf.set(member, group);
  });
  const staying = crossing.filter(
    ({ from, to, edge }) =>
      groupOf.get(from) === undefined ||
      groupOf.get(from) !== groupOf.get(to) ||
      !silenced("modules-in-a-cycle", { file: edge.from, line: edge.line, column: edge.column }),
  );

  const between = graphOf(staying);
  for (const members of stronglyConnected(between)) {
    const cycle = cycleThrough(members, between);
    const first = between.get(cycle[0])?.get(cycle[1]);
    if (first === undefined) continue;
    found.moduleCycles.push({ cycle, file: first.from, line: first.line, column: first.column });
  }
  found.moduleCycles.sort((a, b) => (a.cycle.join() < b.cycle.join() ? -1 : 1));
  return found;
}

/** module → module → the first import that makes the edge, for the cycle's location. */
function graphOf(crossing: readonly { from: string; to: string; edge: ImportEdge }[]) {
  const between = new Map<string, Map<string, ImportEdge>>();
  for (const { from, to, edge } of crossing) {
    const out = between.get(from) ?? new Map<string, ImportEdge>();
    if (!out.has(to)) out.set(to, edge);
    between.set(from, out);
  }
  return between;
}

/** The groups of modules that reach each other — Tarjan's, each group of more than one. */
function stronglyConnected(between: Map<string, Map<string, ImportEdge>>): string[][] {
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const groups: string[][] = [];
  const nodes = [...new Set([...between.keys(), ...[...between.values()].flatMap((out) => [...out.keys()])])].sort();
  const visit = (node: string): void => {
    index.set(node, counter);
    low.set(node, counter);
    counter++;
    stack.push(node);
    onStack.add(node);
    for (const next of [...(between.get(node)?.keys() ?? [])].sort()) {
      if (!index.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) ?? 0, index.get(next) ?? 0));
      }
    }
    if (low.get(node) === index.get(node)) {
      const group: string[] = [];
      let member: string | undefined;
      do {
        member = stack.pop();
        if (member === undefined) break;
        onStack.delete(member);
        group.push(member);
      } while (member !== node);
      if (group.length > 1) groups.push(group.sort());
    }
  };
  for (const node of nodes) if (!index.has(node)) visit(node);
  return groups;
}

/** One concrete cycle through a group, from its first name back to it — the path a reader can follow. */
function cycleThrough(members: string[], between: Map<string, Map<string, ImportEdge>>): string[] {
  const inGroup = new Set(members);
  const start = members[0];
  const path = [start];
  const seen = new Set([start]);
  const walk = (node: string): boolean => {
    for (const next of [...(between.get(node)?.keys() ?? [])].sort()) {
      if (!inGroup.has(next)) continue;
      if (next === start) {
        path.push(start);
        return true;
      }
      if (seen.has(next)) continue;
      seen.add(next);
      path.push(next);
      if (walk(next)) return true;
      path.pop();
    }
    return false;
  };
  walk(start);
  return path;
}
