import { dirname } from "node:path";
import ts from "typescript";

/** Each file's package root, for as long as its program lives: `null` for a file in none. */
const roots = new WeakMap<ts.SourceFile, string | null>();

/** Whether a directory's `package.json` names a package. */
function namesAPackage(dir: string): boolean {
  const text = ts.sys.readFile(`${dir}/package.json`);
  if (text === undefined) return false;
  try {
    return typeof (JSON.parse(text) as { name?: unknown }).name === "string";
  } catch {
    return false;
  }
}

/**
 * The nearest directory at or above a file whose `package.json` has a `name`. One with none — `{ "type":
 * "module" }` in a folder of the app — says how that folder's files load, and they are still the app's.
 */
function rootOf(file: ts.SourceFile): string | null {
  let root = roots.get(file);
  if (root === undefined) {
    root = null;
    for (let dir = dirname(file.fileName); ; ) {
      if (namesAPackage(dir)) {
        root = dir;
        break;
      }
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    roots.set(file, root);
  }
  return root;
}

/**
 * Whether a declaration is another package's than the code that reaches it: a declaration file, a
 * dependency in `node_modules`, or a source file under another NAMED `package.json` — a workspace package a
 * project's `paths` maps to its source, as every app in this repository maps `@ramonda/core`.
 *
 * Installed, a package is a declaration file and nothing inside it is read. Mapped to its source, it
 * used to be read as the app's own code — its development branches included, and a report then named a
 * local inside the framework as where the app's value was built (bug list #26). The boundary is the
 * package, not how it was reached: by its name or by a relative path, it is read the same.
 */
export function inAnotherPackage(declaration: ts.Node, from: ts.Node): boolean {
  const there = declaration.getSourceFile();
  if (there.isDeclarationFile || there.fileName.includes("node_modules")) return true;
  return rootOf(there) !== rootOf(from.getSourceFile());
}
