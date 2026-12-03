import { relative, sep } from "node:path";
import type ts from "typescript";
import { isTest } from "./analyze";
import type { ModuleMap } from "./modules";

/** One module's weight — or the app's, under the name `(app)`. `DESIGN-module-weight.md`. */
export interface ModuleWeight {
  name: string;
  /** Its own files, private ones included; tests are not counted, as they are not judged. */
  files: number;
  lines: number;
  /** What the checker created while checking its files. */
  types: number;
  instantiations: number;
  /** Its share of the checker's work — types plus instantiations — in %. */
  check: number;
  /** How many modules it imports — the app's row too, which imports modules like any other row. */
  imports: number;
  /** How many other modules import it. Never the app, which is not a module. */
  importedBy: number;
}

/**
 * This TypeScript cannot be weighed with — its checker does not count. Its own class, so the command
 * line can tell it from a fault in itself and answer with 2, as for any project it cannot read.
 */
export class CannotWeigh extends Error {}

/** The app's row: everything in `src/` outside a module, a file in no module among it. */
export const APP = "(app)";

/**
 * Each module's weight, heaviest first by its share of the type check.
 *
 * The work is COUNTED, not timed: the types and instantiations the checker creates, which are the
 * same on every run and every machine. A type is created once, by whichever file needs it first, so
 * the order is fixed — what is outside `src/` first, counted for no one; then each module after every
 * module it imports; the app last; and a module's files by path. Each module then pays for itself
 * given what it builds on, as a package built after its dependencies would.
 *
 * **Call it on a program nothing has asked for types yet.** The rules ask as they go, and a type once
 * created is not created again: measured on a trial app, asking first took 98% of the work away.
 */
export function moduleWeight(program: ts.Program, map: ModuleMap): ModuleWeight[] {
  if (!map.enabled) return [];
  const counter = countsOf(program.getTypeChecker());
  const counted = (file: string) => !isTest(relative(map.root, file).split(sep).join("/"));
  const nameOf = (file: string): string | undefined => {
    const place = map.placeOf(file);
    if (place.kind === "module") return place.name;
    if (place.kind === "app" || place.kind === "loose") return APP;
    return undefined;
  };

  const filesOf = new Map<string, string[]>();
  const outside: string[] = [];
  for (const file of [...map.files].sort()) {
    if (!counted(file)) continue;
    const name = nameOf(file);
    if (name === undefined) outside.push(file);
    else filesOf.set(name, [...(filesOf.get(name) ?? []), file]);
  }

  const importsOf = new Map<string, Set<string>>();
  for (const edge of map.edges) {
    if (!counted(edge.from)) continue;
    const from = nameOf(edge.from);
    const to = nameOf(edge.to);
    // The app's row counts the modules it imports too; nothing counts the app as imported — it is not
    // a module, and a module importing it is `module-imports-the-app`.
    if (from === undefined || to === undefined || from === to || to === APP) continue;
    importsOf.set(from, (importsOf.get(from) ?? new Set()).add(to));
  }

  const order = [
    ...dependencyOrder(
      [...filesOf.keys()].filter((name) => name !== APP),
      importsOf,
    ),
  ];
  if (filesOf.has(APP)) order.push(APP);

  const check = (file: string) => {
    const source = program.getSourceFile(file);
    if (source !== undefined) program.getSemanticDiagnostics(source);
  };
  program.getGlobalDiagnostics();
  for (const file of outside) check(file);

  const rows: ModuleWeight[] = [];
  for (const name of order) {
    const files = filesOf.get(name) ?? [];
    const { types, instantiations } = counter();
    for (const file of files) check(file);
    rows.push({
      name,
      files: files.length,
      lines: files.reduce((sum, file) => sum + linesOf(program.getSourceFile(file)), 0),
      types: counter().types - types,
      instantiations: counter().instantiations - instantiations,
      check: 0,
      imports: importsOf.get(name)?.size ?? 0,
      importedBy: [...importsOf].filter(([from, to]) => from !== APP && to.has(name)).length,
    });
  }

  const total = rows.reduce((sum, row) => sum + row.types + row.instantiations, 0);
  for (const row of rows) row.check = total === 0 ? 0 : ((row.types + row.instantiations) / total) * 100;
  return rows.sort((a, b) => b.check - a.check || (a.name < b.name ? -1 : 1));
}

/**
 * The checker's own counters. TypeScript marks them internal, so its declarations leave them out —
 * they are what `tsc --extendedDiagnostics` prints, and they have been there for years, but a version
 * may rename them. Then this says so, rather than reading `undefined` and reporting every module as
 * free.
 */
function countsOf(checker: ts.TypeChecker): () => { types: number; instantiations: number } {
  const counting = checker as ts.TypeChecker & {
    getTypeCount?: () => number;
    getInstantiationCount?: () => number;
  };
  const { getTypeCount, getInstantiationCount } = counting;
  if (typeof getTypeCount !== "function" || typeof getInstantiationCount !== "function") {
    throw new CannotWeigh(
      "This TypeScript's checker does not count the types it creates (`getTypeCount`, " +
        "`getInstantiationCount`), so module weight cannot be measured with it.",
    );
  }
  return () => ({ types: getTypeCount.call(checker), instantiations: getInstantiationCount.call(checker) });
}

/** Lines as an editor numbers them: a file ending in a newline has no line after it. */
function linesOf(source: ts.SourceFile | undefined): number {
  if (source === undefined || source.text === "") return 0;
  return source.getLineStarts().length - (source.text.endsWith("\n") ? 1 : 0);
}

/**
 * Each module after every module it imports, and by name where nothing decides. A cycle fails the
 * run, but one may be ignored while it is fixed: its modules then go by name.
 */
function dependencyOrder(names: string[], importsOf: Map<string, Set<string>>): string[] {
  const left = new Set(names);
  const order: string[] = [];
  while (left.size > 0) {
    const ready = [...left].filter((name) => [...(importsOf.get(name) ?? [])].every((to) => !left.has(to))).sort();
    const next = ready[0] ?? [...left].sort()[0];
    order.push(next);
    left.delete(next);
  }
  return order;
}
