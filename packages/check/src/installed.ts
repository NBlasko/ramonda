import { dirname } from "node:path";
import ts from "typescript";
import { type LoadedFragment, loadFragment, packageRootOf } from "./fragment";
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
  /** What an app's name for a component or a hook leads to, when an installed package declared it. */
  named(symbol: ts.Symbol): Installed | undefined;
  /** The node a graph of the package at `from` names, in that package or in one it uses. */
  withId(id: string, from: string): Installed | undefined;
}

export function installedPackages(notes: string[]): InstalledPackages {
  const read = new Map<string, LoadedFragment | undefined>();

  const at = (root: string): LoadedFragment | undefined => {
    if (read.has(root)) return read.get(root);
    const { fragment, refused } = loadFragment(root, nameOf(root) ?? root);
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
      const known = at(root)?.graph.nodes.filter((node) => isMounted(node) && node.name === symbol.name) ?? [];
      const exported = known.filter((node) => node.exported === true);
      // Two of one name cannot be told apart, and a wrong answer is worse than none.
      const [node, another] = exported.length > 0 ? exported : known;
      return node === undefined || another !== undefined ? undefined : { node, root };
    },
    withId(id, from) {
      const own = nameOf(from);
      const name = packageIn(id);
      const root = own === name ? from : installedNear(name, from);
      const node = root === undefined ? undefined : at(root)?.graph.nodes.find((one) => one.id === id);
      return root === undefined || node === undefined ? undefined : { node, root };
    },
  };
}

function isMounted(node: GraphNode): boolean {
  return node.kind === "component" || node.kind === "hook";
}

function nameOf(root: string): string | undefined {
  try {
    return (JSON.parse(ts.sys.readFile(`${root}/package.json`) ?? "{}") as { name?: string }).name;
  } catch {
    return undefined;
  }
}

/** `@acme/ui/src/Grid.tsx#Grid` is `@acme/ui`'s. */
function packageIn(id: string): string {
  return id
    .split("/")
    .slice(0, id.startsWith("@") ? 2 : 1)
    .join("/");
}

/** Where a package installed at `from` finds another, the way a module is looked for. */
function installedNear(name: string, from: string): string | undefined {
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
 * it: one that ships no graph, or one written before the graph carried this.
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
    if (seen.has(next.node.id)) continue;
    seen.add(next.node.id);
    const { node, root, through } = next;
    if (node.firstRender === undefined) {
      unjudged.add(packageIn(node.id));
      continue;
    }
    for (const read of node.firstRender.reads ?? []) reads.push({ ...read, through });
    for (const id of node.firstRender.builds ?? []) {
      const built = withId(id, root);
      if (built === undefined) unjudged.add(packageIn(id));
      else queue.push({ ...built, through: [...through, built.node.name ?? id] });
    }
  }
  return { reads, unjudged };
}
