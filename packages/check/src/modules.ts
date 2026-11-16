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
  /** `import`, `import type` (a type is an import too — the design decided it), `export … from`, `import()`. */
  spelling: "import" | "type" | "export" | "dynamic";
  line: number;
  column: number;
}

export interface ModuleMap {
  /** On only where `src/modules/` exists: an app opts in by creating the folder. */
  enabled: boolean;
  placeOf(file: string): Place;
  /** Every import between this project's own files, resolved the way TypeScript resolves it. */
  edges: ImportEdge[];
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
  if (!enabled) return { enabled, placeOf, edges };

  const cache = ts.createModuleResolutionCache(root, (name) => name, options);
  const ours = (file: string) =>
    !file.includes(`${sep}node_modules${sep}`) &&
    !file.includes("/node_modules/") &&
    !file.endsWith(".d.ts") &&
    !relative(root, file).startsWith("..");

  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || !ours(source.fileName)) continue;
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
  return { enabled, placeOf, edges };
}
