import ts from "typescript";
import { packageRootOf } from "../fragment";

/** Each file's package root, for as long as its program lives: `null` for a file in none. */
const roots = new WeakMap<ts.SourceFile, string | null>();

function rootOf(file: ts.SourceFile): string | null {
  let root = roots.get(file);
  if (root === undefined) {
    root = packageRootOf(file.fileName) ?? null;
    roots.set(file, root);
  }
  return root;
}

/**
 * Whether a declaration is another package's than the code that reaches it: a declaration file, a
 * dependency in `node_modules`, or a source file under another `package.json` — a workspace package a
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
