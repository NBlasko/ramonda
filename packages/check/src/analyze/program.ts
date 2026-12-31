import { resolve, sep, dirname } from "node:path";
import ts from "typescript";
import { DOM_STUB_FILE, isTheDomLib } from "../rules/platform";
import { fileMayHoldABlock, mayHoldABlock, virtualFile } from "@ramonda/css/compiler";
import { domStub } from "../domStub";

/**
 * Builds the program the rules read: the project's own files, any held in memory, and the DOM as `domStub` has it.
 */

/** A path as the compiler spells it — absolute, forward slashes — so a caller's spelling finds it. */
export function samePath(path: string): string {
  return resolve(path).split(sep).join("/");
}

/**
 * A compiler host that serves the virtual reading of any file holding a style block.
 *
 * The file NAME is unchanged, so every import resolves from where the file really is and nothing
 * about module resolution moves. `@ramonda/check` may depend on `@ramonda/css`; the forbidden
 * direction is the other one, and it stays forbidden.
 *
 * `standIns`: the DOM as the rules read it — `domStub`'s stand-ins in place of the DOM lib. Off for the
 * program module weight is measured on, which is the project's own type check and reads the real DOM.
 */
export function overlayHost(
  options: ts.CompilerOptions,
  inMemory: ReadonlyMap<string, string> = new Map(),
  standIns = true,
): ts.CompilerHost {
  const host = ts.createCompilerHost(options);
  // "The disk" below is the disk with the caller's in-memory files laid over it — see `AnalyzeOptions`.
  const fromDisk = host.readFile.bind(host);
  const readFromDisk = (fileName: string) => inMemory.get(samePath(fileName)) ?? fromDisk(fileName);
  const fromDiskSource = host.getSourceFile.bind(host);
  const sourceFromDisk: typeof fromDiskSource = (fileName, language, onError, shouldCreate) => {
    const text = inMemory.get(samePath(fileName));
    return text === undefined
      ? fromDiskSource(fileName, language, onError, shouldCreate)
      : ts.createSourceFile(fileName, text, language, true);
  };
  // The DOM's stand-ins, a file no disk holds — see `createProgram`.
  const exists = host.fileExists.bind(host);
  host.fileExists = (fileName) => fileName === DOM_STUB_FILE || inMemory.has(samePath(fileName)) || exists(fileName);

  /**
   * Text → its virtual copy, or `undefined` when the file holds no block. One read per file.
   *
   * **The name is asked before the text**, and it is the same question the compiler's own consumers
   * ask — see `fileMayHoldABlock`. Measured on `apps/docs`: this host is handed 724 files and 9.4 MB,
   * of which 171 are declaration files worth 3.8 MB — 40% of everything read, for a syntax that
   * cannot appear in one. Twelve files in the whole program even contain `@@`.
   */
  const virtual = (fileName: string): string | undefined => {
    if (!fileMayHoldABlock(fileName)) return undefined;
    const text = readFromDisk(fileName);
    if (text === undefined || !mayHoldABlock(text)) return undefined;
    return virtualFile(text, { tolerant: true })?.code;
  };

  host.readFile = (fileName) =>
    fileName === DOM_STUB_FILE ? domStub() : (virtual(fileName) ?? readFromDisk(fileName));
  host.getSourceFile = (fileName, language, onError, shouldCreate) => {
    if (fileName === DOM_STUB_FILE) return domStubFile(language);
    // The DOM lib a file asks for itself — `/// <reference lib="dom" />` — read as nothing: the stand-ins
    // are the DOM here, and both at once would merge every interface with its stand-in.
    if (standIns && isTheDomLib(fileName)) return ts.createSourceFile(fileName, "", language, true);
    const code = virtual(fileName);
    return code === undefined
      ? sourceFromDisk(fileName, language, onError, shouldCreate)
      : ts.createSourceFile(fileName, code, language, true, ts.ScriptKind.TSX);
  };

  return host;
}

/** The stand-ins, parsed once for each language version: every program in a process shares them. */
export const domStubFiles = new Map<ts.ScriptTarget, ts.SourceFile>();

export function domStubFile(language: ts.ScriptTarget | ts.CreateSourceFileOptions): ts.SourceFile {
  const version = typeof language === "object" ? language.languageVersion : language;
  let file = domStubFiles.get(version);
  if (file === undefined) {
    file = ts.createSourceFile(DOM_STUB_FILE, domStub(), language, true);
    domStubFiles.set(version, file);
  }
  return file;
}

/**
 * The project's program. `for` says who reads it:
 *
 * - `"rules"` — the narrowed program the rules need, which is the cheaper one; see `options` below.
 * - `"weight"` — the program the project's own type check builds: its lib, its `@types`. Module weight
 *   is a share of THAT check, and the narrowed one is a different check — measured on a trial app,
 *   its heaviest module came to 69% there and 89% in its own (`DESIGN-module-weight.md`).
 *
 * Everything else is the same for both: the tsconfig, the files handed in memory, and style blocks
 * turned into TSX before the compiler sees them.
 */
export function createProgram(
  tsconfigPath: string,
  files: Readonly<Record<string, string>> = {},
  for_: "rules" | "weight" = "rules",
): {
  program: ts.Program;
  notes: string[];
} {
  const inMemory = new Map(Object.entries(files).map(([path, text]) => [samePath(path), text]));
  const notes: string[] = [];
  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (configFile.error) {
    throw new Error(`[ramonda-check] could not read ${tsconfigPath}: ${configFile.error.messageText}`);
  }
  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    // The tsconfig's own directory, which every relative path in it resolves against.
    //
    // This was `tsconfigPath.replace(/[^/\\]+$/, "")`, and CodeQL was right about it: on a path
    // whose last character IS a separator, `[^/\\]+$` can never match, so the engine retries from
    // every position and backtracks the whole run each time. Measured: 60k characters took 3.5s
    // and 120k took 15s — quadratic, plainly. Nobody types a path like that, but a one-line
    // regex is not worth defending when the standard library names the operation exactly.
    dirname(tsconfigPath),
    undefined,
    tsconfigPath,
  );
  for (const error of parsed.errors) notes.push(String(ts.flattenDiagnosticMessageText(error.messageText, " ")));
  const program = ts.createProgram({
    // A file handed in memory is part of the project whether or not the disk has it yet.
    rootNames: [...new Set([...parsed.fileNames, ...inMemory.keys()]), ...(for_ === "rules" ? [DOM_STUB_FILE] : [])],
    /**
     * The host, with `@@( … )` style blocks turned into TSX before the compiler sees them.
     *
     * **Not optional, and the failure is silence.** `ramonda-check` reads the author's source, and
     * the block's syntax is not TypeScript — so the parser gives up at it and error-recovers, and
     * every rule that walks the tree below that point simply finds less. Measured with this CLI, the
     * same component differing only in where the block sits among the attributes:
     *
     * ```
     * block LAST  :  half-built-keyboard-path  positive-tabindex  unnamed-image
     * block FIRST :  unnamed-image
     * ```
     *
     * Two accessibility faults gone, and the run looks exactly as healthy either way. A report that
     * is trusted and quietly incomplete is worse than none — and the certificate lands on the same
     * requirement, because `complete` fails on a reference the parser threw away.
     *
     * The virtual reading is TOLERANT: a checker's job is to report what it can see, and a block
     * half-written in an editor's buffer is not a reason to stop analysing the file it is in. Whether
     * the block itself is well formed is `ramonda-css`'s answer, and it is the one that fails a build.
     */
    host: overlayHost(parsed.options, inMemory, for_ === "rules"),
    /**
     * The project's own options, with the language's lib in place of whatever lib it names, and no
     * `@types/*`.
     *
     * Most rules ask the checker two things — `getSymbolAtLocation` and `getAliasedSymbol` — binder
     * work over the files it walks. The questions about a TYPE (`formValue`, `formReset`, `formCast`,
     * `typeLiterals` — see `Resolver`) need what core's and the form's declarations name: the
     * language's lib, and the DOM's names. Not the DOM lib, which is 2.3 MB of parsing for contents
     * the answer never reads — each of its names is a distinct stand-in instead, `domStub`, the extra
     * root file above. `@types/*` packages a project happens to have installed are parsing for nothing.
     * `ramonda-check` runs FIRST in an app's `build`, so what it parses is added to every build.
     *
     * Measured 2026-10-28 on a Linux laptop (Ryzen 5 2500U, 8 threads, Node 24.15), the median of five
     * runs against the same run with `noLib`: +0.16 to +0.26 s on each of this repo's four apps, from
     * the smallest to the docs app — the lib's cost, the same whatever the app's size.
     *
     * The program reports errors about whatever the stand-ins leave out. Nothing here reads
     * diagnostics: the analyzer's job is to say which context has no provider, and a project
     * that does not compile is `tsc`'s news to break, not this tool's.
     */
    options:
      for_ === "rules" ? { ...parsed.options, noLib: false, lib: ["lib.esnext.d.ts"], types: [] } : parsed.options,
  });
  return { program, notes };
}
