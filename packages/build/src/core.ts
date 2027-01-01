import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** What a compiled `@state` field imports from core, and no core before 0.31 has. */
const NEEDED = "__stateNames";

/** The module a compiled file takes it from: `jsx-runtime`, or `jsx-dev-runtime` in development. */
const IMPORTED = /__stateNames as \w+ \} from "([^"]+)"/;

/** Runtimes already found to have it. One that lacks it is read again, so an upgrade is seen without a restart. */
const known = new Set<string>();

/**
 * Stops a build whose core is older than the `@state` this package writes.
 *
 * The two are released together and installed apart, and nothing else objects: with an older core esbuild
 * said `No matching export … for import "__state"` once per file, and a test run `__stateNames is not a
 * function`, both pointing into the app's own classes. Core's file is asked, and not its version: in a
 * workspace the version is the last release's while the code is the next one's.
 *
 * `resolve` is the bundler's own answer, since an alias or a deduped copy is not the core beside the file.
 * Only a BUILT core is judged: a source it is aliased to, or a module left external, says nothing here.
 */
export async function needsCoreFor(
  code: string,
  resolve: (specifier: string) => Promise<string | undefined>,
): Promise<void> {
  const specifier = IMPORTED.exec(code)?.[1];
  if (specifier === undefined) return;
  // A specifier that leads nowhere is the bundler's to report, at the import itself.
  const found = (await resolve(specifier).catch(() => undefined))?.split("?")[0];
  if (found === undefined || known.has(found) || !isBuilt(found) || !existsSync(found)) return;
  if (readFileSync(found, "utf8").includes(NEEDED)) {
    known.add(found);
    return;
  }
  const version = versionOf(found);
  throw new Error(
    `[ramonda] @ramonda/build writes \`@state\` for a newer @ramonda/core than the ${version ?? "one"} this app has. ` +
      "Upgrade the two together: npm install @ramonda/core@latest, and the other @ramonda packages with it — " +
      "https://ramonda.dev/reference/upgrading",
  );
}

/** Core's own `dist`, or what Vite's dev server bundled it into. */
function isBuilt(file: string): boolean {
  return /[\\/]dist[\\/]jsx-(?:dev-)?runtime(?:\.prod)?\.js$/.test(file) || /[\\/]deps[\\/]@ramonda_core_/.test(file);
}

/** The version beside `dist`. A bundled copy has none beside it. */
function versionOf(file: string): string | undefined {
  const manifest = join(dirname(dirname(file)), "package.json");
  if (!existsSync(manifest)) return undefined;
  const read = JSON.parse(readFileSync(manifest, "utf8"));
  return read.name === "@ramonda/core" ? String(read.version) : undefined;
}
