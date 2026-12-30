import {
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  cpSync,
  mkdirSync,
  renameSync,
  realpathSync,
  statSync,
  lstatSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import * as p from "@clack/prompts";
import pc from "picocolors";
import {
  type AddOn,
  type Mode,
  addOnOptions,
  DEFAULT_ADD_ONS,
  DEFAULT_TARGET,
  HELP,
  readArgs,
  readmeLine,
  MODE_OPTIONS,
  nextSteps,
  SAY,
  unanswered,
} from "./args";
import { agentsFile, CLAUDE_FILE, checkSteps } from "./agents";

// What the docs' GIF of the scaffolder is drawn from — see `apps/docs/scripts/build-cli-gif.mjs`.
export { ADD_ON_INFO, addOnOptions, DEFAULT_ADD_ONS, MODE_OPTIONS, nextSteps, SAY } from "./args";

const here = dirname(fileURLToPath(import.meta.url));
const templatesDir = resolve(here, "..", "templates");

// Version specifiers written into the generated package.json.
//
// `ramonda` is NOT a constant here: it is replaced at build time with a caret range over
// core's workspace version (see tsup.config.ts). It used to be `~0.0.1`, hand-maintained,
// and it went stale the moment core and query reached 0.1.0 — a fresh project's first
// install then failed with `No matching version found for @ramonda/query@~0.0.1`. Deriving
// it means a release cannot ship a scaffolder that pins versions it did not publish.
declare const __RAMONDA_RANGES__: Record<string, string>;

/**
 * The published range for a first-party package. Per package, not one for all of them: they
 * do not share a version line, and pinning them as if they did is exactly what broke a fresh
 * project's install.
 */
/** What an agent's client reads to start the server — `@ramonda/mcp`'s `ramonda-mcp`, in this folder. */
const MCP_FILE = `{
  "mcpServers": {
    "ramonda": {
      "command": "npx",
      "args": ["ramonda-mcp"]
    }
  }
}
`;

function ramonda(name: string): string {
  const range = __RAMONDA_RANGES__[name];
  if (!range) throw new Error(`[create-ramonda] no version known for ${name} — see tsup.config.ts`);
  return range;
}

declare const __TOOL_RANGES__: Record<string, string>;

/**
 * The range for a build tool, from whichever workspace package uses it (see tsup.config.ts).
 * Hand-written constants drifted: the template pinned vitest 3 while the framework moved to 4.
 */
function tool(name: string): string {
  const range = __TOOL_RANGES__[name];
  if (!range) throw new Error(`[create-ramonda] no version known for ${name} — see tsup.config.ts`);
  return range;
}

interface Deps {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

/** Which package manager invoked us, read from npm's user-agent string. */
function detectPackageManager(): "npm" | "pnpm" | "yarn" | "bun" {
  const ua = process.env.npm_config_user_agent ?? "";
  if (ua.startsWith("pnpm")) return "pnpm";
  if (ua.startsWith("yarn")) return "yarn";
  if (ua.startsWith("bun")) return "bun";
  return "npm";
}

/** npm rejects a name with uppercase or leading dots; make a sane package name. */
function toPackageName(dir: string): string {
  const collapsed = basename(resolve(dir))
    .toLowerCase()
    .replace(/[^a-z0-9-~]+/g, "-");

  // Trimmed by scanning, not by `replace(/^-+|-+$/g, "")`. That pattern's second half cannot match
  // a name which does not END in a dash, so the engine retries from every position inside a run and
  // backtracks all of it each time — quadratic. Measured on `a` + 40k dashes + `b`: 1.9s, against
  // 385ms at 20k. Only a folder name reaches here, so nothing hostile does; two loops are simply
  // the right way to trim, and unlike the regex they cannot be flagged.
  let start = 0;
  let end = collapsed.length;
  while (start < end && collapsed[start] === "-") start++;
  while (end > start && collapsed[end - 1] === "-") end--;

  return collapsed.slice(start, end) || "ramonda-app";
}

/** The first path from `dir` up that exists and is not a folder, if there is one. */
function fileOnTheWay(dir: string): string | undefined {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(at)) return statSync(at).isDirectory() ? undefined : at;
    if (dirname(at) === at) return undefined;
  }
}

function isEmpty(dir: string): boolean {
  if (!existsSync(dir)) return true;
  const files = readdirSync(dir);
  return files.length === 0 || (files.length === 1 && files[0] === ".git");
}

/** Cancel helper: clack returns a symbol when the user hits Ctrl-C. */
// `Exclude` rather than `T | symbol`: a prompt answers with its own `unique symbol` on cancel, and
// that is not `symbol` to inference, so `T` swallowed it and every answer stayed a possible symbol.
function guard<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel("Cancelled.");
    process.exit(0);
  }
  return value as Exclude<T, symbol>;
}

/**
 * The lowest Node this scaffolder will produce a working app on.
 *
 * `engines` in package.json is advisory — npm prints a warning, and `npm create` runs the CLI anyway. So
 * the check is here, where someone is watching, and it REFUSES rather than warns: everything after this
 * point writes files, and a project scaffolded on a Node that cannot run it is worse than no project.
 *
 * The number is not a guess about this CLI, which is plain `fs` and would run on much older. It is the
 * floor the generated app needs — jsdom, which the testing add-on installs, declares `^24.15.0 ||
 * >=26.0.0` — and the major is one CI builds and tests on. Ramonda is `0.x` and has no users on old
 * runtimes to keep faith with; when that changes, this number is the one place to argue about it.
 */
export const MIN_NODE = "24.15";

/**
 * Whether the generated app runs on this Node: the floor, and not 25 — jsdom and vitest both leave that
 * major out by name. Exported so the boundary can be tested without spawning a process per version.
 */
export function nodeIsSupported(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const [floorMajor = 0, floorMinor = 0] = MIN_NODE.split(".").map(Number);
  if (major === 25) return false;
  return major > floorMajor || (major === floorMajor && minor >= floorMinor);
}

function requireNode(): void {
  if (nodeIsSupported(process.versions.node)) return;

  p.cancel(
    `create-ramonda needs Node ${MIN_NODE} or newer, but not 25 — this is Node ${process.versions.node}.\n` +
      `  The app it generates would not build: its toolchain requires it, whatever this CLI can run on.`,
  );
  process.exit(1);
}

/** A refusal before anything is written: the reason, and exit 1 so a script sees it failed. */
function refuse(message: string): never {
  p.cancel(message);
  process.exit(1);
}

async function main(): Promise<void> {
  requireNode();

  const parsed = readArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    process.stdout.write(HELP);
    return;
  }
  if (parsed.kind === "version") {
    const own = JSON.parse(readFileSync(resolve(here, "..", "package.json"), "utf8")) as { version: string };
    console.log(own.version);
    return;
  }

  console.log();
  p.intro(pc.magenta(pc.bold(SAY.intro)));
  if (parsed.kind === "error") refuse(parsed.message);
  const answers = parsed.answers;

  // With no terminal a prompt cannot be answered: it used to draw the first question and exit 0,
  // having made nothing, so a script read success. Every question is answered up front instead —
  // by a flag, or by `--yes` — or the run stops here and names what is missing.
  const interactive = Boolean(process.stdin.isTTY);
  const missing = unanswered(answers);
  if (!interactive && !answers.yes && missing.length > 0) {
    refuse(
      `No terminal to ask in, and nothing answers: ${missing.join(", ")}.\n` +
        `  Pass them, or --yes for the defaults. See --help.`,
    );
  }

  /** A flag's answer, else the default under `--yes`, else the question. */
  async function ask<T>(given: T | undefined, fallback: T, question: () => Promise<NoInfer<T> | symbol>): Promise<T> {
    if (given !== undefined) return given;
    if (answers.yes) return fallback;
    return guard(await question()) as T;
  }

  const target = await ask(answers.target, DEFAULT_TARGET, () =>
    p.text({ message: SAY.target, placeholder: DEFAULT_TARGET, defaultValue: DEFAULT_TARGET }),
  );
  const targetDir = resolve(process.cwd(), target);
  const name = toPackageName(targetDir);

  // The target, or any folder on the way to it, may be a file — `afile/app` too.
  const blocking = fileOnTheWay(targetDir);
  if (blocking !== undefined) {
    refuse(
      `${relative(process.cwd(), blocking) || blocking} is a file, not a folder. Name a folder to write the app into.`,
    );
  }

  if (!isEmpty(targetDir) && !answers.overwrite) {
    const where = relative(process.cwd(), targetDir) || ".";
    // Never a default: `--yes` takes what is safe to assume, and writing over someone's files is not.
    if (answers.yes || !interactive) refuse(`${where} is not empty. Pass --overwrite to write into it anyway.`);
    const overwrite = guard(
      await p.confirm({ message: `${pc.yellow(where)} is not empty. Continue and overwrite?`, initialValue: false }),
    );
    if (!overwrite) {
      p.cancel("Left the directory untouched.");
      process.exit(0);
    }
  }

  const mode = await ask<Mode>(answers.mode, "spa", () =>
    p.select({
      message: SAY.mode,
      options: [...MODE_OPTIONS],
      initialValue: "spa" as Mode,
    }),
  );

  const addons = await ask<AddOn[]>(answers.addons, [...DEFAULT_ADD_ONS], () =>
    p.multiselect({
      message: `${SAY.addons} ${pc.dim(SAY.addonsKeys)}`,
      required: false,
      options: addOnOptions(mode),
      initialValues: [...DEFAULT_ADD_ONS],
    }),
  );

  const doGit = await ask(answers.git, true, () => p.confirm({ message: SAY.git, initialValue: true }));
  const pm = detectPackageManager();
  const doInstall = await ask(answers.install, true, () =>
    p.confirm({ message: SAY.install(pc.cyan(pm)), initialValue: true }),
  );

  const s = p.spinner();
  s.start("Scaffolding");

  let placed: { replaced: string[]; kept: string[] };
  try {
    placed = scaffold({ targetDir, name, mode, addons });
  } catch (error) {
    s.stop("Nothing was written");
    refuse((error as Error).message);
  }
  const { replaced, kept } = placed;

  s.stop(SAY.scaffolded(pc.green(relative(process.cwd(), targetDir) || ".")));
  if (replaced.length > 0) p.log.warn(SAY.replaced(replaced));
  if (kept.includes("README.md")) p.log.info(SAY.keptReadme);
  if (kept.includes(".gitignore")) p.log.info(SAY.keptIgnore);

  // A folder that is already a repository is left as it is: `git init` there only reinitialises.
  if (doGit && existsSync(join(targetDir, ".git"))) {
    p.log.step(SAY.alreadyGit);
  } else if (doGit) {
    const git = spawnSync("git", ["init", "-q"], { cwd: targetDir, stdio: "ignore" });
    if (git.status === 0) p.log.step(SAY.initialised);
  }

  if (doInstall) {
    const inst = p.spinner();
    inst.start(`Installing with ${pm}`);
    // `pipe`, not `ignore`: this step swallowed its own output, so the pnpm error that made
    // every fresh SSR project fail to start was invisible until someone ran the install by
    // hand. The reason is the useful part of a failure.
    const res = spawnSync(pm, ["install"], { cwd: targetDir, encoding: "utf8" });
    if (res.status === 0) {
      inst.stop(SAY.installed);
    } else {
      inst.stop(pc.yellow(`\`${pm} install\` failed — run it yourself in the project.`));
      const reason = firstUsefulLine(`${res.stderr ?? ""}\n${res.stdout ?? ""}`);
      if (reason) p.log.warn(reason);
    }
  }

  const cd = relative(process.cwd(), targetDir);
  p.note(
    nextSteps(cd, doInstall, pm)
      .map((line) => (line.startsWith("$ ") ? pc.dim("$ ") + line.slice(2) : pc.dim(line)))
      .join("\n"),
    SAY.nextSteps,
  );
  p.log.info(SAY.explained);

  p.outro(SAY.outro);
}

export interface ScaffoldOptions {
  targetDir: string;
  name: string;
  mode: Mode;
  addons: AddOn[];
}

/**
 * The line worth showing from a failed install: an explicit error if there is one, otherwise
 * the last non-empty line. A package manager's output is mostly progress.
 */
function firstUsefulLine(output: string): string | undefined {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  return lines.find((line) => /err|error|fail/i.test(line)) ?? lines[lines.length - 1];
}

/**
 * Writes the project into `targetDir`, keeping what of the reader's is there.
 *
 * The project is written to a scratch folder first, so the paths it will take are KNOWN — about
 * twenty — and only those are looked at in the target: never the rest of the folder, which may be a
 * repository or hold a file too large to read. Then, before anything is written:
 *
 * - a link where the project writes a file is refused, and never followed out of the folder;
 * - so is a folder where it writes a file, and a file where it needs a folder.
 *
 * And while writing: an existing `.gitignore` is kept and gains only the lines it lacks — one
 * replaced without a word lost `secret.env` once — an existing `README.md`, `AGENTS.md` or `CLAUDE.md`
 * stays, with the project's beside it as `README.ramonda.md` and so on, and every other file it
 * replaced is returned, to be named.
 */
export function scaffold(options: ScaffoldOptions): { replaced: string[]; kept: string[] } {
  const stage = stageFor(options.targetDir);
  try {
    writeProject({ ...options, targetDir: stage });
    const files = filesUnder(stage);
    const blocked = inTheWay(options.targetDir, files, stage);
    if (blocked.length > 0) {
      throw new Error(
        `In the way in ${options.targetDir}: ${blocked.join(", ")}. A link, a folder where a file goes, or a ` +
          `file where a folder goes is never written over — move it, or choose another folder.`,
      );
    }
    return place(stage, options.targetDir, files);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * A scratch folder: the system's, or — where that cannot be made, as in a sandbox whose `TMPDIR`
 * points nowhere — one beside the target, in the nearest folder that exists.
 */
function stageFor(target: string): string {
  try {
    return mkdtempSync(join(tmpdir(), "create-ramonda-"));
  } catch {
    let at = resolve(target);
    while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
    return mkdtempSync(join(at, ".create-ramonda-"));
  }
}

/** Every file under `dir`, relative, with `/` between its parts. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split("\\").join("/"))
    .sort();
}

/** Metadata, or `undefined` for a path that is not there — including under a FILE (`ENOTDIR`). */
const stat = (path: string) => {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
    throw error;
  }
};

/**
 * The files a reader's own copy of is KEPT, and the name the project's is written under beside it.
 * Each is the reader's words, not configuration: their README, their instructions for an agent.
 */
const KEPT_BESIDE: Readonly<Record<string, string>> = {
  "README.md": "README.ramonda.md",
  "AGENTS.md": "AGENTS.ramonda.md",
  "CLAUDE.md": "CLAUDE.ramonda.md",
};

/**
 * A `CLAUDE.md` of the reader's that already loads `AGENTS.md` does all the project's one-line file
 * does, so nothing is written beside it. Found by the second trial: its own file ended in
 * `@AGENTS.md`, and a `CLAUDE.ramonda.md` it then had to decide about was written anyway.
 */
function alreadyDoesIt(file: string, theirs: Buffer): boolean {
  return file === "CLAUDE.md" && /^[ \t]*@AGENTS\.md[ \t]*$/m.test(theirs.toString("utf8"));
}

/** The project paths something in `target` stands in the way of. Reads their metadata, and a kept file of the reader's when it may be the project's or already does what it does. */
function inTheWay(target: string, files: readonly string[], stage: string): string[] {
  const blocked = new Set<string>();
  const wants = [...files];
  // Written only beside a file of the reader's own — not beside one identical to the project's.
  for (const [file, beside] of Object.entries(KEPT_BESIDE)) {
    if (!files.includes(file)) continue;
    const ours = readFileSync(join(stage, file));
    const theirs = join(target, file);
    const found = stat(theirs);
    if (!found?.isFile()) continue;
    const same = found.size === ours.length && readFileSync(theirs).equals(ours);
    if (!same && !alreadyDoesIt(file, readFileSync(theirs))) wants.push(beside);
  }
  for (const file of wants) {
    const parts = file.split("/");
    let underBlocked = false;
    for (let depth = 1; depth < parts.length && !underBlocked; depth++) {
      const folder = parts.slice(0, depth).join("/");
      const found = stat(join(target, folder));
      if (found !== undefined && (!found.isDirectory() || found.isSymbolicLink())) {
        blocked.add(folder);
        underBlocked = true;
      }
    }
    if (underBlocked) continue;
    const found = stat(join(target, file));
    if (found !== undefined && !found.isFile()) blocked.add(file);
  }
  return [...blocked].sort();
}

/** Copies the staged project into `target` — see `scaffold` for what is kept and what is named. */
function place(stage: string, target: string, files: readonly string[]): { replaced: string[]; kept: string[] } {
  const replaced: string[] = [];
  const kept: string[] = [];
  for (const file of files) {
    const to = join(target, file);
    const content = readFileSync(join(stage, file));
    const theirs = stat(to)?.isFile() ? readFileSync(to) : undefined;
    mkdirSync(dirname(to), { recursive: true });
    if (theirs !== undefined && file === ".gitignore") {
      const mine = theirs.toString("utf8");
      const merged = mergeIgnore(mine, content.toString("utf8"));
      // Named only when it gained lines — one that already had them is simply left as it was.
      if (merged !== mine) {
        writeFileSync(to, merged);
        kept.push(file);
      }
    } else if (theirs !== undefined && file in KEPT_BESIDE && (theirs.equals(content) || alreadyDoesIt(file, theirs))) {
      // The project's own copy, from an earlier run, or one that already does what it does: nothing
      // to keep apart.
    } else if (theirs !== undefined && file in KEPT_BESIDE) {
      const name = KEPT_BESIDE[file] as string;
      const beside = join(target, name);
      if (stat(beside)?.isFile() && !readFileSync(beside).equals(content)) replaced.push(name);
      writeFileSync(beside, content);
      kept.push(file);
    } else {
      if (theirs !== undefined && !theirs.equals(content)) replaced.push(file);
      writeFileSync(to, content);
    }
  }
  return { replaced: replaced.sort(), kept };
}

/**
 * The reader's `.gitignore`, with the project's lines it lacks added at the end — in its own line
 * endings, and never a line it negates: `!dist` is a decision, and a `dist` after it would undo it.
 * `/dist/` and `dist` are one line for this.
 */
export function mergeIgnore(mine: string, template: string): string {
  const eol = mine.includes("\r\n") ? "\r\n" : "\n";
  const bare = (line: string) => line.trim().replace(/^!/, "").replace(/^\//, "").replace(/\/$/, "");
  const have = new Set(
    mine
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "")
      .map(bare),
  );
  const missing = template
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#") && !have.has(bare(line)));
  if (missing.length === 0) return mine;
  // Trailing line endings cut by a scan from the end: `(\r?\n)+$` retried from every character and was
  // quadratic — 4.3 s on 50,000, found by CodeQL. Not `trimEnd()`, which would take an escaped `\ `.
  let end = mine.length;
  while (end > 0 && (mine[end - 1] === "\n" || mine[end - 1] === "\r")) end--;
  const before = mine.slice(0, end);
  return `${before === "" ? "" : `${before}${eol}${eol}`}# Added by create-ramonda${eol}${missing.join(eol)}${eol}`;
}

function writeProject({ targetDir, name, mode, addons }: ScaffoldOptions): void {
  mkdirSync(targetDir, { recursive: true });

  // Copy the base template for the chosen mode.
  cpSync(join(templatesDir, mode), targetDir, { recursive: true });

  // npm refuses to publish a file literally named `.gitignore`, so it ships as
  // `_gitignore`; restore the real name in the generated project.
  const gi = join(targetDir, "_gitignore");
  if (existsSync(gi)) renameSync(gi, join(targetDir, ".gitignore"));

  // Compose dependencies from the base + the chosen add-ons.
  const deps: Deps = { dependencies: {}, devDependencies: {} };
  deps.dependencies["@ramonda/core"] = ramonda("@ramonda/core");

  // The SSR template is a routed app — its SSG/SSR/ISR pipeline (per-route rendering modes)
  // is built on the router — so SSR always includes it, add-on chosen or not.
  if (addons.includes("router") || mode === "ssr") deps.dependencies["@ramonda/router"] = ramonda("@ramonda/router");
  if (addons.includes("query")) deps.dependencies["@ramonda/query"] = ramonda("@ramonda/query");
  if (addons.includes("form")) {
    deps.dependencies["@ramonda/form"] = ramonda("@ramonda/form");
    // An optional peer of the form package, and what every example on the Forms pages imports — a
    // project without it failed on the first one copied.
    deps.dependencies["bguard"] = tool("bguard");
  }
  if (addons.includes("lens")) deps.dependencies["@ramonda/lens"] = ramonda("@ramonda/lens");
  // A dependency, not a tool: a compiled block imports its runtime from the package.
  if (addons.includes("css")) {
    deps.dependencies["@ramonda/css"] = ramonda("@ramonda/css");
    useStyleBlocks(targetDir, mode);
  }
  if (addons.includes("devtools")) {
    deps.devDependencies["@ramonda/devtools"] = ramonda("@ramonda/devtools");
    importDevtools(targetDir, mode, addons);
  }
  // A tool the agent's client starts, so a devDependency, and the file such a client reads to start it.
  if (addons.includes("mcp")) {
    deps.devDependencies["@ramonda/mcp"] = ramonda("@ramonda/mcp");
    // Written out rather than `JSON.stringify`-ed: that puts `args` on three lines, and the project's
    // own `format:check` refused the file it had just been given.
    writeFileSync(join(targetDir, ".mcp.json"), MCP_FILE);
  }

  if (mode === "spa") {
    deps.devDependencies["vite"] = tool("vite");
  } else {
    // SSR: prod is an esbuild bundle served by a Node process that needs a DOM;
    // dev is a Vite middleware server (hot reload) — see server.mjs.
    //
    deps.devDependencies["vite"] = tool("vite");
    deps.devDependencies["esbuild"] = tool("esbuild");
    // The DOM installer, the shell fill and the cookie parser, from one place. They used to be
    // written into `server.mjs` and `scripts/prerender.mjs` per project, and the two copies drifted
    // — one moved to linkedom and the other did not, and the build died at prerender.
    //
    // A DEPENDENCY, and it brings its own DOM. The generated project names no DOM library at all:
    // linkedom was a devDependency here while `server.mjs` needed it to start, so `npm ci
    // --omit=dev` produced a project that built and then died on `ERR_MODULE_NOT_FOUND` — the very
    // fault this package was extracted to end. jsdom is still installed by the `testing` add-on
    // below, where it stands in for a BROWSER rather than a server.
    deps.dependencies["@ramonda/server"] = ramonda("@ramonda/server");
  }
  // The static context check runs as the first step of `build`, so a consumer that lost its
  // provider fails the build instead of quietly falling back to the default in someone's browser.
  // Its second binary, `ramonda-check-bundle`, runs at the END and parses what the build emitted.
  deps.devDependencies["@ramonda/check"] = ramonda("@ramonda/check");
  // Owns the three transform settings — `jsx`, `jsxImportSource`, `target` — so the generated
  // project names none of them. Both modes: the SPA config and the SSR dev server take the Vite
  // plugin, and the SSR production build spreads the esbuild options.
  deps.devDependencies["@ramonda/build"] = ramonda("@ramonda/build");
  deps.devDependencies["typescript"] = tool("typescript");
  deps.devDependencies["@types/node"] = tool("@types/node");

  if (addons.includes("testing")) {
    deps.devDependencies["vitest"] = tool("vitest");
    deps.devDependencies["@ramonda/testing-library"] = ramonda("@ramonda/testing-library");
    // Both modes now: the SSR server uses linkedom, so a scaffolded SSR project no longer has jsdom
    // from anywhere else — and `environment: "jsdom"` below would fail on a missing package.
    deps.devDependencies["jsdom"] = tool("jsdom");
    // `vite` is a PEER dependency of vitest (`^6 || ^7 || ^8`), and without it vitest has no
    // transform: measured on a scaffolded SSR project, where the .tsx reached the runtime
    // unchanged and the suite died with `SyntaxError: Invalid or unexpected token`. The SPA
    // template had it already, which is why only SSR was broken.
    deps.devDependencies["vite"] = tool("vite");
    writeTestingFiles(targetDir, mode, addons.includes("css"));
  }

  if (addons.includes("biome")) {
    deps.devDependencies["@biomejs/biome"] = tool("@biomejs/biome");
    writeBiomeConfig(targetDir, addons.includes("css"));
  }

  writePnpmSettings(targetDir);

  // Merge into the template's package.json, keeping its scripts.
  const pkgPath = join(targetDir, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
  pkg.name = name;
  pkg.dependencies = sortKeys({ ...(pkg.dependencies as object), ...deps.dependencies });
  pkg.devDependencies = sortKeys({ ...(pkg.devDependencies as object), ...deps.devDependencies });
  const extraScripts: Record<string, string> = {};
  // `vitest` alone WATCHES, so `npm test` in a pre-commit step or CI never returned.
  if (addons.includes("testing")) {
    extraScripts.test = "vitest run";
    extraScripts["test:watch"] = "vitest";
  }
  if (addons.includes("biome")) {
    // Biome cannot read a style block, so with blocks `src` goes through `ramonda-css`, which runs
    // this project's own biome over what it can parse and maps every position home. Biome's own run
    // takes the rest; `biome.json` leaves `src` out of it.
    const blocks = addons.includes("css");
    extraScripts.lint = blocks ? "biome lint . && ramonda-css lint src" : "biome lint .";
    extraScripts.format = blocks ? "biome format --write . && ramonda-css format src" : "biome format --write .";
    // The same, without writing — what `check` runs, so unformatted code fails it instead of passing.
    extraScripts["format:check"] = blocks ? "biome format . && ramonda-css format --check src" : "biome format .";
  }
  // `tsc` cannot read a style block; `ramonda-css` is the same check with blocks read.
  if (addons.includes("css")) extraScripts.typecheck = "ramonda-css";
  // One command for "is this project fine", which is what to run before a commit. `build` already
  // runs `ramonda-check` and the type check, so it is the last step and the only one always there.
  // The same list `AGENTS.md` describes the command from, so the two cannot disagree.
  extraScripts.check = checkSteps(addons)
    .map((step) => step.run)
    .join(" && ");
  pkg.scripts = { ...(pkg.scripts as object), ...extraScripts };
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  writeReadme(targetDir, addons);
  writeFileSync(join(targetDir, "AGENTS.md"), agentsFile(mode, addons));
  writeFileSync(join(targetDir, "CLAUDE.md"), CLAUDE_FILE);
}

/**
 * The `css` add-on: the page written in style blocks, under a strict `ramonda.css.ts`.
 *
 * The files that DIFFER are whole files in `templates/css/` — the config, and each mode's page.
 * Everything else is one line added to a file the base template already has, so that file has one
 * copy; each edit names the text it expects, and throws when the template no longer has it, so a
 * changed template fails the scaffolder's tests rather than producing a project without its plugin.
 */
function useStyleBlocks(targetDir: string, mode: Mode): void {
  cpSync(join(templatesDir, "css", "ramonda.css.ts"), join(targetDir, "ramonda.css.ts"));
  // What codegen writes from that config, committed beside it in this repository — so an editor
  // opened before the first `dev` already reads the tokens. The repository's own gate fails when it
  // no longer matches the config, so it cannot ship stale.
  cpSync(join(templatesDir, "css", "css-system"), join(targetDir, "css-system"), { recursive: true });
  cpSync(join(templatesDir, "css", mode), targetDir, { recursive: true });

  edit(join(targetDir, "vite.config.ts"), [
    [
      'import { ramonda } from "@ramonda/build/vite";\n',
      'import { ramonda } from "@ramonda/build/vite";\nimport { ramondaCss } from "@ramonda/css/vite";\n',
    ],
    ["plugins: [ramonda()],", "plugins: [ramonda(), ramondaCss()],"],
  ]);

  if (mode === "spa") return;

  edit(join(targetDir, "scripts", "build.mjs"), [
    [
      'import { ramonda, ramondaOptions } from "@ramonda/build/esbuild";\n',
      'import { ramonda, ramondaOptions } from "@ramonda/build/esbuild";\nimport { ramondaCss } from "@ramonda/css/esbuild";\n',
    ],
    [
      "  // Another bundler plugin goes after it, in both builds at once — `@ramonda/css`'s, for instance.\n" +
        "  plugins: [ramonda()],",
      "  // esbuild hands a file to the first plugin that loads it, and the compiler passes on one with a\n" +
        "  // style block, which it cannot parse — so it goes first, and the blocks after it. `filter` names the\n" +
        "  // files that may hold one, because esbuild hands a plugin a path rather than the code.\n" +
        "  plugins: [ramonda(), ramondaCss({ filter: /src\\/.*\\.tsx?$/ })],",
    ],
  ]);

  // The shell keeps only what a block cannot reach: the document itself.
  const shell = join(targetDir, "index.html");
  const html = readFileSync(shell, "utf8");
  const style = /    <style>[\s\S]*?<\/style>\n/;
  if (!style.test(html)) throw new Error("[create-ramonda] the SSR index.html has no <style> to replace");
  writeFileSync(shell, html.replace(style, readFileSync(join(templatesDir, "css", "shell-style.html"), "utf8")));
}

/** Each `[from, to]` once, in order — and a `from` the file does not hold is the template having moved. */
function edit(file: string, changes: readonly (readonly [string, string])[]): void {
  let text = readFileSync(file, "utf8");
  for (const [from, to] of changes) {
    if (!text.includes(from)) throw new Error(`[create-ramonda] ${file} no longer holds: ${from}`);
    text = text.replace(from, to);
  }
  writeFileSync(file, text);
}

/**
 * Imports the devtools panel from the app's entry, so it actually appears.
 *
 * ## Why the app has to ask
 *
 * Core loads the panel itself in a development build, but through a dynamic import whose
 * specifier is a VARIABLE and marked `@vite-ignore` — deliberately, so that `@ramonda/core`
 * does not make `@ramonda/devtools` a resolution requirement for every project that
 * type-checks it. A bundler therefore leaves the string alone, the browser tries to fetch
 * `@ramonda/devtools` as a URL, and core's `.catch()` swallows the failure by design (the
 * panel is optional). The result is silence: the add-on was installed and no badge ever
 * appeared. Measured on a scaffolded project before this.
 *
 * One line in the entry fixes it, and it belongs there rather than in core: the app is what
 * knows the panel was installed.
 *
 * Guarded so a production build drops it, with `import.meta.env.DEV` in both modes: the guard the
 * docs teach, and one `@ramonda/build` defines for Vite and for the SSR template's esbuild build
 * alike. The SSR entry used `__DEV__` once, while its own `global.d.ts` told a reader to use the
 * other. `check-scaffold.mjs` reads the production build for the panel, so a guard the build does
 * not fold is a failing gate, not a panel shipped quietly.
 */
function importDevtools(targetDir: string, mode: Mode, addons: readonly AddOn[]): void {
  const entry = mode === "spa" ? join(targetDir, "src", "main.tsx") : join(targetDir, "src", "entry-client.tsx");
  if (!existsSync(entry)) return;

  const guard = "import.meta.env.DEV";

  /**
   * A tab per package that has one, and each is its own import.
   *
   * A package ANNOUNCES what it holds with an event and never imports the module that describes
   * it — so that description is only in the bundle of an app that asked for it. That is why these
   * are separate lines rather than something `@ramonda/devtools` pulls in: it cannot reach them,
   * and should not be able to.
   */
  const panels: string[] = [];
  if (addons.includes("query")) panels.push('  void import("@ramonda/query/devtools");');
  if (addons.includes("form")) panels.push('  void import("@ramonda/form/devtools");');

  const body = ['  void import("@ramonda/devtools");', ...panels].join("\n");
  const line = `
// The devtools panel — press Alt+D, or click the round R badge. Development only: this
// branch is dropped from a production build, so the panel is never shipped.
if (${guard}) {
${body}
}
`;

  writeFileSync(entry, `${readFileSync(entry, "utf8").trimEnd()}\n${line}`);
}

/**
 * Lets pnpm run esbuild's install script, without which a scaffolded project does not start.
 *
 * ## What goes wrong without it
 *
 * pnpm 10, 11 and 12 refuse to run a dependency's build scripts until the project says which are
 * allowed, and they exit NON-ZERO when any were skipped:
 *
 * ```
 * [ERR_PNPM_IGNORED_BUILDS] Ignored build scripts: esbuild@0.28.1
 * ```
 *
 * esbuild's script is what puts its platform binary in place, so `pnpm dev` then fails on
 * every fresh project — measured on both templates, because SSR depends on esbuild directly
 * and the SPA gets it through vite.
 *
 * This monorepo did not catch it at the time: it pinned `pnpm@9.0.0`, which had no such gate.
 *
 * ## Why both keys, and why a YAML file rather than package.json
 *
 * `pnpm-workspace.yaml` is where pnpm 10+ keeps settings, workspace or not — pnpm 11 writes
 * one itself when it wants an answer. The key changed between versions, so both are written:
 * `allowBuilds` is pnpm 11's and 12's, `onlyBuiltDependencies` is pnpm 10's. Verified against
 * each (11: exit 0 with either, 10: exit 0 with both, 12.10.1: exit 0 with both and no warning
 * about the key it does not read).
 *
 * The `pnpm` field in package.json is deliberately NOT used: pnpm 11 and 12 warn that they no
 * longer read it.
 *
 * Written for every project rather than only for pnpm users. It is four lines, npm and yarn
 * ignore it, and the alternative is a project that breaks for whoever clones it with pnpm.
 */
function writePnpmSettings(targetDir: string): void {
  writeFileSync(
    join(targetDir, "pnpm-workspace.yaml"),
    `# For pnpm only — npm and yarn ignore this file, and it does not make this project a workspace.
# esbuild needs its install script to put the platform binary in place. pnpm 11+ reads
# \`allowBuilds\`, pnpm 10 reads \`onlyBuiltDependencies\`; both are here so either works.
allowBuilds:
  esbuild: true
onlyBuiltDependencies:
  - esbuild
`,
  );
}

/** A vitest config + one example test, dropped in when the Testing add-on is picked. */
/**
 * `vitest.config.ts` takes the plugins the app's own Vite config takes, because the tests go through
 * the same transform. It held an `esbuild` block once, and on Vite 8 that reaches Oxc only as JSX
 * settings — the decorators stayed in and the first `vitest run` died with a `SyntaxError`.
 */
function writeTestingFiles(targetDir: string, mode: Mode, css: boolean): void {
  writeFileSync(
    join(targetDir, "vitest.config.ts"),
    `import { defineConfig } from "vitest/config";
import { ramonda } from "@ramonda/build/vite";
${css ? 'import { ramondaCss } from "@ramonda/css/vite";\n' : ""}
export default defineConfig({
  plugins: [ramonda()${css ? ", ramondaCss()" : ""}],
  test: {
    environment: "jsdom",
    // What lets @ramonda/testing-library register its cleanup: without it each test's tree stays
    // mounted, and the second test to mount the app found the first one's Router still live.
    globals: true,
  },
});
`,
  );

  const dir = join(targetDir, "src");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "App.test.tsx"),
    `import { expect, test } from "vitest";
import { render } from "@ramonda/testing-library";
import { App } from "./App";

test("renders the heading", () => {
  const { container } = render(<App />);
  expect(container.textContent).toContain("Ramonda");
});
`,
  );
  if (mode === "ssr") writeFileSync(join(dir, "every-page.test.tsx"), EVERY_PAGE_TEST);
}

/**
 * Every page rendered on the server and hydrated, at the address a reader opens.
 *
 * In an app with a test for each page, a query or a hash read into the markup of a baked page passed the
 * build, the types and all of those tests, and broke hydration in the browser. The build never renders a
 * route with a `:param` that answers per request, so a page that threw there passed it too. This is the one
 * step that sees both. It is the app's own file: everything in it is already exported by a package or by
 * `entry-server.tsx`.
 */
const EVERY_PAGE_TEST = `import type { PathOf } from "@ramonda/router";
import { render } from "@ramonda/testing-library";
import { expect, test } from "vitest";
import { App, type routes } from "./App";
import { plan, render as renderOnServer } from "./entry-server";

/**
 * An address for every page, as a reader opens it: with the query or the hash the page reads, where it
 * reads one. A new route fails the type check here until it has an address.
 */
const pages: Record<PathOf<typeof routes> | "*", string> = {
  "/": "/",
  "/about": "/about",
  "/hello/:name": "/hello/world",
  "*": "/no/such/page",
};

// Rendered on the server, then taken over in the browser. A diagnostic on the way fails the test, and
// RMD007 is the one to expect: the two sides rendered different output.
test.each(Object.entries(pages))("%s renders on the server and hydrates", async (route, address) => {
  const opened = new URL(address, window.location.origin);
  // A hash is never sent to a server, and a page baked at build was rendered before anyone's query.
  const asked = new URL(opened.pathname, opened);
  // Not found is rendered on request too, but for a site with no server at all.
  const { server, isr } = plan();
  const hasServer = server.length + isr.length > 0;
  if (server.includes(route) || (route === "*" && hasServer)) asked.search = opened.search;

  window.history.replaceState(null, "", asked);
  const { html, portals, redirect, status } = await renderOnServer({ url: asked });
  expect(redirect, "this address redirects: give the page one that shows it").toBeUndefined();
  expect(status, "another page answers at this address").toBe(route === "*" ? 404 : 200);

  // A named portal's block stands outside the app, where the server's page puts it.
  document.body.innerHTML = Object.entries(portals ?? {})
    .map(([name, block]) => \`<div data-ramonda-portal-target="\${name}">\${block}</div>\`)
    .join("");
  const { container } = render(<App />, { url: address, hydrate: html });
  expect(container.textContent).not.toBe("");
});
`;

/**
 * A Biome config, dropped in when the Biome add-on is picked — one tool for both
 * linting and formatting. `preset: "recommended"` is Biome 2.x's non-deprecated way
 * to turn on the recommended lint rules; `vcs.useIgnoreFile` keeps it off .gitignored
 * paths (dist, node_modules). The schema version tracks tool("@biomejs/biome") so the two never drift.
 */
function writeBiomeConfig(targetDir: string, blocks: boolean): void {
  const version = tool("@biomejs/biome").replace(/^\D*/, "");
  const config = {
    $schema: `https://biomejs.dev/schemas/${version}/schema.json`,
    vcs: { enabled: true, clientKind: "git", useIgnoreFile: true },
    files: {
      ignoreUnknown: true,
      // `src` is the wrapper's — see the scripts — and the build's output and the generated tokens
      // are nobody's to lint or format.
      ...(blocks ? { includes: ["**", "!src", "!dist", "!css-system"] } : {}),
    },
    formatter: { enabled: true, indentStyle: "space", indentWidth: 2, lineWidth: 120 },
    linter: {
      enabled: true,
      rules: {
        preset: "recommended",
        // A label around a <Select> or <TextArea> names a control — biome knows only the tags, which
        // Ramonda refuses in their favour, and reported every such label.
        a11y: {
          noLabelWithoutControl: { level: "error", options: { inputComponents: ["Select", "TextArea"] } },
        },
      },
    },
    javascript: { formatter: { quoteStyle: "double" } },
  };
  // A list of short strings on one line, which is how biome itself writes one — so the project's
  // first `biome format .` does not report the config it was given.
  const text = JSON.stringify(config, null, 2).replace(
    /\[\n\s*("[^"\n]*",?\n\s*)+\]/g,
    (list) =>
      `[${list
        .slice(1, -1)
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .join(" ")}]`,
  );
  writeFileSync(join(targetDir, "biome.json"), text + "\n");
}

/**
 * What the README adds to the template's: where to begin with each package chosen, and what
 * `typecheck` is when it is not `tsc`. A package chosen at the start was installed and then never
 * mentioned again, so the first step with each started from a blank page.
 */
function writeReadme(targetDir: string, addons: readonly AddOn[]): void {
  const path = join(targetDir, "README.md");
  const parts = [readFileSync(path, "utf8").trimEnd()];
  if (addons.includes("css")) {
    parts.push(
      "## Type checking",
      "`typecheck` runs `ramonda-css`, not `tsc`: the same check, reading style blocks too, which `tsc` cannot parse.",
    );
  }
  if (addons.includes("css") && addons.includes("biome")) {
    // Found by the second trial: `biome.json` alone reads as "src is never linted", and JSON has no
    // comment to say otherwise.
    parts.push(
      "## Linting and formatting",
      "`biome.json` leaves `src` out, and that is not `src` going unlinted: `npm run lint` and `npm run format` hand it to `ramonda-css lint src` and `ramonda-css format src`, which run this project's own Biome over every file in it — plain `.ts` too — and read the style blocks Biome cannot parse.",
    );
  }
  parts.push(
    "## Before a commit",
    "`npm run check` runs lint and the tests, where the project has them, then the build — which type-checks and runs `ramonda-check`.",
  );
  if (addons.length > 0) {
    parts.push("## The packages you chose", addons.map(readmeLine).join("\n"));
  }
  writeFileSync(path, `${parts.join("\n\n")}\n`);
}

function sortKeys(obj: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
}

// Run the interactive flow when invoked as the CLI. Compare REAL paths: npm/npx
// run the bin through a symlink (node_modules/.bin/create-ramonda), so
// `process.argv[1]` is the symlink while `import.meta.url` is the real file —
// a raw string compare fails and nothing happens. `realpathSync` resolves both.
let invokedAsCli = false;
try {
  invokedAsCli =
    Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch {
  invokedAsCli = false;
}
if (invokedAsCli) {
  main().catch((err) => {
    p.log.error(String(err instanceof Error ? err.stack : err));
    process.exit(1);
  });
}
