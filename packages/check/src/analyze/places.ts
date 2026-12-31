import { dirname, relative, sep } from "node:path";
import ts from "typescript";
import { packageOf } from "../fragment";
import type { Where } from "../graph";
import { positionOf } from "../syntax";

/**
 * Where a file is, said by the package that owns it, and the id of what is declared there.
 */
export function placesIn({ projectRoot }: { projectRoot: string }) {
  /**
   * `@ramonda/core/src/base/AsyncLoad.ts` — the OWNING package and the path inside it.
   *
   * Not a path relative to the project, which for a monorepo app compiling its dependencies from
   * source reads `../../packages/core/…`: the same class would be written differently by every app
   * that mounts it, and a fragment emitted by the package itself could never line up with it. The
   * owning package is the one thing about a file that does not depend on who is looking.
   */
  const packageAt = new Map<string, { name: string; root: string } | undefined>();

  const owner = (from: string): { name: string; root: string } | undefined => {
    let dir = from;
    const climbed: string[] = [];
    for (;;) {
      if (packageAt.has(dir)) {
        const found = packageAt.get(dir);
        for (const step of climbed) packageAt.set(step, found);
        return found;
      }
      const up = dirname(dir);
      // The package ROOT is cached, not just its name: caching the name against every directory
      // climbed through and then measuring from THAT directory produced
      // `@ramonda/docs/DataTable.test.tsx` for a file three levels down.
      const found = ts.sys.fileExists(`${dir}/package.json`) ? { name: packageOf(dir).name, root: dir } : undefined;
      if (found || up === dir) {
        packageAt.set(dir, found);
        for (const step of climbed) packageAt.set(step, found);
        return found;
      }
      climbed.push(dir);
      dir = up;
    }
  };

  const pathOf = (file: string): string => {
    const found = owner(dirname(file));
    // No package.json anywhere above: fall back to the project, which is what a fixture has.
    const base = found?.root ?? projectRoot;
    const inside = relative(base, file).split(sep).join("/");
    return found ? `${found.name}/${inside}` : inside;
  };

  const whereOf = (node: ts.Node): Where => {
    const pos = positionOf(node);
    return `${pathOf(pos.file)}:${pos.line}:${pos.column}`;
  };

  /** `src/pages/settings.tsx#Page`, with a `$n` suffix when one file declares the name twice. */
  const takenIds = new Map<string, number>();

  const idFor = (file: string, name: string): string => {
    const base = `${pathOf(file)}#${name}`;
    const seen = takenIds.get(base) ?? 0;
    takenIds.set(base, seen + 1);
    return seen === 0 ? base : `${base}$${seen + 1}`;
  };

  return { whereOf, idFor, pathOf, owner };
}
