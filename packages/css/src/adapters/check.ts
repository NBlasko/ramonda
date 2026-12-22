import { existsSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import ts from "typescript";
import { CssBlockError } from "../compiler/errors";
import { REPLACED_CODES, SPEAKS_OVER_TYPES, VALUE_ONLY, spellingSaid } from "../compiler/rules";
import { Sheet, containerMessageFor, messageFor } from "../compiler/sheet";
import { type Ignored, ignoredIn, isIgnored } from "../compiler/ignore";
import { checkedSource } from "../compiler/source";
import { blockSpans, insideBlock } from "../compiler/blockSpans";
import { type Span } from "../compiler/read";
import { positionOf } from "../compiler/errors";
import { ConfigError, knownOutside, configReader, environmentOf } from "../config/config";
import { findConfig } from "../config/config";
import { propertiesFor, readsItsTokens, writeGenerated } from "../config/generate";
import { unmetNeeds } from "../config/proof";
import { readModule } from "./modules";
import { checkTemplates } from "../compiler/rules";
import { fileMayHoldABlock, mayHoldABlock } from "../compiler/scan";
import { TYPED_RULES, registeredNeverSet, typedFindings } from "../compiler/typed";
import { refusedAsUnknown } from "../compiler/declaredSet";
import type { RegisteredSite } from "../compiler/variables";
import { type VirtualFile, virtualFile } from "../compiler/virtual";

/**
 * Type-checking a whole project whose source TypeScript cannot parse.
 *
 * **Without this, the type safety is a claim about editors rather than about CI.** An editor plugin
 * is a convenience; a command that exits non-zero is what makes a wrong style block stop a build,
 * and it is the same three moves the virtual file already makes — write it, hand it to `tsc`, map
 * each diagnostic home — applied to every file a tsconfig names instead of to one string.
 *
 * ## It reports everything, not only the blocks
 *
 * A project using this syntax **cannot run plain `tsc`**: the compiler refuses the file at the parse
 * step. So this is that project's `tsc`, and a report that quietly dropped every ordinary type error
 * would be worse than no report — it would look like a passing check on a program nothing checked.
 *
 * ## The one scaffolding diagnostic that is not dropped
 *
 * A diagnostic that maps nowhere belongs to the file this wrote, and a caller drops it — except in
 * the PREAMBLE. That line declares the helper against `CssBlockShape`, and if the shape cannot be
 * resolved — the package not installed, `paths` not set, the export renamed — then every block is
 * `any`, nothing is checked, and dropping the one diagnostic that says so turns a broken setup into
 * a passing run. It is reported once, whatever the project's size.
 *
 * ## A block it cannot read stops everything
 *
 * A refusal is a syntax error, and a compiler does not type-check a program it could not parse.
 * Reporting it and carrying on would mean either serving the unreadable file to `tsc` — a cascade of
 * parse errors nobody wrote — or serving a stub, which turns one real fault into a screen of
 * "has no exported member". So a refusal is reported alone, and the type check does not run.
 */

export interface CheckOptions {
  /** Where the block shape is imported from. A test points this at a fixture. */
  readonly properties?: string;
  /**
   * Files by absolute path, read from here instead of the disk — a new file joins the project, an
   * existing one is replaced. Nothing is written.
   *
   * For the MCP server's `check_code`, which asks about a file an agent has not saved yet. An
   * import a block makes is still read from the disk: one file is what is being asked about.
   */
  readonly files?: Readonly<Record<string, string>>;
  /**
   * Type-check only these files, by absolute path. Every file is still read — a block's variables
   * and a module's types come from the rest — but only these are checked.
   *
   * For `check_code`, which asks about one file: the whole program's type check took 6.1 s on the
   * docs app, on every question an agent asked.
   */
  readonly only?: readonly string[];
  /**
   * Codegen for the tsconfig's OWN project, run before its first file is read. Only that project is
   * written: a workspace package the app reaches is somebody else's, and a stale or missing module
   * there is said (`generated-module-stale`) rather than rewritten — see `generateFor`. A caller that
   * writes nothing (`check_code`) leaves it out, and its own module is asked about the same way.
   */
  readonly generate?: (directory: string) => unknown;
}

export interface Finding {
  /** Absolute, the way a compiler prints it. */
  readonly file: string;
  /** 1-based, the way an editor counts. */
  readonly line: number;
  readonly column: number;
  /**
   * The TypeScript code, `0` for a block this could not read, or the CSS rule's own id.
   *
   * Two kinds of finding in one list on purpose: an author reads a file, not a tool, and a property
   * typo beside a type error is one list of things to fix.
   */
  readonly code: number | string;
  readonly message: string;
}

export interface Report {
  /** Files the tsconfig named. */
  readonly files: number;
  /** How many of them carry at least one block. */
  readonly styled: number;
  readonly findings: readonly Finding[];
  /**
   * The blocks that could not be READ, which is a subset of {@link Report.findings}.
   *
   * Separate because they and the rest are different claims. A refusal means the parser gave up on
   * one block, so no virtual file exists for its module and nothing in the program was type-checked.
   * What ELSE is in `findings` then comes from files that read perfectly, and is as true as it ever
   * was — see the return that keeps them.
   */
  readonly refusals: readonly Finding[];
  /** A block could not be read, so the file holding it was not type-checked. */
  readonly refused: boolean;
  /**
   * Every `ramonda-css-ignore` the run honoured, with the reason the author gave.
   *
   * Returned rather than swallowed, and printed on every run: an exemption is a decision, and a
   * decision nobody can see is a silence. A reason that stops being true is then one somebody meets
   * rather than one they would have to grep for.
   */
  readonly exempted: readonly { file: string; line: number; reason: string }[];
}

export function checkProject(tsconfig: string, options: CheckOptions = {}): Report {
  const configPath = resolve(tsconfig);
  const parsed = parseConfig(configPath);
  if ("findings" in parsed) return parsed;
  // The compiler's spelling of a path — absolute, forward slashes — so a caller's spelling finds it.
  const inMemory = new Map(
    Object.entries(options.files ?? {}).map(([path, text]) => [resolve(path).split(sep).join("/"), text]),
  );
  const fileNames = [...new Set([...parsed.fileNames, ...inMemory.keys()])];

  /**
   * The project's own settings, found from EACH FILE rather than once from beside the tsconfig.
   *
   * Not from the working directory — `ramonda-check` is run from wherever somebody happens to be,
   * and a config found relative to the shell would make the answer depend on where the command was
   * typed. But the tsconfig's directory is not right either: one tsconfig in a monorepo names files
   * in several packages, and a package's own `ramonda.css.ts` is the file the editor reads for
   * them. Anchored on the file, this tool and the editor cannot disagree. See {@link configReader}.
   */
  const configFor = configReader(ts, environmentOf());

  /** The overlay and the text it was built from, together — one lookup, and no half-set state. */
  const overlays = new Map<string, { virtual: VirtualFile; source: string }>();
  const refusals: Finding[] = [];
  /** What the CSS rules found — the faults the types deliberately cannot catch. */
  const css: Finding[] = [];
  /**
   * Files the compiler cannot parse because a block sits in a template literal.
   *
   * Nothing rewrites one, so `tsc` reads `@@(` as written and answers with six syntax errors about
   * the same character — none of which names the block. `block-in-a-template` names it, so the
   * compiler's word about that file is dropped, the way `inOrder` drops it wherever a rule of ours
   * has already spoken.
   */
  const unparseable = new Set<string>();
  /** Only the variables are wanted from it — see below. */
  const sheet = new Sheet();
  const sources = new Map<string, string>();
  /** What the author took responsibility for — see {@link Report.exempted}. */
  const exempted: { file: string; line: number; reason: string }[] = [];
  /** Each file's `ramonda-css-ignore` directives, kept because the TYPED rules run later. */
  const directives = new Map<string, readonly Ignored[]>();
  /**
   * The three halves of `registered-never-set`, gathered across every file because none of them is
   * a question one file can answer: a property is declared in one, read in another and set in a
   * third, and that is the ordinary shape of a theme rather than an unusual one.
   */
  const registered: { file: string; site: RegisteredSite }[] = [];
  const blockSets = new Set<string>();
  const readsRegistered = new Set<string>();

  /** Every file asked about, overlaid or not — so a file the program reaches is asked once. */
  const walked = new Set<string>();
  /** Setup faults, by message, so a project of any size reports each of them once. */
  const setup = new Map<string, Finding>();
  const settings = findConfig(dirname(configPath));
  const generated = new Set<string>();
  /**
   * Codegen for the project a file belongs to, or — for a caller that writes nothing — a word when a
   * reached package's generated module is not what its config says.
   *
   * Checked against a module that is missing or stale, a package's blocks read a need of the wrong
   * kind as "declare your tokens", or pass on types the config no longer has: the CLI and the MCP
   * gave different answers about the same file (step 2, review round 2). A module the `tsconfig`'s
   * own files use is the caller's step, as it always was — one `tsconfig` may name files under
   * several configs, so "the app's" is the files it names, not the config beside it. Those are walked
   * first, so a package whose config they share is already counted.
   */
  /** A reached package whose config cannot be read: said once, and its files are not walked. */
  const broken = new Set<string>();
  const brokenOwner = (fileName: string): boolean => {
    if (broken.size === 0) return false;
    const owner = findConfig(dirname(fileName));
    return owner !== undefined && broken.has(owner);
  };
  /** A broken owner whose `package-codegen-refused` was said — see `unsaid`. */
  const saidBroken = (fileName: string): boolean => {
    if (broken.size === 0) return false;
    const owner = findConfig(dirname(fileName));
    return owner !== undefined && broken.has(owner) && !unsaid.has(owner);
  };
  /**
   * `false` when the file belongs to a project whose config or codegen failed — said once, and its
   * files are not walked and not judged by the typed rules.
   *
   * **One rule, for every project but the tsconfig's own.** Its config is the caller's, and a fault
   * in it stops the check as it always did. Any other — a package the app reaches, or one whose files
   * a monorepo tsconfig names — is somebody else's: its `ConfigError`, or a write the filesystem
   * refuses (a read-only mount, a file held open), is one finding and the app's own findings still
   * come. Found piecemeal over review rounds 4–6, each round a new route to the same crash.
   */
  /** A broken owner's error, kept until a styled file of it makes it worth saying. */
  const unsaid = new Map<string, Error>();
  /** Owners whose generated module was asked about — once each, and only when it matters. */
  const probed = new Set<string>();
  /**
   * `styled`: the file holds a block or imports a generated module, so the module it reads matters.
   * A package reached only for an unstyled helper is not asked about: its module is none of this
   * check's business, and asking failed a fresh clone over a package the app uses no style from
   * (review round 17).
   */
  const generateFor = (fileName: string, styled = true): boolean => {
    const owner = findConfig(dirname(fileName));
    if (owner === undefined) return true;
    if (!generated.has(owner)) {
      generated.add(owner);
      // The tsconfig's own project: its codegen, when the caller writes, and its fault stops the check.
      if (owner === settings && options.generate !== undefined) {
        options.generate(dirname(owner));
        probed.add(owner);
        return true;
      }
      try {
        // Read first: a config that cannot be read fails here, not later inside a rule.
        configFor(fileName);
      } catch (error) {
        if (!(error instanceof ConfigError) && !isFileSystemError(error)) throw error;
        // The tsconfig's own config that cannot be READ stops the check, as it always did.
        if (owner === settings) throw error;
        broken.add(owner);
        unsaid.set(owner, error);
      }
    }
    if (broken.has(owner)) {
      /**
       * Said only once the app uses its styles: a package the app takes an unstyled helper from is
       * skipped without a word, its config none of this check's business (review round 18). It is
       * still READ first, because the typed rules would read it themselves and throw.
       */
      const error = unsaid.get(owner);
      if (error !== undefined && (styled || owner === settings)) {
        unsaid.delete(owner);
        refuse(owner, error);
      }
      return false;
    }
    // The tsconfig's own module is asked about whatever file came first; a package's only when it matters.
    if ((!styled && owner !== settings) || probed.has(owner)) return true;
    probed.add(owner);
    /**
     * The proof, rule 2 of DESIGN.md "A block in a package": every need of a package the app takes
     * styles from is declared in the app's config, with a kind that meets it. Asked of the shared
     * `unmetNeeds`, so this check and both build plugins give one answer. Only when the tsconfig's
     * own config is an app's: a package's own check has no app to prove against.
     */
    if (settings !== undefined && owner !== settings) {
      const pkg = configFor(fileName);
      const app = pkg.needs === undefined ? undefined : configFor(settings);
      if (app !== undefined && app.needs === undefined) {
        for (const message of unmetNeeds(pkg, owner, app, settings)) {
          setup.set(message, { file: configPath, line: 1, column: 1, code: "unmet-need", message });
        }
      }
    }
    /**
     * **Only the tsconfig's own project is written.** Any other is somebody else's, and is only asked
     * about: writing into it needed a line around "ours", and every line drawn missed a real layout
     * (review rounds 15–16).
     *
     * And what is asked differs. The tsconfig's own module is built by this same `@ramonda/css`, so
     * any difference from what codegen would write is staleness. A package may be on another release
     * that writes another text, and running codegen there writes it again — a finding that never
     * clears (round 17). So a package's module is said only when it is MISSING, which no version
     * changes; a present one is the package's own check's to keep fresh.
     */
    try {
      const would = writeGenerated(dirname(owner), ts, { write: false }).files;
      const missing =
        owner === settings
          ? would.some((one) => one.changed)
          : would.some((one) => one.changed && one.removed !== true && !existsSync(one.path));
      if (!missing) return true;
    } catch (error) {
      if (!(error instanceof ConfigError) && !isFileSystemError(error)) throw error;
      // A refusal only codegen makes is a word, and the project's files are still checked: thrown,
      // it took the MCP's whole answer with it (review rounds 13–14).
      refuse(owner, error);
      return true;
    }
    /**
     * Said on the `tsconfig`, not on the package's config: a caller that keeps only the files it asked
     * about — the MCP's `check_code` — keeps the tsconfig's word, and dropped this one (review round 3).
     */
    const message =
      owner === settings
        ? `The generated module beside ${owner} is missing or older than the config, so this project's ` +
          `blocks were checked against types it does not say. Run \`ramonda-css codegen\` in ${dirname(owner)}.`
        : `The generated module beside ${owner} is missing, so this package's blocks cannot be checked. ` +
          `Run \`ramonda-css codegen\` in ${dirname(owner)} before the app's check.`;
    setup.set(message, { file: configPath, line: 1, column: 1, code: "generated-module-stale", message });
    return true;
  };
  /**
   * Its own code: a config that cannot be read, or a module codegen refuses to write, is not fixed by
   * running codegen again, and told it was stale an agent ran codegen in a loop (round 11).
   */
  const refuse = (owner: string, error: Error): void => {
    const refused = `${owner}: ${error.message}`;
    setup.set(refused, { file: configPath, line: 1, column: 1, code: "package-codegen-refused", message: refused });
  };
  const walk = (fileName: string): void => {
    walked.add(fileName);
    if (!fileMayHoldABlock(fileName)) {
      // A package's built declarations import its generated module too: codegen for it (round 12).
      if (DECLARATION.test(fileName)) {
        const text = ts.sys.readFile(fileName);
        generateFor(fileName, text !== undefined && readsItsTokens(text, fileName, findConfig(dirname(fileName))));
      }
      return;
    }
    const text = inMemory.get(fileName) ?? ts.sys.readFile(fileName);
    if (text === undefined) return;
    /**
     * Codegen for the file's project BEFORE asking whether it holds a block: a package the app reaches
     * only through a file that imports its generated module — `$space` read in plain `.ts` — needs it
     * as much as one with a block, and asked after, it got no codegen and no stale word (round 7).
     */
    if (!mayHoldABlock(text)) {
      generateFor(fileName, readsItsTokens(text, fileName, findConfig(dirname(fileName))));
      return;
    }

    try {
      if (!generateFor(fileName)) {
        // The one word is said; the seven syntax errors about the unread block would be noise.
        unparseable.add(fileName);
        return;
      }
      /**
       * **The same reader BOTH halves of this command use.**
       *
       * `Imported.read` says why it is injected: a virtual file that resolved less than the build
       * would type-check an expression the build never emits — and report a name the author was
       * right to write. Measured with the type half reading less, a file that compiles was refused
       * with *a hole cannot be a whole declaration … declared in this file* about a `@@property( …
       * )` declared in the module beside it — the CI gate refusing a shared theme.
       *
       * The `filename` goes with it: a relative specifier is resolved against the file holding the
       * import, so a reader with nothing to resolve against reads nothing.
       */
      /**
       * The project's OWN property map when it has generated one, and the shipped map otherwise.
       *
       * An explicit `properties` option still wins — a fixture, a wrapper's own — because a caller
       * that named one meant it.
       */
      const properties = options.properties ?? propertiesFor(fileName);
      /**
       * **A block inside a `${ … }` is asked about BEFORE the overlay**, because it produces no
       * site and so nothing downstream of one can see it. Asked after, the rule never runs and the
       * file goes to `tsc` as written: six syntax errors naming neither the block nor the line,
       * which is the sentence `block-in-a-template` exists to replace.
       */
      const inATemplate = checkTemplates(text).map((finding) => ({
        file: fileName,
        ...positionOf(text, finding.at),
        code: finding.rule,
        message: finding.message,
      }));
      css.push(...inATemplate);
      // The file cannot be parsed until the block moves, so every compiler diagnostic in it is about
      // the fault already named. The same trade `inOrder` makes wherever a rule of ours speaks first.
      if (inATemplate.length > 0) unparseable.add(fileName);

      const virtual = virtualFile(text, { properties, filename: fileName, read: readModule });
      // `mayHoldABlock` is allowed to say maybe — a string or a comment can hold the syntax, and
      // a file that turns out to hold no block needs no overlay.
      if (virtual !== undefined) {
        overlays.set(fileName, { virtual, source: text });
        const config = configFor(fileName);
        const walked = checkedSource(text, fileName, { read: readModule, config });
        css.push(
          ...walked.findings.map((finding) => ({
            file: fileName,
            ...positionOf(text, finding.at),
            code: finding.rule,
            message: finding.message,
          })),
        );
        sheet.add(fileName, [], { ...walked.variables, ...knownOutside(config) });
        for (const site of walked.registered) registered.push({ file: fileName, site });
        for (const name of walked.blockSets) blockSets.add(name);
        for (const name of walked.variables.readsRegistered ?? []) readsRegistered.add(name);
        sources.set(fileName, text);
        directives.set(fileName, walked.ignored);
        for (const one of walked.ignored) exempted.push({ file: fileName, line: one.line, reason: one.reason });
      }
    } catch (error) {
      // A refusal is ours and is reported. Anything else is a bug in this package and must not be
      // dressed up as one of the author's faults.
      if (!(error instanceof CssBlockError)) throw error;
      refusals.push({ file: fileName, line: error.line, column: error.column, code: 0, message: error.message });
    }
  };
  /**
   * The tsconfig's own codegen first, before any file and so before the first program: run when the
   * first file of its project was met, that could be a REACHED file — after the program had read the
   * old module, with nothing to make it read the new one (review round 19).
   */
  if (settings !== undefined && options.generate !== undefined) {
    generated.add(settings);
    probed.add(settings);
    options.generate(dirname(settings));
  }
  for (const fileName of fileNames) walk(fileName);

  /**
   * **The project's own `ramonda.css.ts` is type-checked, and a `tsconfig` will not have included
   * it.**
   *
   * `defineConfig` exists so that a config is checked as it is written — a property CSS does not
   * have, an arity CSS does not give, a unit that is not one, each refused on the line. None of
   * that runs if the file is not in the PROGRAM, and it usually is not: a config sits at the
   * project root and an ordinary `include` is `["src"]`. Measured on this repository's own
   * playground, where four deliberately wrong configs were written and every one compiled.
   *
   * Added here rather than asked of every project's `tsconfig.json`, because a manual step that
   * every project needs is a step most projects will not have.
   */
  const roots = settings === undefined || fileNames.includes(settings) ? fileNames : [...fileNames, settings];

  const host = overlaying(parsed, overlays, inMemory);
  const compilerOptions = { ...parsed.options, noEmit: true };
  let program = ts.createProgram(roots, compilerOptions, host);

  /**
   * **A file the program REACHES is walked too, not only the ones the `tsconfig` names** — DESIGN.md,
   * "A block in a package", step 2.
   *
   * A block lifted into a workspace package is imported by the app, and its file is outside the app's
   * `include`. Read raw, it was `TS1005` at the `@@(` and six more syntax errors, while the package's
   * own check passed. Walked here, it is overlaid like any other, with ITS config — `configFor` is
   * anchored on the file, so the package's `needs` checks the package's blocks.
   *
   * **Not a file under `node_modules`**, by its path — the same line the typed rules draw below. Its
   * config cannot be found from there (`findConfig` skips a dependency's directories, and a config
   * is code that runs), so walking it judged a dependency by the APP's config (review round 3). A
   * block in one is said once, by name, in place of the seven syntax errors: a published package
   * ships compiled output (step 5), and a workspace package is reached by its own path unless
   * `preserveSymlinks` is on.
   *
   * Repeated until a pass overlays nothing, because an overlaid file can import one the raw text did
   * not. Nothing is written during it — codegen runs for the tsconfig's own project only, before the
   * first program — and the host keeps every unchanged source file, so a rebuild parses only what was
   * overlaid since.
   */
  for (;;) {
    const before = overlays.size;
    for (const file of program.getSourceFiles()) {
      if (walked.has(file.fileName)) continue;
      if (file.fileName.includes("/node_modules/")) {
        walked.add(file.fileName);
        if (!fileMayHoldABlock(file.fileName) || !holdsABlock(file.text)) continue;
        unparseable.add(file.fileName);
        const message =
          `${file.fileName} holds a style block, and the app's check does not compile a dependency's ` +
          "source. Publish the package compiled, or, in a workspace, turn off `preserveSymlinks` so the " +
          "check reaches it by its own path.";
        // On the tsconfig, as the stale word is — a caller keeping only its own files keeps it (round 5).
        setup.set(message, { file: configPath, line: 1, column: 1, code: "block-in-a-dependency", message });
        continue;
      }
      walk(file.fileName);
    }
    if (overlays.size === before) break;
    program = ts.createProgram(roots, compilerOptions, host);
  }

  /**
   * The question no single file can answer, asked where every file is in — see
   * `Sheet.unknownVariables`. A `Sheet` with no rules in it, because only the variables are wanted:
   * the classes are the build's business and this command does not emit one.
   *
   * Reported as a FINDING at the name's own position, not as a refusal. A refusal means the parser
   * could not read a block, and saying that about a name that reads fine would send a person looking
   * at the wrong thing.
   */
  for (const one of sheet.unknownVariables()) {
    // A name the strict option already refuses is one fault, and it has its report: a second, about
    // the same `var()`, would read as two.
    if (refusedAsUnknown(configFor(one.file), one.read.name)) continue;
    const source = sources.get(one.file);
    css.push({
      file: one.file,
      ...(source === undefined ? { line: 1, column: 1 } : positionOf(source, one.read.at)),
      code: "custom-property-not-set",
      message: messageFor(one),
    });
  }
  for (const one of sheet.unknownContainers()) {
    const source = sources.get(one.file);
    css.push({
      file: one.file,
      ...(source === undefined ? { line: 1, column: 1 } : positionOf(source, one.read.at)),
      code: "container-name-not-set",
      message: containerMessageFor(one),
    });
  }

  /**
   * A refusal stops the type check OF ITS OWN FILE, and nothing else.
   *
   * Reporting the compiler's confusion about a file it could not read would be wrong answers — there
   * is no virtual file for it, so the program sees the raw block syntax. But the program still runs
   * for every other file: one unreadable block in `Card.tsx` must not hide a fault in `Other.tsx`,
   * or a typo anywhere would mean fixing the repository one error per run.
   *
   * Measured 2026-10-12: this used to return here, skipping the whole program, and the reason above
   * was believed only because its example — `colour: red` — is a fault a RULE reports. A fault only
   * the TYPES see, `position: absolutex`, vanished from every file beside one broken block. Found by
   * `scripts/css/check-engine-sweep.mjs`.
   */
  const refusedFiles = new Set(refusals.map((one) => one.file));

  const findings: Finding[] = [];

  const asked = options.only?.map((path) => program.getSourceFile(resolve(path).split(sep).join("/")));
  const diagnostics =
    asked === undefined
      ? ts.getPreEmitDiagnostics(program)
      : asked.flatMap((file) => (file === undefined ? [] : ts.getPreEmitDiagnostics(program, file)));
  for (const diagnostic of diagnostics) {
    const finding = place(diagnostic, configPath, overlays, setup);
    if (finding !== undefined) findings.push(finding);
  }

  /**
   * The rules that need the program, folded in beside the CSS rules rather than beside the
   * compiler's diagnostics — they have a rule id and a sentence, which is what those are.
   *
   * An overlay's `source` is the author's text; a file with no overlay holds no block, so the
   * program's own copy already IS the author's text.
   */
  /**
   * A registered property is a CANDIDATE when the CSS half has already said both things about it:
   * some block reads it, and no block sets it. Only then is the program asked, because the program
   * question is the expensive one — a walk over every identifier in the project — and a project
   * whose properties are all set pays nothing for the rule at all.
   */
  const candidates = registered.filter(({ site }) => readsRegistered.has(site.name) && !blockSets.has(site.name));

  for (const found of [
    ...typedFindings(program, overlays, (fileName) =>
      // Nor a reached package whose config cannot be read — every file of it, block or not (round 5).
      // Nor a file that cannot hold a block — a package's built `.d.ts` — whose config the walk never
      // read: asked here, a broken one threw out of the whole check (review round 10).
      fileName.includes("node_modules") || brokenOwner(fileName) || !fileMayHoldABlock(fileName)
        ? undefined
        : configFor(fileName),
    ),
    ...registeredNeverSet(program, overlays, candidates),
  ]) {
    const text = overlays.get(found.file)?.source ?? program.getSourceFile(found.file)?.text;
    if (text === undefined) continue;

    /**
     * **Both ways of saying a rule is wrong, because a rule with neither has no escape hatch.**
     * Every rule in `rules/` gets these for free — `checkBlock` drops the silenced ones and
     * `checkedSource` drops the ignored ones — and these two take neither path, so they are applied
     * here. The directive is read from the file it was written in, which is why the walk above
     * keeps them.
     */
    // A broken project's file is not judged once its word was said (round 6). With the word unsaid,
    // the finding stands — dropped, the check passed with nothing said (round 20) — and its config,
    // which cannot be read, is not asked whether the rule is off.
    if (saidBroken(found.file)) continue;
    if (!brokenOwner(found.file) && configFor(found.file).rules?.[found.rule] === "off") continue;

    /**
     * **A file with no block has no entry above**, and a component that only hands its prop on is
     * exactly that shape — so its directives are read here, once, the first time this pass has
     * something to say about it. Measured: without this the directive worked in a file holding a
     * block and silently did nothing in one that did not.
     */
    let ignored = directives.get(found.file);
    if (ignored === undefined) {
      ignored = ignoredIn(text).ignored;
      directives.set(found.file, ignored);
      for (const one of ignored) exempted.push({ file: found.file, line: one.line, reason: one.reason });
    }
    if (isIgnored(text, ignored, found)) continue;

    css.push({ file: found.file, ...positionOf(text, found.at), code: found.rule, message: found.message });
  }

  return {
    // The files type-checked: those named, and a reached package's that were overlaid (round 11).
    files: new Set([...fileNames, ...overlays.keys()]).size,
    styled: overlays.size,
    findings: [
      ...refusals,
      ...setup.values(),
      ...inOrder(
        css,
        // A broken project's files, block or not, are not judged — its one word was said (round 8).
        // A broken package's compiler word goes only once ITS word was said: dropped with nothing said,
        // a real type error passed with no finding at all (review round 19).
        findings.filter((one) => !unparseable.has(one.file) && !refusedFiles.has(one.file) && !saidBroken(one.file)),
        sources,
      ),
    ],
    refusals,
    refused: refusals.length > 0,
    exempted,
  };
}

/**
 * The two kinds of finding as one list, in the order a person reads a file — and with the
 * compiler's word dropped where a rule of ours said the same thing better.
 *
 * `TS2353` is *"does not exist in type"*, which is exactly what `unknown-property` says — and the
 * rule says it with the near miss the compiler cannot offer, because a QUOTED object key gets no
 * suggestion. Without this, `flex-dirction` was reported twice, once usefully.
 *
 * Matched on POSITION rather than on text: the same fault at the same character is the same fault,
 * and a `TS2353` about a nested rule's key is at a position no rule of ours names, so it survives.
 *
 * **ANY rule of ours**, not `unknown-property` alone: every rule that speaks where TypeScript also
 * refuses the key would otherwise leave two errors for one mistake, and the compiler's is the worse
 * one. Measured on a `//` comment, it quoted the comment and the NEXT property mashed into one key,
 * newline spelt out.
 */
function inOrder(css: readonly Finding[], types: readonly Finding[], sources: ReadonlyMap<string, string>): Finding[] {
  /**
   * Where a rule of OURS already said what the compiler is about to — see the `TS2353` note below.
   *
   * The TYPED rules are left out on purpose: they answer a question TypeScript cannot ask, so a
   * collision is two different faults at one character rather than one fault said twice. Measured
   * on a wrapper passing a block on — the compiler's *`padding` does not exist in type* vanished
   * behind `style-prop-overridden`, which never mentioned it.
   */
  const said = new Set(
    css
      .filter((finding) => !(TYPED_RULES as readonly string[]).includes(String(finding.code)))
      .map((finding) => at(finding)),
  );
  const where = declarations(sources);

  /**
   * A line where a HOLE's own value was refused, so the property's complaint about it is dropped.
   *
   * The pair appears the moment a property says what it takes. `__val` constrains a hole to
   * `CssValue`; when the expression fails that, TypeScript reports it on the expression — the
   * actionable one — and then falls back to the CONSTRAINT as the call's type, which a narrowed
   * property refuses in turn. Measured on `color: {maybe}` where `maybe` is `string | undefined`:
   *
   *     TS2322 3:3   Type 'CssValue' is not assignable to type 'Narrowed<never, CssColor | …>'
   *     TS2345 3:11  Argument of type 'undefined' is not assignable to parameter of type 'CssValue'
   *
   * Two messages for one mistake, and the first names a type the author never wrote. It is the same
   * fault `TS2353` had above, arriving from the other direction, so it is answered the same way.
   *
   * Matched on the message rather than on position alone, because `Type 'CssValue' is not
   * assignable` can only come from a hole falling back to its constraint — a value the author wrote
   * out is reported as its own type, never as `CssValue`.
   */
  const holeRefused = new Set(
    types.filter((finding) => finding.code === 2345 && finding.message.includes("CssValue")).map(where),
  );

  /**
   * A LINE where a `$` path was refused by a rule of ours, so the compiler's word about it goes.
   *
   * Measured, one typo came back twice, at two columns, with the same suggestion in each:
   *
   *     unknown-token  `$space.gutter.norml` is not a variable this project declares.
   *                       Did you mean `$space.gutter.normal`?
   *     TS2551            Property 'norml' does not exist on type
   *                       'Readonly<{ normal: Token<"length", "16px">; }>'. Did you mean 'normal'?
   *
   * Ours is the one kept: it names the whole path the author wrote and says *this project*, where
   * the compiler names the last segment and a generated type. Three shapes of the same fault, and
   * the compiler spells each differently — `TS2551` for a near miss, `TS2339` for a segment near
   * nothing, `TS2322` for a GROUP, which is a real member whose type no property accepts.
   *
   * **By line, not by character**, which is the one place this departs from the note above. The two
   * land at different columns by construction: ours spans the whole path from the `$`, the
   * compiler's sits on the segment that failed. A `$` path does not span lines, so the line is the
   * fault's own extent here.
   *
   * **And the rule is not deleted**: it is the only thing that speaks in the BUILD — vite and
   * esbuild run these rules over a block and never run TypeScript over it, so a `var()` into a name
   * nothing sets would compile clean.
   */
  const pathRefused = new Set(css.filter((finding) => finding.code === "unknown-token").map(where));

  /**
   * A LINE where a literal was refused by `hardcoded: false`, so the compiler's word about it goes.
   *
   * Both machineries speak here, and both must: the TYPE is what an editor squiggles as you type,
   * and the RULE is the only one the BUILD runs — vite and esbuild never type-check a block. What
   * an author must not get is the pair: measured, twelve reports for six faults.
   *
   * Ours is kept. `Narrowed<never, 0 | "0" | Token<"length" | "percentage" | …>>` names neither the
   * project, nor `ramonda.css.ts`, nor the way out; the rule names all three. By line for the same
   * reason as above — the two land at different columns by construction, ours on the value and the
   * compiler's on the property.
   */
  const literalRefused = new Set(
    css.filter((finding) => (SPEAKS_OVER_TYPES as readonly string[]).includes(String(finding.code))).map(where),
  );
  /** The same, without the rules about a value alone — for the compiler's word about a PROPERTY. */
  const propertyRefused = new Set(
    css
      .filter((finding) => (SPEAKS_OVER_TYPES as readonly string[]).includes(String(finding.code)))
      .filter((finding) => !(VALUE_ONLY as readonly string[]).includes(String(finding.code)))
      .map(where),
  );

  /**
   * A DECLARATION whose hole is refused outright, so nothing the compiler says about it is kept.
   *
   * A runtime value in a declaration is refused everywhere now, and the fix is to delete it — for
   * `match`, for `@@property`, or for a value written out. So every type diagnostic about what that
   * expression evaluates to is advice about a shape that has to go, and an author who acts on it
   * has done work and still has the finding. Measured on `position: {this.wide}`: the pair was
   * `hole-not-allowed` and `TS2345 … 'boolean' is not assignable to 'CssValue'`, and only the first
   * says anything to do.
   *
   * By declaration rather than by line, for the reason `where` exists: two declarations can share
   * a line, and one of them being refused says nothing about the other.
   */
  const holeNotAllowed = new Set(css.filter((finding) => finding.code === "hole-not-allowed").map(where));

  /**
   * The one TYPED rule that stands IN FOR the compiler instead of speaking past it.
   *
   * Every other typed rule is excluded from `said` above on purpose, because a collision there is
   * two faults at one character. `allow-list-is-an-interface` is the exception and the exclusion
   * would be wrong for it: the compiler reports the very same mistake as `TS2344`, naming an index
   * signature the author never wrote and never saying the word `interface`. Ours says what to do,
   * so the pair is one fault told twice and the worse telling goes.
   *
   * By CHARACTER, because the rule is deliberately reported on the same node the compiler used —
   * the type argument. That is what makes this a position match rather than a guess about which
   * `TS2344` belongs to which allow-list.
   */
  const interfaceRefused = new Set(
    css.filter((finding) => finding.code === "allow-list-is-an-interface").map((finding) => at(finding)),
  );

  const spansOf = new Map<string, readonly Span[]>();
  const inBlock = (finding: Finding): boolean => {
    const text = sources.get(finding.file);
    if (text === undefined) return false;
    let spans = spansOf.get(finding.file);
    if (spans === undefined) {
      spans = blockSpans(text);
      spansOf.set(finding.file, spans);
    }
    const lines = text.split("\n");
    let offset = 0;
    for (let index = 0; index < finding.line - 1 && index < lines.length; index++) offset += lines[index].length + 1;
    return insideBlock(spans, offset + finding.column - 1);
  };

  const kept = types.filter((finding) => {
    // By CHARACTER, and on a type argument that is no block's: before the guard below.
    if (finding.code === 2344 && interfaceRefused.has(at(finding))) return false;
    // Only a diagnostic inside a block can be one a rule said — every key below is the text back to
    // the last `;`, which a block with none shares with the JSX after it. See `blockSpans`.
    if (!inBlock(finding)) return true;
    if (holeNotAllowed.has(where(finding))) return false;
    if (finding.code === 2353 && said.has(at(finding))) return false;
    if (finding.code === 2322 && finding.message.startsWith("Type 'CssValue' is not assignable")) {
      return !holeRefused.has(where(finding));
    }
    if (finding.code === 2551 || finding.code === 2339 || finding.code === 2322) {
      if (pathRefused.has(where(finding))) return false;
    }
    /**
     * `TS2353` too, because a shorthand switched off is REMOVED from the map rather than narrowed —
     * so the compiler's word about it is *does not exist in type*, not *is not assignable*.
     */
    /**
     * `TS2561` too, which is the compiler's *did you mean* for a bare property name.
     * `unknown-property` speaks for those so that the BUILD sees them — and two reports for one
     * typo is the fault this whole filter exists for.
     */
    if (
      typeof finding.code === "number" &&
      REPLACED_CODES.includes(finding.code) &&
      (finding.code === 2322 ? literalRefused : propertyRefused).has(where(finding))
    ) {
      return false;
    }
    // A word of ours the compiler also refused — another spelling, or one not taken: its *did you mean*.
    // Only a TS2820 gathers ours: asked for every finding, it was theirs × ours (review round 4).
    if (
      finding.code === 2820 &&
      spellingSaid(
        finding.code,
        finding.message,
        css.filter((one) => where(one) === where(finding)).map((one) => one.message),
      )
    ) {
      return false;
    }
    return true;
  });

  return [...css, ...kept].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);
}

const at = (finding: Finding) => `${finding.file}:${finding.line}:${finding.column}`;

/**
 * Where a finding sits, as the DECLARATION that holds it rather than as the line.
 *
 * The three sets above drop the compiler's word where a rule of ours already spoke for the same
 * fault, and they cannot use the position: the two land at different columns by construction — ours
 * on the value or on the whole `$` path, the compiler's on the property or on the segment that
 * failed. The line is too much: it holds as many declarations as an author cares to write, and
 * measured, `padding-left: $size.control.mdd; color: $size.control.md;` reported ONE problem — the
 * typo suppressed the KIND mismatch beside it, which nothing else catches.
 *
 * A declaration is the extent a fault really has. Both messages about one fault fall inside one;
 * the next declaration on the same line is a different fault and keeps its own.
 *
 * **A declaration that SPANS lines is not joined up here**, so a property on one line and its value
 * on the next get both messages. The shapes this exists for (`$` paths, quoted values, property
 * names) cannot span lines.
 */
function declarations(sources: ReadonlyMap<string, string>): (finding: Finding) => string {
  const lines = new Map<string, readonly string[]>();

  return (finding) => {
    let split = lines.get(finding.file);
    if (split === undefined) {
      split = sources.get(finding.file)?.split("\n") ?? [];
      lines.set(finding.file, split);
    }

    const line = split[finding.line - 1] ?? "";
    let start = 0;
    /**
     * The last `;` BEFORE the finding opens the declaration it is in.
     *
     * A brace is NOT a separator here, though a nested rule uses one: a HOLE is written in braces
     * too, and measured, counting them split one fault's two messages into two declarations — the
     * `TS2345` inside `color: {this.maybe}` landed after the brace and the property's `TS2322`
     * before it, so the pair this filter exists to collapse came back. A `;` ends every declaration
     * a nested rule holds, so the brace earns nothing the semicolon does not already give.
     */
    for (let index = 0; index < finding.column - 1 && index < line.length; index++) {
      // A block's own `@@` opens a key too: two one-line blocks on a line, neither with a `;`,
      // shared one, and a typo in the first hid a type error in the second (review round 5).
      if (line[index] === ";" || (line[index] === "@" && line[index + 1] === "@")) start = index + 1;
    }
    return `${finding.file}:${finding.line}:${start}`;
  };
}

/**
 * One diagnostic, in the author's own coordinates — or nothing, when it belongs to the file this
 * wrote rather than to the one they did.
 */
function place(
  diagnostic: ts.Diagnostic,
  configPath: string,
  overlays: Map<string, { virtual: VirtualFile; source: string }>,
  setup: Map<string, Finding>,
): Finding | undefined {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");

  // A diagnostic about the configuration has no file. It is still a reason to fail.
  if (diagnostic.file === undefined || diagnostic.start === undefined) {
    return { file: configPath, line: 1, column: 1, code: diagnostic.code, message };
  }

  const fileName = diagnostic.file.fileName;
  const overlay = overlays.get(fileName);

  if (overlay === undefined) {
    const at = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
    return { file: fileName, line: at.line + 1, column: at.character + 1, code: diagnostic.code, message };
  }

  const home = overlay.virtual.homeOf(diagnostic.start);
  if (home !== undefined) {
    return { file: fileName, ...positionOf(overlay.source, home), code: diagnostic.code, message };
  }

  /**
   * In the preamble, so it is about the type every block is checked against. Not dropped: if the
   * shape cannot be resolved, every block is `any` and a silent pass is the worst answer here.
   */
  if (diagnostic.start < overlay.virtual.preamble) {
    setup.set(message, { file: fileName, line: 1, column: 1, code: diagnostic.code, message });
  }

  // Everything else this file wrote: the helper, the punctuation between declarations.
  return undefined;
}

/**
 * The compiler host, with the virtual files standing in for the ones on disk.
 *
 * Both `getSourceFile` and `readFile` are overlaid, and the file NAME is unchanged: an import
 * resolves from where the author's file really is, so nothing about module resolution moves.
 */
export function overlaying(
  parsed: ts.ParsedCommandLine,
  overlays: Map<string, { virtual: VirtualFile; source: string }>,
  inMemory: ReadonlyMap<string, string> = new Map(),
): ts.CompilerHost {
  const host = ts.createCompilerHost(parsed.options);
  // "The disk" here is the disk with the caller's in-memory files laid over it — see `CheckOptions`.
  const fromDisk = host.readFile.bind(host);
  const readFromDisk = (name: string) => inMemory.get(name) ?? fromDisk(name);
  const fromDiskSource = host.getSourceFile.bind(host);
  const sourceFromDisk: typeof fromDiskSource = (name, language, onError, shouldCreate) => {
    const text = inMemory.get(name);
    return text === undefined
      ? fromDiskSource(name, language, onError, shouldCreate)
      : ts.createSourceFile(name, text, language, true);
  };
  const exists = host.fileExists.bind(host);
  host.fileExists = (name) => inMemory.has(name) || exists(name);

  host.readFile = (name) => overlays.get(name)?.virtual.code ?? readFromDisk(name);
  /**
   * One source file per name and text, so a rebuild with `oldProgram` reuses every file that did not
   * change — lib and `.d.ts` files included. Made fresh each call, every file looked changed and a
   * second program parsed all of them again (step 2, review round 1).
   *
   * Keyed on the TEXT read from disk, not on "the disk": codegen rewrites a package's module between
   * two programs, and a module the first one loaded was handed back unchanged (review round 2).
   */
  const made = new Map<string, { from: unknown; file: ts.SourceFile | undefined }>();
  host.getSourceFile = (name, language, onError, shouldCreate) => {
    const overlay = overlays.get(name);
    const from = overlay ?? readFromDisk(name);
    const had = made.get(name);
    if (had !== undefined && had.from === from) return had.file;
    const file =
      overlay === undefined
        ? sourceFromDisk(name, language, onError, shouldCreate)
        : ts.createSourceFile(name, overlay.virtual.code, language, true, ts.ScriptKind.TSX);
    made.set(name, { from, file });
    return file;
  };

  return host;
}

/**
 * What the FILESYSTEM raises: an errno, `E` and capitals — `EACCES`, `EDQUOT`, `ENAMETOOLONG`. A list
 * of them missed some (round 12); Node's own argument errors are `ERR_…`, and a bug of ours must
 * crash, not read as a package's fault (round 10).
 */
const ERRNO = /^E[A-Z0-9]+$/;

/** Declaration files, which hold no block and may still import a generated module. */
const DECLARATION = /\.d\.[cm]?ts$/;

/** An error the filesystem raised — `EACCES`, `EROFS`, `EPERM` — rather than a bug of ours. */
export function isFileSystemError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && ERRNO.test(String((error as NodeJS.ErrnoException).code));
}

/**
 * Whether a dependency's file holds a block. A block even the tolerant reader refuses still is one —
 * asked outside any `try`, its refusal was a crash of the whole check (review round 4).
 */
function holdsABlock(text: string): boolean {
  if (!mayHoldABlock(text)) return false;
  try {
    return virtualFile(text, { tolerant: true }) !== undefined;
  } catch (error) {
    if (!(error instanceof CssBlockError)) throw error;
    return true;
  }
}

/** The tsconfig, or a report saying why there is nothing to check. */
function parseConfig(configPath: string): ts.ParsedCommandLine | Report {
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error !== undefined) {
    const message = ts.flattenDiagnosticMessageText(read.error.messageText, " ");
    // Nothing was walked, so the one finding IS the refusal — both fields name the same array.
    const findings = [{ file: configPath, line: 1, column: 1, code: read.error.code, message }];
    return { files: 0, styled: 0, refused: true, exempted: [], findings, refusals: findings };
  }

  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(configPath), undefined, configPath);
  if (parsed.errors.length > 0) {
    const findings = parsed.errors.map((error) => ({
      file: configPath,
      line: 1,
      column: 1,
      code: error.code,
      message: ts.flattenDiagnosticMessageText(error.messageText, " "),
    }));
    return { files: 0, styled: 0, refused: true, exempted: [], findings, refusals: findings };
  }

  return parsed;
}
