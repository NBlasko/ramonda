import { dirname } from "node:path";
import ts from "typescript";
import { type LoadedFragment, loadFragment, packageOf, packageRootOf } from "./fragment";
import type { GraphNode, SureRead } from "./graph";

/** A component or hook of an installed package, as the package's own graph describes it. */
export interface Installed {
  node: GraphNode;
  /** Where the package is installed, which is where the packages IT uses are looked for. */
  root: string;
}

/** The installed packages' graphs, each read once a run and refused in one note. */
export interface InstalledPackages {
  /** The graph of the package installed here, or `undefined` for one that ships none that can be trusted. */
  at(root: string): LoadedFragment | undefined;
  /**
   * What an app's name for a component or a hook leads to, when an installed package declared it. One the
   * package's graph does not have, or has twice, comes with no `firstRender`: nothing is known of it.
   */
  named(symbol: ts.Symbol): Installed | undefined;
  /** The node a graph of the package at `from` names, in that package or in one it uses. */
  withId(id: string, from: string): Installed | undefined;
}

export function installedPackages(notes: string[]): InstalledPackages {
  const read = new Map<string, LoadedFragment | undefined>();

  const at = (root: string): LoadedFragment | undefined => {
    if (read.has(root)) return read.get(root);
    const { fragment, refused } = loadFragment(root, packageOf(root).name);
    if (refused) notes.push(refused);
    read.set(root, fragment);
    return fragment;
  };

  return {
    at,
    named(symbol) {
      const file = symbol.declarations?.[0]?.getSourceFile();
      if (file === undefined || !(file.isDeclarationFile || file.fileName.includes("node_modules"))) return undefined;
      const root = packageRootOf(file.fileName);
      if (root === undefined) return undefined;
      // A constant may be anything made of a class, and share its name: `const Chart = clientOnly(ChartImpl)`. The
      // graph names the ones that are the class itself.
      if (!symbol.declarations?.some(ts.isClassDeclaration)) {
        // A member of an object it gives out may have the name of one, and be anything.
        if (!symbol.declarations?.some(isTopLevelVariable)) return undefined;
        const name = declaredName(symbol);
        const [node, another] = at(root)?.graph.nodes.filter((one) => one.givenAs?.includes(name)) ?? [];
        return node === undefined || another !== undefined ? undefined : { node, root };
      }
      const fragment = at(root);
      // With no graph, one installed as source can be read, and one the app only declares is the app's own.
      const isReadElsewhere = !file.isDeclarationFile || !file.fileName.includes("/node_modules/");
      if (fragment === undefined && isReadElsewhere) return undefined;
      const name = declaredName(symbol);
      const id = `${packageOf(root).name}/#${name}`;
      return { node: onlyOne(fragment, name) ?? { id, kind: "component", name, at: id }, root };
    },
    withId(id, from) {
      const name = packageIn(id);
      const root = packageOf(from).name === name ? from : installedNear(externals(from).get(name) ?? [], from);
      if (root === undefined) return undefined;
      const graph = at(root);
      // An id holds the file, and another version of the package may keep the class in another one.
      const node = graph?.graph.nodes.find((one) => one.id === id) ?? onlyOne(graph, id.slice(id.indexOf("#") + 1));
      return node === undefined ? undefined : { node, root };
    },
  };
}

/** A constant of the file itself, and not a member of something in it. */
export function isTopLevelVariable(declared: ts.Declaration): boolean {
  return ts.isVariableDeclaration(declared) && ts.isSourceFile(declared.parent.parent.parent);
}

/**
 * What a class is called where it is written. The symbol of an `export default class Chart` is `default`, and a
 * bundler of declarations writes `Chart$1` where the file has another `Chart`: one it imports, or a class of its
 * own, and then nothing says which of the two the graph's is.
 */
export function declaredName(symbol: ts.Symbol): string {
  const declared = symbol.declarations?.[0];
  const name =
    declared !== undefined && ts.isClassDeclaration(declared) && declared.name !== undefined
      ? declared.name.text
      : symbol.name;
  const file = declared?.getSourceFile();
  const plain = name.replace(/\$\d+$/, "");
  if (plain === name || file?.isDeclarationFile !== true) return name;
  return file.statements.some((one) => ts.isClassDeclaration(one) && one.name?.text === plain) ? name : plain;
}

/**
 * The component or hook of this name. Not where there are two: `exported` says that a file exports the class,
 * and not that the package does, so the marked one may be the one an app cannot reach.
 */
function onlyOne(fragment: LoadedFragment | undefined, name: string): GraphNode | undefined {
  const [node, another] = (fragment?.graph.nodes ?? []).filter(
    (one) => (one.kind === "component" || one.kind === "hook") && one.name === name,
  );
  return another === undefined ? node : undefined;
}

/**
 * The packages this one expects to find installed, each with the folders it is installed in: another name than
 * its own for `"inner-v1": "npm:@acme/inner@1"`. What it uses beside these, a bundler puts into its own files.
 */
export function externals(root: string): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, string[]>();
  let about: Record<string, unknown> = {};
  try {
    about = JSON.parse(ts.sys.readFile(`${root}/package.json`) ?? "{}") as Record<string, unknown>;
  } catch {
    // A malformed package.json names no dependency.
  }
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [folder, version] of Object.entries(about[field] ?? {})) {
      const alias = /^npm:(@?[^@]+)/.exec(String(version));
      const name = alias?.[1] ?? folder;
      const folders = found.get(name) ?? [];
      if (!folders.includes(folder)) found.set(name, [...folders, folder]);
    }
  }
  return found;
}

/** `@acme/ui/src/Grid.tsx#Grid` is `@acme/ui`'s. */
export function packageIn(id: string): string {
  return id
    .split("/")
    .slice(0, id.startsWith("@") ? 2 : 1)
    .join("/");
}

/** Where a package installed at `from` finds another, the way a module is looked for. Of two there is no telling. */
export function installedNear([name, another]: readonly string[], from: string): string | undefined {
  if (name === undefined || another !== undefined) return undefined;
  let dir = ts.sys.realpath?.(from) ?? from;
  for (;;) {
    const root = `${dir}/node_modules/${name}`;
    if (ts.sys.fileExists(`${root}/package.json`)) return ts.sys.realpath?.(root) ?? root;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** A read of the browser, and the components a first render goes through to it, outermost first. */
export interface ReachedRead extends SureRead {
  through: readonly string[];
}

/**
 * Every read of the browser the first render of this component surely makes, its own and those of what it
 * surely builds, in this package or another. `unjudged` names each package on the way that says nothing of
 * it: one that ships no graph, one written before the graph carried this, or one that does not have the
 * component.
 */
export function readsReached(
  start: Installed,
  withId: InstalledPackages["withId"],
): { reads: ReachedRead[]; unjudged: ReadonlySet<string> } {
  const reads: ReachedRead[] = [];
  const unjudged = new Set<string>();
  const seen = new Set<string>();
  const queue = [{ ...start, through: [start.node.name ?? start.node.id] }];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const { node, root, through } = next;
    // Two versions of one package have the same ids, and are two packages.
    const place = `${root} ${node.id}`;
    if (seen.has(place)) continue;
    seen.add(place);
    if (node.firstRender === undefined) {
      unjudged.add(packageIn(node.id));
      continue;
    }
    for (const name of node.firstRender.unjudged ?? []) unjudged.add(name);
    for (const read of node.firstRender.reads ?? []) reads.push({ ...read, through });
    for (const id of node.firstRender.builds ?? []) {
      const built = withId(id, root);
      if (built === undefined) unjudged.add(packageIn(id));
      else queue.push({ ...built, through: [...through, built.node.name ?? id] });
    }
  }
  return { reads, unjudged };
}
