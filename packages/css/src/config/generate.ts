import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, relative, resolve } from "node:path";
import type ts from "typescript";
import { generate, namesIn, verifyNames } from "./codegen";
import { type Config, ConfigError, declaredGroups, findConfig, readConfig } from "./config";
import { proveNeeds, readsGenerated } from "./proof";

/**
 * Codegen, actually run — the step that turns everything else about `$` into something a project
 * can use.
 *
 * Without this, `$color.primary.main` parses, compiles, colours and checks, and a project still has
 * no `$` to import and no stylesheet setting the tokens. Three callers need it and must agree: the
 * CLI, for CI and for the first run; and both bundler plugins, so an ordinary `dev` needs no
 * command at all.
 *
 * ## Where the files go, and why there is nothing to configure
 *
 * Beside the config:
 *
 *     ramonda.css.ts   ->   css-system/index.ts       one export per group, and the types
 *                      ->   css-system/tokens.css     `:root`, and an `@property` for each
 *
 * **A folder, committed, and its name is the project's.** Codegen output is committed like the rest
 * of this repository's — `keywords.generated.ts` is, and a gate catches drift. `.ramonda/` was
 * refused: a leading dot reads as *not committed*, and these are. The name is agnostic besides,
 * because `@ramonda/css` is usable outside Ramonda; `outDir` renames it for a project that already
 * has something there.
 *
 * The config is already found by walking up from a file, which is what decides WHICH project a file
 * belongs to in a monorepo — so putting the output beside it means a package's own tokens land in
 * that package, with no second question to answer and no setting to get wrong.
 *
 * The stylesheet is a plain file the project imports once. A file is better than the bundler
 * machinery this package already has, because it works in every bundler, in none, and in a test —
 * and because a reader can open it.
 */

/** Where the generated files go, unless a project says otherwise with `outDir`. */
const OUT_DIR = "css-system";

/**
 * The folder a config names, read from its TEXT rather than by transpiling it.
 *
 * `propertiesFor` and `variablesSheetFor` are asked per file and must not pay for a transpile to
 * learn one string — they run inside an editor, on every keystroke's worth of work. The key is a
 * plain literal in a config people write by hand, so reading it is reading it. (`variablesSheetFor`
 * also asks whether a config is a package; that goes through the caller's reader, which transpiles
 * only when the config's text changed.)
 *
 * A config that computes it falls back to the default here while `writeGenerated`, which has the
 * real config, writes somewhere else — so the two readings are compared and the disagreement is
 * REFUSED. See {@link agreeOnTheFolder}.
 */
export function outDirFor(config: string): string {
  try {
    const said = /\boutDir\s*:\s*["'`]([^"'`]+)["'`]/.exec(readFileSync(config, "utf8"));
    return said?.[1] ?? OUT_DIR;
  } catch {
    return OUT_DIR;
  }
}

/**
 * The two readings of `outDir` have to agree, and this is where the disagreement can still be said.
 *
 * Codegen has the real config and {@link outDirFor} has only the text, which is the trade that
 * keeps the per-file lookups cheap. When they differ the files land in one folder and everything
 * that reads them looks in another — and measured, what the author is shown is
 *
 *     TS2339  Property 'size' does not exist on type
 *             '"Declare your variables in ramonda.css.ts, then run `ramonda-css …`"'
 *
 * advice they have just followed. They would run it again, it would write the same two files, and
 * nothing would change. A comment that only MENTIONS the key causes it too, because the text reader
 * takes the first `outDir:` in the file.
 */
function agreeOnTheFolder(path: string, folder: string): void {
  const text = outDirFor(path);
  if (text === folder) return;

  throw new ConfigError(
    `${path} names two different folders: \`outDir\` reads as ${JSON.stringify(text)} in the file's text ` +
      `and as ${JSON.stringify(folder)} when the config runs.\n\n` +
      "        The editor and the per-file lookups read it from the TEXT — they cannot transpile a config on\n" +
      "        every keystroke — so the generated files would land where nothing looks for them.\n" +
      "        Write `outDir` as a plain string literal, and check that nothing earlier in the file spells\n" +
      "        `outDir:` first, a comment included. Nothing was written.",
  );
}

/** One file this wrote, and whether writing it changed anything. */
export interface Written {
  readonly path: string;
  /** `false` when the content was already exactly this. See {@link writeGenerated}. */
  readonly changed: boolean;
  /** A file an earlier run wrote that this one removes — see {@link writeGenerated}. */
  readonly removed?: true;
}

export interface CodegenResult {
  /** The config that was read, or `undefined` when the project has none. */
  readonly config: string | undefined;
  /** How many variables it declares. Zero is a config with other settings and no variables. */
  readonly declared: number;
  /** Set when they are a package's needs, so a summary does not call them tokens. */
  readonly needs?: true;
  readonly files: readonly Written[];
}

/**
 * Writes only when the content DIFFERS, which is not an optimisation.
 *
 * A plugin runs codegen; codegen writes a file the bundler is watching; the write is a change; the
 * change is a rebuild; the rebuild runs the plugin. Comparing first is what ends that loop, and it
 * is the only thing that does — a timestamp would still change on an identical write.
 */
/**
 * Writes beside the file and renames over it, so a reader sees the old text or the new — never half.
 *
 * An app's check runs codegen for every workspace package it imports, so two checks run side by side
 * write the same package's files. In place, one truncates while the other reads: half a module is
 * "not written by this package" and stops the run, or an empty one is checked as no module at all
 * (step 2, review round 2). A rename is atomic on one filesystem, and the temporary name is the
 * writer's own — random, because worker threads share a process id (review round 3).
 */
function whole(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, text);
    replace(temporary, path);
  } catch (error) {
    removeIfYouCan(temporary);
    throw error;
  }
}

/**
 * Removes a temporary, and lets a held one stay: what held the rename may hold this too, and a
 * leftover `.tmp` is no reason to fail a write that already happened, nor to hide the error that
 * did fail one (review round 11).
 */
function removeIfYouCan(temporary: string): void {
  try {
    rmSync(temporary, { force: true });
  } catch {
    // Held; the next write leaves its own, and this one is harmless.
  }
}

/** What Windows says about a rename over a file another process holds open. */
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Renames over `path`, waiting for a file somebody holds.
 *
 * Windows refuses a rename over a file another process has open — an antivirus scan of the file just
 * written, the indexer, a watcher — and writing in place, which this replaced, had worked (review
 * round 7). So a refusal is retried for about a second, the way `graceful-fs` does, and a file held
 * for longer is written in place: half a file is a risk only while two checks race, and a build that
 * fails on every machine with a scanner is a certainty.
 */
function replace(temporary: string, path: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(temporary, path);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Only Windows refuses a rename over a held file; elsewhere these codes are the answer (round 16).
      if (process.platform !== "win32" || code === undefined || !HELD.has(code)) throw error;
      if (attempt === 10) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  writeFileSync(path, readFileSync(temporary, "utf8"));
  removeIfYouCan(temporary);
}

function put(path: string, text: string, write: boolean): Written {
  let already: string | undefined;
  try {
    already = readFileSync(path, "utf8");
  } catch {
    already = undefined;
  }

  /**
   * Line endings aside: a module checked out with CRLF — Windows, `core.autocrlf` — is the same
   * module, and a check that writes nothing called it stale on every call (review round 14).
   */
  if (already === text || already?.replace(/\r\n/g, "\n") === text) return { path, changed: false };

  /**
   * A file at this name that is NOT ours is kept, and the run stops.
   *
   * Writing over a hand-written file would lose it with nothing said, and its work may not be
   * committed yet. An inconvenience is survivable and somebody's work is not, and looking at the
   * target before overwriting it costs one read that was already happening.
   *
   * LOOSELY, on the package's name rather than the whole sentence, so a file written by an older
   * version is still ours and is still replaced.
   */
  // An empty file is replaced only where codegen owns the folder — see `emptyIsOurs`.
  if (already !== undefined && !(already === "" && emptyIsOurs(path)) && !already.includes("@ramonda/css")) {
    throw new ConfigError(
      `${path} was not written by this package, and codegen would overwrite it.\n\n` +
        `        That name belongs to \`ramonda-css codegen\`, which writes it from ` +
        `\`ramonda.css.ts\`.\n        Move it, rename it, or delete it — nothing was written.`,
    );
  }

  if (write) whole(path, text);
  return { path, changed: true };
}

/**
 * Runs codegen for the project that owns `from`, and writes what it produced.
 *
 * `from` is a directory or a file inside the project — the same thing {@link findConfig} takes, so a
 * plugin can hand it the file it is compiling and get that file's own config in a monorepo.
 *
 * Writes nothing when there is no config, and no stylesheet when there is nothing to set — a package's
 * needs, or a config with no tokens — nor a module when there is nothing to type. A file an earlier run
 * wrote and this one would not is REMOVED, and listed with `removed`: `tokens.css`, `index.ts`, and
 * `variables.css` from before tokens were called tokens.
 */
export function writeGenerated(
  from: string,
  typescript: typeof ts,
  options: { readonly write?: boolean } = {},
): CodegenResult {
  const write = options.write ?? true;
  const path = findConfig(from);
  if (path === undefined) return { config: undefined, declared: 0, files: [] };

  const config = readConfig(path, typescript);
  const declarations = declaredGroups(config) ?? {};
  const rules = config.properties;
  const folder = config.outDir ?? OUT_DIR;
  const out = join(dirname(path), folder);

  const needs = config.needs !== undefined;

  /**
   * Checked before anything is written or removed, so a collision cannot leave half a pair behind.
   *
   * `generate` verifies too — this is the same call, made early rather than a second rule. See
   * `verifyNames` for why the walk and the verdict are separate to begin with.
   */
  const named = namesIn(declarations);
  verifyNames(named, path);

  /** A package's needs are types only — see `generate` — and a config with nothing in it writes neither. */
  // The condition `generate` uses: `properties: {}` constrains nothing, and wrote an empty module (round 6).
  const writesModule = named.length > 0 || Object.keys(rules ?? {}).length > 0;
  // A sheet only when it has something to set: an empty one was imported beside every block, and — with
  // no header to say whose it was — never cleaned up (review round 5).
  const writesSheet = named.length > 0 && !needs;

  /**
   * A file an earlier run wrote and this one does not is stale, and goes.
   *
   * Left behind, each is still read: `tokens.css` is imported beside every block, so a package that
   * moved to `needs` — or a config that dropped its `tokens` — kept setting the old `:root`; a module
   * left with no names in the config typed what the checker calls unknown; and `variables.css` is the
   * sheet's name from before tokens were called tokens. Each is reported as a change, so `--check`
   * does not call a committed stale file agreed, and the CLI says it was removed. Removed LAST, once
   * everything that can still throw has run, so a run that fails removes nothing.
   */
  const leftover = [
    join(out, "variables.css"),
    ...(writesSheet ? [] : [join(out, "tokens.css")]),
    ...(writesModule ? [] : [join(out, "index.ts")]),
  ].filter(wroteIt);
  if (leftover.length > 0) agreeOnTheFolder(path, folder);
  const stale: Written[] = leftover.map((file) => ({ path: file, changed: true, removed: true }));
  const removeStale = () => {
    // `force`: another run — a dev server beside a CLI codegen — may have removed it first (round 17).
    if (write) for (const one of stale) rmSync(one.path, { force: true });
    return stale;
  };

  const said = needs ? ({ needs: true } as const) : {};
  if (!writesModule) return { config: path, declared: 0, files: removeStale(), ...said };

  const { css, module } = generate(declarations, rules, path, needs);
  agreeOnTheFolder(path, folder);
  if (write) mkdirSync(out, { recursive: true });
  const written = [
    ...(writesSheet ? [put(join(out, "tokens.css"), css, write)] : []),
    put(join(out, "index.ts"), module, write),
  ];
  return { config: path, declared: named.length, files: [...removeStale(), ...written], ...said };
}

/**
 * Whether this package wrote a file, which its FIRST line says — the only kind it removes.
 *
 * Stricter than the test `put` makes before overwriting, and on purpose: `put` replaces a file with
 * what codegen owns at that name, so a file that merely mentions `@ramonda/css` is still asked about
 * by name; removing one that only mentioned the package deleted a hand-written `src/index.ts` that
 * re-exported from it, under `outDir: "src"` (review round 4).
 */
function wroteIt(file: string): boolean {
  // Read once, without asking first: a file gone between the two calls threw ENOENT (round 17).
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  return text.startsWith("/* Generated by @ramonda/css") || (text === "" && emptyIsOurs(file));
}

/**
 * Whether an EMPTY file at a generated name is codegen's — the one question behind six review findings
 * (rounds 8, 9, 13, 14, 15, 19), each fixed where it surfaced until the answer was asked once, here.
 *
 * Older versions wrote an empty `tokens.css` and an empty `index.ts` for a config with nothing in it,
 * with no header to say whose. In a folder named `css-system` — the default, or `src/css-system` — the
 * folder is codegen's, so an empty file there is too: it is replaced and removed like any it wrote. In
 * any other folder — `outDir: "src"` — an empty `index.ts` is a package's placeholder entry, so there
 * the header is the only proof. Wherever it stays, an empty file is never IMPORTED: see `hasContent`.
 */
function emptyIsOurs(file: string): boolean {
  return basename(dirname(file)) === OUT_DIR;
}

/** Where a file's own generated module is, once found, so the walk happens per directory. */
const beside = new Map<string, string | undefined>();

/**
 * The specifier a virtual file should import its property map FROM, for one source file.
 *
 * A project that has run codegen is checked against its OWN property map — narrowed by its config —
 * rather than against the shipped one. That map lives beside the config, so the specifier is
 * relative and differs per file, which is why this is asked per file rather than set once for a
 * project: a monorepo has a config per package, and a file belongs to the nearest one.
 *
 * `undefined` when the project has not generated one, and the caller keeps the shipped default. A
 * project with no config is not broken by this; it is simply unnarrowed, and told so once.
 */
export function propertiesFor(file: string): string | undefined {
  const directory = dirname(file);
  if (!beside.has(directory)) {
    const config = findConfig(directory);
    beside.set(directory, config === undefined ? undefined : join(dirname(config), outDirFor(config), "index.ts"));
  }

  // Where it would be is cached; whether it is there is asked each time. Codegen REMOVES a module
  // with nothing left to type, and an editor that cached "it exists" imported it until a restart
  // (review round 11). One stat per file is what the walk it saves would have cost anyway.
  // Empty is nothing to import, as for the sheet: an older version wrote one for `properties: {}`, and
  // it is never removed, since an empty file may be somebody's — see `wroteIt` (rounds 13 and 14).
  const module = beside.get(directory);
  if (module === undefined || !hasContent(module)) return undefined;

  /** Without the extension, and always explicitly relative — a bare `x` would be a package. */
  const path = relative(directory, module).replace(/\.ts$/, "");
  return path.startsWith(".") ? path : `./${path}`;
}

/** Forgets where the generated modules are, for a watch that has just written one. */
export function forgetGenerated(): void {
  beside.clear();
}

/**
 * The stylesheet a file's blocks read their tokens from, or nothing when there is none.
 *
 * The same walk `propertiesFor` does, and for the same reason: a monorepo has a config per package
 * and a file belongs to the nearest one.
 *
 * A PACKAGE's blocks read the APP's tokens, so theirs is the sheet of the app being built — `app`, the
 * directory the bundler runs in. Its own is never imported: a package that moved to `needs` without
 * running codegen there still had its old `tokens.css`, the `:root` fight `needs` exists to end
 * (review round 5); and with no sheet at all, an app whose every block lives in a package loaded no
 * tokens anywhere and rendered unthemed (round 6).
 *
 * `configOf` is the caller's own reader, so the bundler and the checker give one answer per file.
 */
export function variablesSheetFor(file: string, configOf: (file: string) => Config, app: string): string | undefined {
  const config = findConfig(dirname(file));
  if (config === undefined) return undefined;
  if (configOf(file).needs === undefined) return sheetBeside(config);

  // Absolute: Vite's `root` may be relative, and a relative sheet is emitted as a bare specifier (round 7).
  const own = findConfig(resolve(app));
  if (own === undefined || configOf(own).needs !== undefined) {
    warnOnce(app, noApp(app));
    return undefined;
  }
  const sheet = sheetBeside(own);
  // Found, and nothing to import: an app with only `properties`, or codegen not run there yet (round 18).
  if (sheet === undefined) {
    warnOnce(
      app,
      `the app's \`${own}\` has no generated \`tokens.css\` to import beside them, so every ` +
        "need reads a variable nothing sets. Declare the tokens there, and run `ramonda-css codegen`.",
    );
  }
  return sheet;
}

/**
 * The proof for a build: a file whose config states `needs` has each of them met by the app's config —
 * the one {@link variablesSheetFor} finds, in the directory the bundler runs in. Throws a
 * `ConfigError` naming every unmet need, so the build stops at the first file of the package.
 *
 * No app found is a warning, as {@link variablesSheetFor} gives it: a package built on its own has no
 * app either, and step 4 of DESIGN.md "A block in a package" gives that build its own mode.
 *
 * `true` when the file was one to prove — the Vite plugin keeps those, to drop them when a config is
 * saved, as it drops the files with blocks (review round 3).
 */
export function proveNeedsFor(
  file: string,
  pkg: Config,
  code: string,
  hasBlock: boolean,
  configOf: (file: string) => Config,
  app: string,
): boolean {
  // The file's config is the caller's, already read: nothing more is asked of a file without needs,
  // which is every file of an app (review round 3).
  if (pkg.needs === undefined) return false;
  const config = findConfig(dirname(file));
  if (config === undefined) return false;
  // A file with a block, or one that reads its tokens — as the check proves it (review round 1).
  if (!hasBlock && !readsItsTokens(code, file, config)) return false;
  const own = findConfig(resolve(app));
  const appConfig = own === undefined ? undefined : configOf(own);
  if (own === undefined || appConfig === undefined || appConfig.needs !== undefined) {
    // Said here too: a file with no block that reads its tokens asks no sheet, and was silent (round 2).
    warnOnce(app, noApp(app));
    return true;
  }
  proveNeeds(pkg, config, appConfig, own);
  return true;
}

/** Whether `file` reads the generated module of the project `config` is — that project's `outDir`, resolved. */
export function readsItsTokens(code: string, file: string, config: string | undefined): boolean {
  // `resolve`, as the import's own target is: `join` kept `outDir: "theme/"`'s slash, and no import
  // ever equalled it (review round 8).
  return readsGenerated(
    code,
    file,
    resolve(dirname(config ?? file), config === undefined ? OUT_DIR : outDirFor(config)),
  );
}

const noApp = (app: string): string =>
  `${resolve(app)} has no app's \`ramonda.css.ts\`, so no tokens are imported beside them. ` +
  "Run the build from the app's folder — `absWorkingDir` for esbuild, `root` for Vite.";

/**
 * Said once per folder: a package's blocks read the app's tokens, and a build that finds no app —
 * esbuild run from the monorepo root — loaded none and rendered unthemed in silence (review rounds 7
 * and 9). A warning, not a failure: a package built on its own has no app either, and step 4 of
 * DESIGN.md "A block in a package" is what gives that build its own mode.
 */
const warned = new Set<string>();
function warnOnce(app: string, why: string): void {
  const where = resolve(app);
  if (warned.has(where)) return;
  warned.add(where);
  console.warn(`[ramonda-css] A package's blocks read the app's tokens, and ${why}`);
}

function sheetBeside(config: string): string | undefined {
  const sheet = join(dirname(config), outDirFor(config), "tokens.css");
  // Empty is nothing to import: an older version wrote one for a config with no tokens, with no
  // header to say whose it was, so it is never removed either (review round 8).
  return hasContent(sheet) ? sheet : undefined;
}

/**
 * Whether a file is there and not empty, in ONE call: an `existsSync` then a `statSync` threw when
 * codegen removed the file between the two, out of the editor's `getScriptSnapshot` (review round 16).
 */
function hasContent(file: string): boolean {
  // Any error is "not there", as `existsSync` had it: `throwIfNoEntry` spares only ENOENT, and an
  // unreadable folder threw EACCES out of the editor (review round 18).
  try {
    return (statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 0;
  } catch {
    return false;
  }
}
