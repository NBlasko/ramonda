import { CssBlockError, positionOf } from "../compiler/errors";
import { readFileSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { requireItsApi } from "./typescriptApi";
import { ConfigError, findConfig, knownOutside, type Config, configReader, environmentOf } from "../config/config";
import { forgetGenerated, proveNeedsFor, variablesSheetFor, writeGenerated } from "../config/generate";
import { settingsAgainst } from "../compiler/declaredSet";
import { warnIfStale } from "./stale";
import { readModule } from "./modules";
import { loaderFor } from "./esbuild";
import { fileMayHoldABlock, mayHoldABlock } from "../compiler/scan";
import { Sheet } from "../compiler/sheet";
import { type SourceMap, transform } from "../compiler/transform";

/**
 * `@ramonda/css/vite` — the plugin that makes a block render.
 *
 * ```ts
 * import { defineConfig } from "vite";
 * import { ramondaCss } from "@ramonda/css/vite";
 *
 * export default defineConfig({ plugins: [ramondaCss()] });
 * ```
 *
 * That is the whole of what an app writes. **There is no stylesheet to import**, and that is a
 * measurement rather than a convenience — see below.
 *
 * ## `enforce: "pre"` is a requirement, not a preference
 *
 * Measured both ways: without it the plugin runs AFTER Vite's own esbuild step, which has already
 * refused the file — the syntax is not TypeScript, and esbuild is what says so. The same ordering
 * covers the dev server, the production build and the test runner, because all three transform
 * through Vite.
 *
 * ## The stylesheet is a module, and there is one PER FILE
 *
 * A virtual module, so the CSS takes part in the module graph: HMR can replace it without touching
 * any JavaScript, and the production build hashes and links it like any other stylesheet. A file
 * written to disk would need its own watcher and its own link tag.
 *
 * **One per file, not one for the whole app.** Measured on a real build, a shared stylesheet
 * shipped no CSS at all: the entry imported it, Rollup loaded that module before the styled file
 * had been transformed, the sheet was empty, and the build was green with an unstyled page. A
 * bundler does not wait for the transform to finish.
 *
 * So the plugin appends `import "<file>.ramonda-css.css"` to the file whose blocks produced the rules.
 * The ordering problem cannot arise — the rules exist because that file was just read — an app
 * imports nothing, and **the CSS follows the JavaScript chunk**, which is what per-route splitting
 * needs and is a decision the bundler has already made.
 *
 * What is deduped is the CLASS: identical blocks agree on one name and the browser applies one
 * rule. Each file serves that rule itself, because a chunk has to stand on its own — with one owner
 * per rule, measured through a real build, a lazily-loaded route named a class no stylesheet
 * contained. See `Sheet`.
 *
 * ## Structural types, on purpose
 *
 * Vite is not imported and is not a dependency. Vite accepts any object with a `name` and hooks it
 * recognises, and `@ramonda/build/vite` already does it this way for the same reason: a package
 * whose types drag in the whole of Vite is a package that cannot be used from an esbuild-only
 * setup, or from a test that does not want a bundler at all.
 */

export interface CssPluginOptions {
  /**
   * Where the emitted code imports its helpers from. Defaults to `@ramonda/css/compiled`.
   *
   * The one thing a wrapper for another JSX library changes: point it at a module that re-exports
   * `@ramonda/css/compiled`, and the same transform produces a value that library's own `css` prop
   * can take. Pointed at `@ramonda/css` itself it breaks the build: the main entry does not export
   * what compiled code calls.
   */
  readonly runtime?: string;
}

/** The bit of esbuild's plugin API the dependency scan hands us. Declared, never imported. */
interface ScanBuild {
  onLoad(
    filter: { filter: RegExp },
    callback: (args: { path: string }) => { contents: string; loader: string } | null,
  ): void;
}

/** What Vite hands a hot-update hook. Only what this reads is declared. */
export interface HotUpdate {
  readonly file: string;
  read(): string | Promise<string>;
  /**
   * The running server, which only the CONFIG path needs — see `reconfigure`.
   *
   * Declared optional because both hooks this is the parameter of are handed slightly different
   * shapes by Vite, and because a test may call the hook with neither.
   */
  readonly server?: { moduleGraph?: ModuleGraphLike };
  /** The modules Vite found for the saved file — which do not include its stylesheet; see `recompile`. */
  readonly modules?: readonly unknown[];
}

/** What a hook's `this.environment` offers, from Vite 6 on. */
interface EnvironmentLike {
  name?: string;
  moduleGraph?: { getModuleById(id: string): { url: string; isSelfAccepting?: boolean } | undefined };
  hot?: { send(payload: { type: string; triggeredBy?: string }): void };
  transformRequest?(url: string): Promise<unknown>;
}

/** What `reconfigure` needs of Vite's module graph, and nothing more. */
interface ModuleGraphLike {
  getModuleById(id: string): unknown;
  invalidateModule(mod: never): void;
}

/** What Vite is handed. Only the hooks this uses are declared. */
export interface CssPluginLike {
  name: string;
  enforce: "pre";
  /** Rollup's own, and the one hook that runs before anything is resolved — see its use below. */
  buildStart(this: unknown): void;
  config(this: unknown, userConfig: unknown, environment: { mode?: string; command?: string } | undefined): object;
  resolveId(this: unknown, id: string): string | null;
  load(
    this: unknown,
    id: string,
    options?: { ssr?: boolean },
  ): string | { code: string; map: ViteMap } | null | Promise<string | { code: string; map: ViteMap }>;
  transform: {
    order: "pre";
    handler(
      this: unknown,
      code: string,
      id: string,
      options?: { ssr?: boolean },
    ): { code: string; map: ViteMap } | null;
  };
  handleHotUpdate(this: unknown, context: HotUpdate): Promise<ModulesBack>;
  hotUpdate(this: unknown, context: HotUpdate): Promise<ModulesBack>;
  generateBundle(this: unknown, options: unknown, bundle: Bundle): void;
}

/**
 * A source map as Vite's bundlers declare one: arrays they may write to, and every source named.
 *
 * The compiler's own `SourceMap` is read-only and allows a `null` source, and neither Vite 7 nor
 * Vite 8 accepts that from a hook, so a typed config holding the plugin did not compile. The compiler
 * names every source — the file it was given — so the copy changes nothing but the type.
 */
interface ViteMap {
  version: number;
  file?: string;
  sources: string[];
  sourcesContent?: string[];
  names: string[];
  mappings: string;
}

function forVite(map: SourceMap): ViteMap {
  const { sourcesContent, ...rest } = map;
  // A source whose text is not known is said by leaving the contents out, which every reader takes;
  // Vite 7's type has no `null` for one, and an empty string would claim the file was empty.
  const known = sourcesContent?.every((one) => typeof one === "string") ? (sourcesContent as string[]) : undefined;
  return {
    ...rest,
    sources: map.sources.map((one) => one ?? ""),
    names: [...map.names],
    ...(known === undefined ? {} : { sourcesContent: [...known] }),
  };
}

/**
 * What a save hands back to Vite: its own modules, or nothing to leave them as they were.
 *
 * `never[]` because the elements are Vite's module nodes, passed straight back, and naming their type
 * would make Vite a dependency. `unknown[]` was the first spelling and neither Vite 7 nor Vite 8
 * accepts it — every typed config holding the plugin stopped compiling; see `vitePlugin.types.test`.
 */
type ModulesBack = never[] | undefined;

/** What a bundler hands back at the end of a build. Only what this reads is declared. */
export type Bundle = Record<string, { type?: string; fileName?: string; source?: unknown }>;

/**
 * What turns a source file's id into its stylesheet's.
 *
 * A suffix rather than a prefix, ending in `.css`, because Vite decides a module is CSS from its id —
 * so the id has to keep the real path (which is how the graph knows which file the stylesheet
 * belongs to) and end in something Vite reads as a stylesheet.
 *
 * **Not a query.** It was `?ramonda-css.css`, and Vite 8 fails the build on it: its Oxc transform
 * decides a module's language from the path with the query cut off, finds `Card.tsx`, and stops with
 * *Failed to detect the lang of Card.tsx?ramonda-css.css*. Measured on 8.3.4; Vite 7 read either.
 */
const SUFFIX = ".ramonda-css.css";

/** A module the scan may need to read: where a block can be written. */
const SCRIPT = /\.[cm]?[jt]sx?$/;

export function ramondaCss(options: CssPluginOptions = {}): CssPluginLike {
  requireItsApi(ts);
  /**
   * The project's own settings, through the same reader the editor and `ramonda-check` use, with
   * `typescript` — a peer dependency, so a project with a tsconfig has it. Node 24 can `require` a
   * `.ts` file directly and that would be one import less, but it would be a SECOND way to read one
   * config: the editor cannot use it, and two readers of one file is this repository's recurring
   * fault.
   *
   * The config that governs a file is the one above THAT FILE, not the one above `process.cwd()` —
   * a monorepo's packages have their own. And it is re-read when its text changes rather than once
   * here, because a dev server outlives the settings it booted with. See {@link configReader} for
   * both.
   *
   * `production` is a function of it for a third reason: Vite says which build this is in the
   * `config` hook, and a plugin is constructed before any hook runs — so the answer does not exist
   * yet at this line. Asking for it per read is safe, since Vite resolves its config before it
   * transforms anything.
   */
  let production: boolean | undefined;
  const configFor = configReader(ts, () => environmentOf(production));
  /** Where this project is, as Vite reports it. See `buildStart`. */
  let root = process.cwd();
  /**
   * The dev server, and only it: source marks are for a person looking at a page. Not a build, and
   * not a test run — Vitest serves in mode `test`, and a test comparing a whole `className` would
   * otherwise see marks its build never has. Decided by the COMMAND, in whatever mode the server
   * runs: keyed on the name `development`, `vite --mode staging` served no marks.
   */
  let developing = false;
  /** `vite build`, in whatever mode — a build writes one sheet and wants no map beside each file's. */
  let building = false;

  // Said once, when the built package is behind its sources — see `warnIfStale`. `fileURLToPath`,
  // not a string replace: a `file://` url PERCENT-ENCODES, so a checkout at `~/My Projects/…` would
  // keep its `%20`, `readdirSync` would throw ENOENT, and the warning would go silently dead.
  warnIfStale(fileURLToPath(import.meta.url), (message) => console.warn(message));

  /**
   * One sheet per plugin instance, and the plugin is created per Vite config — so a dev server and a
   * build in the same process do not share one, and neither do two Vitest projects.
   */
  const sheet = new Sheet();
  /** Files that currently contribute rules, so a file losing its last block is noticed. */
  const styled = new Set<string>();
  /** Files with no block proved for their package's needs — dropped on a config save, as `styled` is. */
  const proved = new Set<string>();

  /**
   * The last compile of a file that had blocks: what it was compiled FROM, and what came out.
   *
   * Two hooks need the same answer within one save — see {@link CssPluginLike.hotUpdate} — and this
   * is what keeps it ONE answer rather than two compiles that could disagree.
   *
   * Keyed by what the answer depends on, which is the source text AND the settings, so a stale entry
   * cannot be served: either one different is a different compile.
   *
   * Only a file that HAS blocks is remembered. Everything else is the overwhelming majority, and
   * what it costs to answer again is one scan of the text.
   */
  const compiled = new Map<
    string,
    { source: string; config: Config; result: NonNullable<ReturnType<typeof transform>> }
  >();

  /**
   * The text on disk each file's rules were last answered for.
   *
   * It is how `load` knows a save it has not been told of. Vite may ask for a stylesheet between the
   * write and {@link CssPluginLike.hotUpdate}, and Vite 8 keeps what it gets — measured, the previous
   * save's rules in 23 of 25. Not asked of `compiled`, whose source is what the TRANSFORM was handed: a
   * plugin before this one may have changed it, and the disk would then look new on every request.
   */
  const answeredFor = new Map<string, string>();

  /**
   * The last few texts each file's transform was handed.
   *
   * The disk's own text among them says no earlier plugin rewrites it, so the disk says what the rules are.
   * That is what `load` needs to know: a request may read a file before a save and compile it after. Vite
   * drops its answer, but the sheet is ours and took the old rules back.
   *
   * One set per environment, because a plugin may rewrite a file for the browser and not for the server.
   *
   * What this cannot tell: a plugin that starts rewriting a text it used to leave alone, because something other
   * than the file changed. And the sheet is one for all environments, so a file rewritten in only one of them may
   * be served the other's rules when both are asked for in turn. A new text in the file puts the first right.
   */
  const handed = new Map<string, Set<string>>();

  /**
   * Files the transform was handed, in any environment: the only ones a stylesheet is read for. Its TEXT goes
   * into the map only where that environment was handed the file. A server module may be one Vite refuses the
   * browser, and a server render is not checked against `server.fs`.
   */
  const transformed = new Set<string>();

  /**
   * What each file's first request read, by environment, until the file is read through or refused. A module
   * Vite knows only from an `import` is not here.
   */
  const firstRead = new Map<string, string>();

  /** Vite 5 has no `this.environment`, and says in the options which side it asks for. */
  const inEnvironment = (hook: unknown, file: string, options?: { ssr?: boolean }) => {
    const { environment } = (hook ?? {}) as { environment?: EnvironmentLike };
    return `${environment?.name ?? (options?.ssr ? "ssr" : "client")}\0${file}`;
  };

  /**
   * Files the page was already reloaded for. Once each: a request another tool refused is over, and looks here
   * like one still under way.
   */
  const reloadedFor = new Set<string>();

  function noteHanded(key: string, code: string): void {
    const texts = handed.get(key) ?? new Set<string>();
    texts.delete(code);
    texts.add(code);
    for (const oldest of texts) {
      if (texts.size <= 10) break;
      texts.delete(oldest);
    }
    handed.set(key, texts);
  }

  function onDisk(file: string): string | undefined {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  }

  /** A file's stylesheet as the dev server serves it, made from the text `content` where the disk may say. */
  function served(key: string, file: string, content: string | undefined): string | { code: string; map: ViteMap } {
    // Empty is a file an editor has cleared and not written yet, and its rules are not gone.
    if (content !== undefined && content !== "") {
      const before = answeredFor.get(file);
      answeredFor.set(file, content);
      try {
        if (handed.get(key)?.has(content) || (before !== undefined && before !== content)) compile(file, content);
      } catch {
        // The file's own transform reports it, at the author's line.
      }
    }
    if (!handed.has(key)) return sheet.cssFor(file);
    const { css, map } = sheet.cssWithMapFor(file, content);
    return { code: css, map: forVite(map) };
  }

  /**
   * What a file compiles to, and the only place the sheet is told.
   *
   * `undefined` for a file with no blocks — which is still told to the sheet, and only if it had
   * some before. Returning early would leave the rules of a file whose last block was deleted in
   * the sheet for the life of the dev server — and leave the class NAME claimed, so re-adding an
   * edited block would collide with the one it used to be.
   *
   * `styled` is what makes that free: a file that never had a block is not looked up at all.
   */
  /**
   * A project stylesheet setting a declared variable its declaration does not allow.
   *
   * A theme is plain CSS, and plain CSS is where a fixed variable gets changed: measured, this
   * plugin is handed every stylesheet the app loads — imported, a CSS module, and one linked from
   * `index.html` — in a build and on the dev server, as written, since it runs first. The judgement
   * is the one a block gets (`declaredSet.ts`). The generated `tokens.css` is skipped: it is where
   * every variable is SET to its initial, which is the declaration itself.
   */
  function checkStylesheet(file: string, code: string): void {
    const config = configFor(file);
    if (config === undefined || config.rules?.["token-set-against-its-declaration"] === "off") return;
    if (variablesSheetFor(file, configFor, root) === resolve(file)) return;
    const [first] = settingsAgainst(code, config);
    if (first === undefined) return;
    const { line, column } = positionOf(code, first.at);
    throw Object.assign(new Error(`${file}:${line}:${column}  token-set-against-its-declaration: ${first.message}`), {
      id: file,
      loc: { line, column: column - 1 },
    });
  }

  function compile(file: string, code: string) {
    /**
     * Asked first, and it is half the key.
     *
     * A dev server outlives the settings it booted with, and {@link configReader} answers with a
     * new object when the file's text changes — so keyed on the source text alone, a config edit
     * would be invisible for as long as the file itself was not touched.
     */
    const config = configFor(file);

    const remembered = compiled.get(file);
    if (remembered?.source === code && remembered.config === config) return remembered.result;

    let result: ReturnType<typeof transform>;
    try {
      result = transform(code, {
        filename: file,
        runtime: options.runtime,
        read: readModule,
        config,
        // Relative to the project, with `/` on every platform: a mark names a file a person knows,
        // and an absolute path would print their disk's layout into every element.
        marks: developing ? relative(resolve(root), file).split(sep).join("/") : undefined,
      });
    } catch (error) {
      if (!(error instanceof CssBlockError)) throw error;
      /**
       * Vite reads `id` and `loc` off a thrown error to print the frame with a caret under it, so
       * a refusal arrives as a position in the author's file rather than as a stack trace.
       *
       * **`loc.column` is 0-based, and it had to be measured.** The type says `column: number` and
       * nothing else, and Vite echoes whatever it is given — so a wrong base is a caret one
       * character off and no error anywhere. Measured on a real parse error at a known position:
       * `@` on 1-based column 20 was reported as `1:19`, with the caret under it. Positions here
       * are 1-based, the way an editor counts, so this is where they convert.
       */
      throw Object.assign(new Error(error.message), {
        id: error.filename,
        loc: { line: error.line, column: error.column - 1 },
      });
    }

    if (result === undefined) {
      compiled.delete(file);
      if (styled.has(file)) {
        styled.delete(file);
        sheet.add(file, []);
      }
      return undefined;
    }

    styled.add(file);
    /**
     * Only this file's CSS can have moved.
     *
     * A file serves every rule it names, so one file's edit cannot change what another file serves
     * — and its own stylesheet is reloaded along with the JavaScript Vite has just read.
     */
    sheet.add(file, result.blocks, { ...result.variables, ...knownOutside(config) });
    compiled.set(file, { source: code, config, result });
    return result;
  }

  /** What both hot-update hooks do. See where they are returned for why there are two of them. */
  async function recompile(this: unknown, context: HotUpdate): Promise<ModulesBack> {
    const file = context.file;
    if (basename(file) === "ramonda.css.ts") {
      await reconfigure(file, context);
      // The default, as before the watch: a module that really imports the config still gets its update
      // (round 5). A module that only has a block is not sent one, because a config inside the root is
      // never handed to `addWatchFile` — see `watchConfigs` in the transform.
      return undefined;
    }
    if (!fileMayHoldABlock(file) || file.includes("node_modules")) return undefined;

    const code = await context.read();
    /**
     * Saved during its first request: the browser is about to get the old JavaScript, and nothing would tell it.
     * Vite sends no update for a module it has not finished reading, and a stylesheet made from the new text
     * would not define the old classes. Asked before the text is: the old one may hold a block nothing here saw.
     */
    const environment = (this as { environment?: EnvironmentLike } | undefined)?.environment;
    const key = inEnvironment(this, file);
    const own = environment?.moduleGraph?.getModuleById(file);
    const firstRequest =
      environment?.name === "client" &&
      own !== undefined &&
      own.isSelfAccepting === undefined &&
      !reloadedFor.has(key) &&
      firstRead.has(key) &&
      firstRead.get(key) !== code;
    // A file that has never held a block, and does not now, has nothing here to be stale.
    if (!firstRequest && !styled.has(file) && !mayHoldABlock(code)) return undefined;

    answeredFor.set(file, code);
    try {
      compile(file, code);
    } catch {
      // Swallowed on purpose — see the hooks. The memo still holds the last compile that worked,
      // and its source is not this one, so the transform will compile again and report.
    }

    /**
     * The file's stylesheet goes out with the file, because Vite no longer finds it on its own.
     *
     * While the id was `Card.tsx?ramonda-css.css` Vite filed the stylesheet under `Card.tsx`, and a
     * save of that file updated both. Under `Card.tsx.ramonda-css.css` — see {@link SUFFIX} — it is a
     * module of its own, and measured, every save served the previous save's rules. Read from the
     * graph of the environment being updated, which is the one `hotUpdate` runs for; a stylesheet
     * nothing has asked for yet is not in it, and the first request will be served fresh anyway.
     */
    const graph =
      (this as { environment?: { moduleGraph?: ModuleGraphLike } } | undefined)?.environment?.moduleGraph ??
      context.server?.moduleGraph;
    const sheetModule = graph?.getModuleById(file + SUFFIX);
    /**
     * A request under way now began with the old text, and its answer must not be the one Vite keeps.
     *
     * Vite drops such an answer when the module was INVALIDATED after the request began. The update it
     * makes of a save is dated separately and not compared (`lastHMRTimestamp`, in Vite 7 and 8), so the old
     * stylesheet, or the old class names, stood until the next save. Invalidating here is what dates it.
     */
    for (const each of [...(context.modules ?? []), sheetModule]) {
      if (each !== undefined && each !== null) graph?.invalidateModule(each as never);
    }
    if (firstRequest) {
      reloadedFor.add(key);
      environment?.hot?.send({ type: "full-reload", triggeredBy: file });
    }
    if (sheetModule === undefined || sheetModule === null || context.modules === undefined) return undefined;
    return [...context.modules, sheetModule] as never[];
  }

  /**
   * The project's config was SAVED, so everything it decided has to be decided again.
   *
   * `recompile` takes files that hold a block, and a config holds none. Without this, measured on a
   * running server, both halves are stale and both are silent:
   *
   * - `css-system/tokens.css` is written by `buildStart` and never again, so a token changed from
   *   `16px` to `40px` still served `16px`. It is a plain stylesheet the project imports once —
   *   nothing else was ever going to regenerate it.
   * - every already-compiled file kept the rules the OLD config gave it, so a narrowed `units` or a
   *   property switched off was not enforced until each file happened to be touched.
   *
   * The config is the file this package tells people to edit, so that is the one save that must not
   * be dropped.
   *
   * A config that does not READ is swallowed, exactly as a block that does not compile is on the
   * line below: a half-typed config is what one looks like for most of the time it is being edited,
   * and the transform reports it properly the moment anything asks for a file.
   */
  async function reconfigure(file: string, context: HotUpdate): Promise<void> {
    try {
      forgetGenerated();
      // Not for a PACKAGE's config: a package's own module comes from the package's own run, and the app
      // writing into it is what step 2 decided against. Its save still drops what it decided. Any other
      // config — the app's, or a nested one with tokens of its own — is written as before (round 2).
      // So a package that moved to `needs` keeps its old files until its own codegen runs: its old
      // sheet is never imported (`variablesSheetFor`), and docs/style-blocks/package.md says where to run it.
      const isPackage = resolve(file) !== findConfig(resolve(root)) && configFor(file)?.needs !== undefined;
      if (!isPackage) writeGenerated(dirname(file), ts);
    } catch {
      // Swallowed on purpose — see above. Nothing is invalidated, because nothing could be read.
      return;
    }

    /**
     * Every compiled file is DROPPED rather than recompiled here.
     *
     * Recompiling would mean deciding what to do with one that no longer compiles, in a hook whose
     * errors are swallowed — which is how a fault becomes invisible. Dropping is the same shape the
     * memo already has for a source save: the next transform compiles against the new config and
     * reports at the author's own line, which is where a diagnostic belongs.
     */
    for (const each of compiled.keys()) compiled.delete(each);

    const graph = context.server?.moduleGraph;
    if (graph === undefined) return;
    for (const each of new Set([...styled, ...proved])) {
      const found = graph.getModuleById(each);
      if (found !== undefined && found !== null) graph.invalidateModule(found as never);
    }
  }

  /**
   * A file as the dependency scan needs it: parseable, with its imports. Only that, because all the
   * scan wants is the imports; a block the real transform would refuse is left alone rather than
   * thrown from, since a scan is not where an author should meet a diagnostic.
   */
  const scanned = (path: string): { code: string; loader: string } | null => {
    let source: string;
    try {
      source = readFileSync(path, "utf8");
    } catch {
      return null;
    }
    if (!mayHoldABlock(source)) return null;

    try {
      const result = transform(source, { filename: path, runtime: options.runtime, read: readModule });
      return result === undefined ? null : { code: result.code, loader: loaderFor(path) };
    } catch {
      // The real transform reports it, at the author's own line. Twice is worse.
      return null;
    }
  };

  return {
    name: "ramonda-css",

    /**
     * Codegen, run once before anything is resolved.
     *
     * **Before**, because user code IMPORTS the generated module: run it lazily on the first file and
     * that import has already failed. So it happens at the start of the build, from the directory the
     * bundler was invoked in.
     *
     * From the project ROOT Vite reported, not from the process's directory — everything else here
     * finds a config by walking up from the FILE, which is what makes a monorepo work, and this is
     * the one question with no file to ask about. Vite is the thing that knows, so it is asked.
     */
    buildStart() {
      writeGenerated(root, ts);
    },

    /**
     * The dependency SCAN is a second pass, and it never sees this plugin.
     *
     * Vite pre-bundles a project's dependencies by walking its entries with **esbuild**, and that
     * walk has its own plugin list — `transform` above is Rollup's and is not consulted. Without
     * this, `pnpm dev` fails the scan with *Expected identifier but found "@"* on every file
     * holding a block — then *Skipping dependency pre-bundling*, so every bare import is served
     * unbundled and the page loads hundreds of modules or breaks outright.
     *
     * So the same transform is handed to it here. It only has to make the file PARSE, because all
     * the scan wants is the imports; a block that the real transform would refuse is left alone
     * rather than thrown from, since a scan is not where an author should meet a diagnostic.
     */
    config(userConfig, environment) {
      // Vite's own `isProduction` is exactly this, and it is the answer a config asks for.
      production = environment?.mode === "production";
      developing = environment?.command === "serve" && environment.mode !== "test" && process.env.VITEST === undefined;
      building = environment?.command === "build";
      // The project's root, for the one question with no file to ask about — see `buildStart`.
      root = (userConfig as { root?: string } | undefined)?.root ?? root;
      /**
       * A stylesheet's source map reaches the browser only with `css.devSourcemap`, which Vite leaves
       * off. Turned on for the dev server unless the project said otherwise, so a browser's style
       * panel names the `.tsx` line beside each rule — see `load`.
       */
      const devSourcemap = (userConfig as { css?: { devSourcemap?: boolean } } | undefined)?.css?.devSourcemap;
      /**
       * Vite 8.4 moved it to `dev.sourcemap.css`, and warns on every start about the old option — a
       * warning about a setting the project never wrote. Vite 8.3 has no `dev.sourcemap.css` and reads
       * only `css.devSourcemap` (measured on 8.3.4), so the version decides, not only the major. A missing
       * `js` keeps its default of `true` (measured on 8.4.1).
       */
      const devMaps = (userConfig as { dev?: { sourcemap?: unknown } } | undefined)?.dev?.sourcemap;
      const mapsSaid = devSourcemap !== undefined || devMaps !== undefined;
      /**
       * Vite 8 walks the entries with Rolldown, and reads `esbuildOptions` only to translate it, with
       * a warning on every start. So each is handed the scan in its own shape. The version is Vite's
       * own `this.meta.viteVersion`; a caller that sets none is answered as Vite 7 — the same answer,
       * read the same way, as `@ramonda/build`'s plugin gives for its transform. Neither package
       * depends on the other, so it is a second copy, and the two must keep agreeing.
       */
      const version = (this as { meta?: { viteVersion?: string } } | undefined)?.meta?.viteVersion;
      const major = Number.parseInt(version ?? "7", 10);
      const minor = Number.parseInt((version ?? "7.0").split(".")[1] ?? "0", 10);
      const devMapsOption = major > 8 || (major === 8 && minor >= 4);
      const optimizeDeps =
        major >= 8
          ? {
              rolldownOptions: {
                plugins: [
                  {
                    name: "ramonda-css:scan",
                    load: {
                      filter: { id: SCRIPT },
                      handler(id: string) {
                        // A filter has to be a RegExp; the question every consumer asks is this.
                        if (!fileMayHoldABlock(id)) return null;
                        const result = scanned(id);
                        return result === null ? null : { code: result.code, moduleType: result.loader };
                      },
                    },
                  },
                ],
              },
            }
          : {
              esbuildOptions: {
                plugins: [
                  {
                    name: "ramonda-css:scan",
                    setup(build: ScanBuild) {
                      build.onLoad({ filter: SCRIPT }, (args: { path: string }) => {
                        if (!fileMayHoldABlock(args.path)) return null;
                        const result = scanned(args.path);
                        return result === null ? null : { contents: result.code, loader: result.loader };
                      });
                    },
                  },
                ],
              },
            };
      return {
        ...(mapsSaid ? {} : devMapsOption ? { dev: { sourcemap: { css: true } } } : { css: { devSourcemap: true } }),
        optimizeDeps,
      };
    },
    /** See the note above: this is what puts the transform before esbuild. Measured, not assumed. */
    enforce: "pre",

    /**
     * Claimed here, or Vite tries to read `Card.tsx.ramonda-css.css` off the disk and fails. The
     * name is returned unchanged because it already carries the real path, which is what makes the
     * graph put the stylesheet beside the file it belongs to.
     */
    resolveId(id) {
      return id.endsWith(SUFFIX) ? id : null;
    },

    /**
     * A file's stylesheet — and in development its source map, which points each rule at the
     * declaration that wrote it. The file's text goes into the map, so the browser shows it without
     * asking the server for a path it may not serve. A build writes one sheet and needs neither.
     */
    load(id, options) {
      if (!id.endsWith(SUFFIX)) {
        if (production || building || !fileMayHoldABlock(id) || id.includes("node_modules")) return null;
        const own = (this as { environment?: EnvironmentLike } | undefined)?.environment?.moduleGraph?.getModuleById(
          id,
        );
        const text = own?.isSelfAccepting === undefined ? onDisk(id) : undefined;
        if (text !== undefined) firstRead.set(inEnvironment(this, id, options), text);
        return null;
      }
      const file = id.slice(0, -SUFFIX.length);
      if (production || building) return sheet.cssFor(file);
      /**
       * Only a file the transform was handed is read. Its text goes into the map, and this address is the
       * browser's to write: measured, `/any/path.ramonda-css.css` answered with that file's text, from outside
       * the project too, where Vite's own `server.fs` rules refuse it. A file never compiled has no rules.
       */
      if (!transformed.has(file)) return sheet.cssFor(file);
      const content = onDisk(file);
      const key = inEnvironment(this, file, options);
      if (content === undefined || content === "" || handed.get(key)?.has(content)) return served(key, file, content);
      /**
       * Not handed to the transform yet, so the file's JavaScript goes first: it says whether an earlier
       * plugin rewrites this text. A browser asks for both at once after a save, and the stylesheet used to
       * be answered before that was known. No file's transform waits for its stylesheet, so this ends.
       */
      const environment = (this as { environment?: EnvironmentLike } | undefined)?.environment;
      const url = environment?.moduleGraph?.getModuleById(file)?.url;
      if (url === undefined || environment?.transformRequest === undefined) return served(key, file, content);
      return environment.transformRequest(url).then(
        // Read again: the file may have been saved while its JavaScript was on the way.
        () => served(key, file, onDisk(file)),
        () => served(key, file, onDisk(file)),
      );
    },

    /**
     * `order: "pre"` puts it before every other transform, `@ramonda/build`'s JSX compiler's too: what it
     * rewrites is syntax no JavaScript parser reads, so a compiler that came first would find nothing
     * it can parse and leave the whole file to the JSX transform.
     */
    transform: {
      order: "pre",
      handler(this: unknown, code, id, options) {
        // Our own stylesheet, coming back round. Read by `load` and never transformed.
        if (id.endsWith(SUFFIX)) return null;

        const file = id.split("?")[0];
        if (file.endsWith(".css") && !file.includes("node_modules") && !id.startsWith("\0")) {
          checkStylesheet(file, code);
          return null;
        }
        // A query string is Vite's — `?used`, `?v=hash`, `?worker`. A file skipped because of one is a
        // file whose blocks silently do not compile.
        if (!fileMayHoldABlock(file) || file.includes("node_modules") || id.startsWith("\0")) return null;

        /**
         * The configs this file is decided against — its own, and the app's — handed to Vite to watch
         * when they are outside its root.
         *
         * Vite watches its root, and a package in a monorepo is usually outside it — so a save of the
         * package's `ramonda.css.ts` reached nothing, and a need it added was not proved until the file
         * happened to be saved. A watched file's save comes to `hotUpdate` like any other, and from
         * there to `reconfigure`. Before compiling, because a block that no longer compiles is the one
         * a fixed config must reach.
         *
         * Measured on a dev server with its real watcher, root in `apps/web` and the package beside it:
         * a save of the package's config reached `hotUpdate` with this, and nothing without it.
         */
        const watchConfigs = () => {
          const addWatchFile = (this as { addWatchFile?: (file: string) => void } | undefined)?.addWatchFile;
          if (addWatchFile === undefined) return;
          for (const one of new Set([findConfig(dirname(file)), findConfig(resolve(root))])) {
            // Only outside the root. Vite watches its root itself, and a config added here becomes a
            // dependency in the graph: its save went on to every module with a block, an update payload
            // each, where there had been none (round 3, measured on a real server).
            if (one !== undefined && relative(resolve(root), one).startsWith("..")) addWatchFile.call(this, one);
          }
        };
        if (mayHoldABlock(code)) watchConfigs();
        transformed.add(file);
        noteHanded(inEnvironment(this, file, options), code);

        let result: ReturnType<typeof compile>;
        try {
          result = compile(file, code);
        } catch (error) {
          // A config that does not read throws here, before any proof — and fixing it must still reach
          // this file, outside Vite's root for a package (round 3).
          if (error instanceof ConfigError) watchConfigs();
          // Refused, so no answer is on its way: a save of it is Vite's to handle, as any broken file's is.
          firstRead.delete(inEnvironment(this, file, options));
          throw error;
        }
        // A package's needs, proved against the app's config: unmet, the build stops (DESIGN.md, rule 2).
        // Kept, so a saved config drops it as it drops a file with a block (review round 3).
        // Kept before it can throw: a file that FAILED is the one a fixed config must drop (review round 9).
        proved.add(file);
        try {
          if (!proveNeedsFor(file, configFor(file), code, result !== undefined, configFor, root)) proved.delete(file);
        } catch (error) {
          // Refused, as above.
          firstRead.delete(inEnvironment(this, file, options));
          throw error;
        } finally {
          if (proved.has(file) && !mayHoldABlock(code)) watchConfigs();
        }
        if (result === undefined) return null;

        /**
         * The import that carries this file's rules, appended rather than prepended: the CSS is applied
         * to elements this module creates, and a stylesheet's own position in the file decides nothing
         * about that. Appending leaves every source position — and therefore the map — untouched.
         */
        const own = sheet.cssFor(file);
        /**
         * The import that carries the project's declared TOKENS, beside the one carrying its rules.
         *
         * The generated `:root` is written to disk, and with nothing importing it
         * `var(--color-accent-main)` resolves to its registered initial value and nothing else:
         * correct classes, unstyled page.
         *
         * Emitted beside the block import rather than asked of the project, for the same reason
         * codegen runs itself: a line a project has to remember is a line most projects will not
         * have. Both bundlers dedupe an import by path, so the declarations arrive once however many
         * modules ask for them.
         */
        const declared = variablesSheetFor(file, configFor, root);
        const code2 =
          own === ""
            ? result.code
            : `${result.code}\n` +
              `${declared === undefined ? "" : `import ${JSON.stringify(declared)};\n`}` +
              `import ${JSON.stringify(file + SUFFIX)};\n`;

        return { code: code2, map: forVite(result.map) };
      },
    },

    /**
     * The sheet is made fresh HERE, before either module is served.
     *
     * Measured on a real dev server: a save left the stylesheet exactly one save behind, every time.
     * A save invalidates both the file and its stylesheet — Vite sends both in one update payload —
     * and the client fetches them together. `load` answers the stylesheet out of the sheet, which is
     * a string in a Map; the file has to run the compiler. So the stylesheet always wins the race
     * and is served from a sheet still holding the PREVIOUS save's blocks, which Vite then caches.
     * The page keeps the old rules until the next save, and the class the JavaScript names is in no
     * stylesheet at all.
     *
     * Declaring the dependency was tried first and does not work in dev: `this.load({ id: file })`
     * runs the plugin container's `load` hooks, and reading a source file off the disk is not one of
     * them — so the code comes back null, the transform never runs, and the sheet is untouched.
     *
     * This is not a second answer to "what does this file compile to". {@link compile} is the one
     * answer and it remembers what it was given, so the file's own `transform` reuses what this left
     * behind rather than compiling again. A refusal is swallowed, because this is not where an author
     * should meet a diagnostic — the transform reports it at their line, moments later, and Vite
     * turns a throw from here into a SECOND overlay saying the same thing.
     *
     * Under both names, because Vite 6 renamed the hook to `hotUpdate` and Vite 5 only has the old
     * one. Vite calls `hotUpdate` when a plugin has it and `handleHotUpdate` when it does not, so
     * exactly one of these runs — and they are one function, not two answers.
     */
    handleHotUpdate: recompile,
    hotUpdate: recompile,

    /**
     * What came back from post-processing, checked against what the sheet promised.
     *
     * The failure this catches is invisible by construction: the class name is written into the
     * emitted JavaScript, so a minifier that renames or drops a rule ships a page pointing at a
     * class that is not in the stylesheet. Nothing throws, the page renders unstyled, and there is
     * nothing to blame it on. Merging is allowed and keeps the name — `.a,.r-… { … }` — so the
     * question is only whether the name survived, which is what a rename or a drop destroys and
     * nothing else does.
     *
     * **Every CSS asset at once, and none is not a failure.** A rule may land in any chunk, so the
     * check is against the concatenation. And a build that emitted no stylesheet at all is not
     * evidence of anything — an SSR build is the ordinary case, where the client build is what
     * writes the CSS — so there is nothing to check rather than everything to report.
     *
     * **The variables are asked about first, and that is not the same question.** It is about what
     * the source READS, so it holds whether or not an asset was emitted — and asked after the
     * return above, a build with no stylesheet would skip it while the esbuild adapter did not.
     */
    generateBundle(_options, bundle) {
      // Every file is in, so the question no single file can answer is answerable now.
      sheet.verifyVariables();

      const sheets = Object.values(bundle).filter(
        (output) => output.type === "asset" && typeof output.source === "string" && output.fileName?.endsWith(".css"),
      );
      if (sheets.length === 0) return;

      sheet.verify(
        sheets.map((output) => output.source as string).join("\n"),
        sheets.map((output) => output.fileName).join(", "),
      );
    },
  };
}
