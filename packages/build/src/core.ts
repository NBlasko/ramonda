import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * A core older than the `@state` this package writes.
 *
 * The two are released together and installed apart, and nothing else names the cause: with an older core
 * esbuild said `No matching export … for import "__state"` once per file, and a test run `__stateNames is not
 * a function`, both pointing into the app's own classes.
 *
 * Each half asks its bundler and guesses nothing, since an alias, a deduped copy or an external module is not
 * the core beside the file. esbuild reports the missing export itself, so {@link causeIn} adds the cause to
 * that. Vite's dev server and a test run report nothing, so {@link refuseOldCore} reads the file Vite resolved.
 */

/** What a compiled `@state` field imports from core, and no core before 0.31 has. */
const NEEDED = "__stateNames";

/** The module a compiled file takes it from: `jsx-runtime`, or `jsx-dev-runtime` in development. */
const IMPORTED = /__stateNames as \w+ \} from "([^"]+)"/;

/** The runtime module a compiled file imports the `@state` helpers from, if it has a `@state` field. */
export function stateRuntimeOf(code: string): string | undefined {
  return IMPORTED.exec(code)?.[1];
}

/** Runtimes already found to have it. One that lacks it is read again, so an upgrade is seen without a restart. */
const known = new Set<string>();

/**
 * Throws when this file is core's built runtime and has no `@state` helpers.
 *
 * Core's file is asked, and not its version: in a workspace the version is the last release's while the code
 * is the next one's. A source that core is aliased to may re-export them, so only a built file is judged.
 */
export function refuseOldCore(file: string): void {
  if (known.has(file) || !/[\\/]dist[\\/]jsx-(?:dev-)?runtime(?:\.prod)?\.js$/.test(file) || !existsSync(file)) return;
  if (!readFileSync(file, "utf8").includes(NEEDED)) throw new Error(tooOld(file));
  known.add(file);
}

/** esbuild's own error for one of the helpers, with the file it looked in. */
const MISSING = /^No matching export in "([^"]+)" for import "__(?:state|write|stateNames)"$/;

/** Why esbuild could not find a helper, when it could not. `folder` is what its paths are relative to. */
export function causeIn(errors: readonly { text: string }[], folder: string): string | undefined {
  for (const { text } of errors) {
    const file = MISSING.exec(text)?.[1];
    if (file !== undefined) return tooOld(join(folder, file));
  }
  return undefined;
}

function tooOld(file: string): string {
  return (
    `[ramonda] @ramonda/build writes \`@state\` for a newer @ramonda/core than the ${versionOf(file) ?? "one"} this app has. ` +
    "Upgrade the two together: npm install @ramonda/core@latest, and the other @ramonda packages with it — " +
    "https://ramonda.dev/reference/upgrading"
  );
}

/** The version beside core's `dist`. */
function versionOf(file: string): string | undefined {
  const manifest = join(dirname(dirname(file)), "package.json");
  if (!existsSync(manifest)) return undefined;
  const read = JSON.parse(readFileSync(manifest, "utf8"));
  return read.name === "@ramonda/core" ? String(read.version) : undefined;
}
