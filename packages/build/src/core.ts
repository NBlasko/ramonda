import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** What a compiled `@state` field imports from core, and no core before 0.31 has. */
const NEEDED = "__stateNames";

/** Cores already found to have it. One that lacks it is read again, so an upgrade is seen without a restart. */
const known = new Set<string>();

/**
 * Stops a build whose core is older than the `@state` this package writes.
 *
 * The two are released together and installed apart, and nothing else objects: with an older core esbuild
 * said `No matching export … for import "__state"` once per file, and a test run `__stateNames is not a
 * function`, both pointing into the app's own classes. Core's file is asked, and not its version: in a
 * workspace the version is the last release's while the code is the next one's.
 *
 * Where core cannot be found, a linked source or a layout with no `node_modules`, this says nothing.
 */
export function needsCoreFor(code: string, path: string): void {
  if (!code.includes(NEEDED)) return;
  const core = coreNear(path);
  if (core === undefined || known.has(core.folder)) return;
  const runtime = join(core.folder, core.runtime);
  if (!existsSync(runtime)) return;
  if (readFileSync(runtime, "utf8").includes(NEEDED)) {
    known.add(core.folder);
    return;
  }
  throw new Error(
    `[ramonda] @ramonda/build writes \`@state\` for a newer @ramonda/core than the ${core.version} this app has. ` +
      "Upgrade the two together: npm install @ramonda/core@latest, and the other @ramonda packages with it — " +
      "https://ramonda.dev/reference/upgrading",
  );
}

/** The `@ramonda/core` a file would import, found as Node finds it. */
function coreNear(path: string): { folder: string; runtime: string; version: string } | undefined {
  for (let at = dirname(path); ; at = dirname(at)) {
    const folder = join(at, "node_modules", "@ramonda", "core");
    const manifest = join(folder, "package.json");
    if (existsSync(manifest)) {
      const read = JSON.parse(readFileSync(manifest, "utf8"));
      const runtime = read.exports?.["./jsx-runtime"]?.import?.default;
      return typeof runtime === "string" ? { folder, runtime, version: String(read.version) } : undefined;
    }
    if (dirname(at) === at) return undefined;
  }
}
