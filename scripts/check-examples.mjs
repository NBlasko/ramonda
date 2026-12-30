/**
 * Type-checks every code block in the documentation and in the packages' READMEs.
 *
 * ## The fault it exists for
 *
 * `packages/query/README.md` called `draft(title)`. Nothing named `draft` exists anywhere in the
 * repository, so that example could never have run — and it sat there because the same example lives
 * in three hand-maintained copies (the docs page, this README, and a doc comment on `Mutation`) and
 * one of them drifted. Nothing compiled any of them.
 *
 * Measured before this was written: 265 blocks across the docs and the READMEs, 41 examples that
 * exist in more than one place, and no check of any kind over any of them.
 *
 * ## Why a preamble, rather than making every block a whole file
 *
 * Most blocks are fragments on purpose — `api.createTodo(title)` is the reader's own code, and a
 * block that had to declare `api`, `Todo` and a schema before it could show one line would teach
 * worse. So the context is declared ONCE per section, in an ordinary `.ts` file the editor checks
 * too, and prepended to every block on the pages below it.
 *
 * That is what makes `draft` a failure and `api` a fact: `api` is declared in a preamble because
 * somebody decided it should be, and `draft` is not because nobody ever did.
 *
 *   node scripts/check-examples.mjs           # check everything
 *   node scripts/check-examples.mjs query     # only paths containing "query"
 */
import { analyzeProgram } from "@ramonda/check";
import { checkSource, mayHoldABlock, virtualFile } from "@ramonda/css/compiler";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync, globSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const filter = process.argv[2];

/* ── what counts as an example ─────────────────────────────────────────────────────────────── */

/**
 * A fenced block worth checking.
 *
 * `sh`, `json`, `jsonc` and the rest are not TypeScript. A `tsx` block of one line is usually a
 * signature being pointed at rather than code, and wrapping it in a file to check it would report
 * on something nobody wrote.
 */
const CHECKED = new Set(["ts", "tsx"]);

/**
 * What this check does not ask of an example, and why.
 *
 * Each of these is a question about a whole program, and a documentation block is deliberately not
 * one. Leaving them on would report the docs for being docs, and a gate that cries wolf is a gate
 * somebody turns off.
 */
const IGNORED = new Set([
  // 2307 — a module the block imports that is not Ramonda's. `import { z } from "zod"` is the
  // reader's dependency, not ours to resolve.
  2307,
  // 2515 — a class that does not implement `render`. Showing ONE member of a component is how most
  // of these pages teach; requiring `render` beside it would put noise in every example.
  2515,
  // 2564 — a property with no initializer. `@state count: number;` is the shape being pointed at.
  2564,
]);

/**
 * Which reports a block's fence says to expect: `true` for all of them, a set for named ones.
 *
 * `undefined` when the fence says nothing, which is the ordinary case and the one that must stay
 * cheap to read.
 */
function reportsAllowedBy(attrs) {
  const marker = /expect-report(?::([\w+-]+))?/.exec(attrs);
  if (marker === null) return undefined;
  return marker[1] === undefined ? true : new Set(marker[1].split("+"));
}

function blocksIn(file) {
  const text = readFileSync(file, "utf8");
  const out = [];
  const pattern = /```(\w+)([^\n]*)\n([\s\S]*?)```/g;
  for (const match of text.matchAll(pattern)) {
    const [, lang, attrs, code] = match;
    if (!CHECKED.has(lang)) continue;
    /**
     * A ONE-LINE fence is a fragment, not a program — and it is kept rather than dropped.
     *
     * It used to be a bare `continue`, the only skip in this file with no reason written beside it,
     * and it took the fence out of BOTH halves. Two of them carry an `expect-report`, which says a
     * rule fires on them; nothing ever asked. Worse, the stale-marker check at the foot of this file
     * walks `units`, so a marker on a dropped fence was invisible in both directions — never
     * verified, and never reported as silencing nothing. A check with a hole of exactly the shape it
     * exists to close.
     *
     * So a fragment is a unit that the TYPE half leaves out. `<Row item={item} />` cannot be a
     * program — `Row` and `item` are nobody's — which is what the skip was really about. The CSS
     * rules need no program, so a one-liner holding a block is checked like any other, and a marker
     * that silences nothing is reported by the check that already exists for it.
     */
    const fragment = code.trim().split("\n").length < 2;
    // ```ts expect-error — a block that shows what a MISTAKE looks like. The bguard page teaches
    // that `ctx.sibling((row) => row.kynd)` does not compile; reporting it would be reporting the
    // lesson. markdown-it hands the language and the attributes separately, so the marker costs no
    // highlighting.
    // ```tsx alternatives — two ways of writing the same thing, shown side by side. As one file
    // they collide, and the collision is the point rather than a fault.
    /**
     * ```tsx module:./theme — this block IS that module for the rest of the page.
     *
     * A page that teaches a two-file shape had no way to be checked: the theme example on
     * `style-blocks.md` was marked `alternatives` and therefore checked by nothing, which is the
     * "docs can lie and pass" fault this gate exists for, sitting on the gate's own flagship page.
     *
     * The block is still checked itself. It is also written into the work directory under the name
     * the specifier asks for, so `import { accent } from "./theme"` resolves for `tsc`, and handed
     * to the CSS rules as text so a `@@property` in it resolves for them too.
     */
    const provides = /(?:^|\s)module:(\S+)/.exec(attrs)?.[1];

    if (attrs.includes("expect-error") || attrs.includes("alternatives")) {
      expected.push({ file, line: text.slice(0, match.index).split("\n").length + 1 });
      continue;
    }
    // The line the code starts on, so an error can name a place in the markdown.
    const line = text.slice(0, match.index).split("\n").length + 1;
    // ```tsx expect-report — the block COMPILES, and `ramonda-check` reports it on purpose. The
    // diagnostics page is built of these: `@state onPick = () => {}` is there to be wrong, and a
    // gate that failed on it would be failing on the lesson. Unlike `expect-error` the block is
    // still type-checked, because a demonstration of one fault may not quietly carry another.
    //
    // ```tsx expect-report:row-without-a-key — the same, for ONE named rule. A page teaches in an
    // order: `lists/index.md` shows `list()` at its simplest and explains identity two sections
    // later, so the first example is reported and is not wrong. Naming the rule keeps every OTHER
    // rule live on the block, which is the difference between a gate and a gate people switch off.
    // Several rules are separated by `+`.
    out.push({ code, line, provides, fragment, expectReport: reportsAllowedBy(attrs) });
  }
  return out;
}

/**
 * The declaration files a block is checked against, outermost first.
 *
 * They are AMBIENT — `declare global` in a `.d.ts` — rather than text pasted above the block, and
 * that is what makes the arrangement work. A block stays its own module, so it may import
 * `Component` itself without colliding with the context, and every error points at the line the
 * reader can see instead of one shifted by however long the preamble was.
 *
 * A page inherits `content/_preamble.d.ts`, then its own section's, then one named for the page.
 * Every one is optional.
 */
function preamblesFor(file) {
  const found = [];
  const add = (path) => {
    if (existsSync(path)) found.push(path);
  };
  if (file.startsWith("apps/docs/content/")) {
    add(join(repo, "apps/docs/content/_preamble.d.ts"));
    const dir = dirname(file);
    if (dir !== "apps/docs/content") add(join(repo, dir, "_preamble.d.ts"));
    add(join(repo, file.replace(/\.md$/, ".preamble.d.ts")));
  } else {
    add(join(repo, "packages/_preamble.d.ts"));
    add(join(repo, dirname(file), "README.preamble.d.ts"));
  }
  return found;
}

/**
 * Every name Ramonda exports, as an ambient global.
 *
 * Derived from the packages' own declarations rather than written down, and that is the point: when
 * an export is renamed the global is renamed with it, and any example still using the old name stops
 * compiling. Written by hand it would be one more copy to drift — which is the fault this whole
 * script exists for.
 *
 * A fragment may still import what it uses; an import shadows a global, so both spellings check.
 */
/**
 * Names the DOM already owns.
 *
 * `@ramonda/router` exports `Navigator`, and so does `lib.dom` — as a `var`, which a `declare global`
 * of ours cannot outrank. So those names are left out of the generated globals, and diagnostics that
 * mention one are skipped: in real code the reader imports the router's, and an import shadows a
 * global, so the ambiguity exists only in a fragment that shows no imports.
 *
 * Read from TypeScript's own lib rather than listed here, so it stays true as TypeScript changes.
 */
function domGlobals() {
  const lib = join(dirname(fileURLToPath(import.meta.resolve("typescript"))), "lib.dom.d.ts");
  const names = new Set();
  try {
    const text = readFileSync(lib, "utf8");
    for (const m of text.matchAll(/^declare var (\w+)\s*:/gm)) names.add(m[1]);
  } catch {
    // No lib to read means no collisions can be detected; the errors will say so plainly.
  }
  return names;
}

const DOM_GLOBALS = domGlobals();

/** Ramonda names the DOM also owns, filled in as the globals are generated and skipped when reporting. */
const shadowed = new Set();

/** Blocks that are not one program — a mistake shown on purpose, or two alternatives. */
const expected = [];

/**
 * The framework's own names, read from the BUILT `.d.ts` rather than written down here — which is
 * why this runs after `turbo run build` in `pnpm check`. Measured with `packages/core/dist` moved
 * aside: the globals come out empty and every example fails on `Component`. On a fresh checkout
 * that is what CI would see, so the order in the script is load-bearing rather than tidy.
 */
function ramondaGlobals(except = new Set()) {
  const values = new Set();
  const types = new Set();
  const classes = new Set();
  const taken = new Set();
  /** Each type's parameter list, so the alias can pass them through rather than swallowing them. */
  const generics = new Map();

  /**
   * Every ENTRY POINT, not only the main one.
   *
   * `index.d.ts` alone left a hole with no way to notice it: `IsrStore` is exported from
   * `@ramonda/router/server`, so the store example on the ISR modes page could not be annotated with
   * it, and stood as an untyped object literal. It could have drifted from the interface it teaches
   * and this gate would have said nothing — which is the one thing a gate exists to stop.
   *
   * Read from `dist` rather than from source, exactly as the main entries are. The alternative — a
   * preamble importing the type — pulls the router's SOURCE and its whole import graph into a
   * program configured with `types: []`, and the file it is written in stops applying: measured, 46
   * errors across 19 blocks, none of them about ISR.
   *
   * Sorted so `index.d.ts` comes first and wins any name it shares with a sibling entry, which is
   * what `taken` below decides. `server.d.ts` and `server.browser.d.ts` export the same names for
   * two environments, and the main entry is the one a reader means.
   */
  const entries = globSync("packages/*/dist/*.d.ts", { cwd: repo })
    .filter((path) => !path.split("/").pop().includes("-"))
    .sort((a, b) => Number(b.endsWith("index.d.ts")) - Number(a.endsWith("index.d.ts")));

  for (const declaration of entries) {
    const pkg = declaration.split("/")[1];
    const entry = declaration
      .split("/")
      .pop()
      .replace(/\.d\.ts$/, "");
    const base = pkg === "core" ? "@ramonda/core" : `@ramonda/${pkg}`;
    const specifier = entry === "index" ? base : `${base}/${entry}`;
    const text = readFileSync(join(repo, declaration), "utf8");
    const exported = [...text.matchAll(/^export (?:type )?\{([^}]*)\};/gms)].flatMap((m) => m[1].split(","));

    /**
     * What each name IS, read off its declaration across the whole build rather than off the export
     * list. The list is not enough: core exports `RamondaNode` with no `type` modifier even though
     * it is one, and its declaration lives in a chunk the entry only re-exports from. Declared as a
     * value it made every `: RamondaNode` in the docs an error — fifty of them.
     */
    const declaredType = new Set();
    const declaredClass = new Set();
    for (const part of globSync(`packages/${pkg}/dist/*.d.ts`, { cwd: repo })) {
      const partText = readFileSync(join(repo, part), "utf8");
      // The parameter list may contain defaults (`<Input = unknown, Output = Input>`) and nested
      // angles, so it is matched by balance rather than by "anything but `=`".
      for (const m of partText.matchAll(/^(?:declare )?(?:type|interface) (\w+)(<(?:[^<>]|<[^<>]*>)*>)?[\s={]/gm)) {
        declaredType.add(m[1]);
        // Its type parameters, kept so the alias below can pass them through. Without this
        // `StandardSchemaV1<Signup, Signup>` collapsed to `StandardSchemaV1<unknown, unknown>`
        // and every `f.email` on the form pages became an error about a name the schema has.
        if (m[2] && !generics.has(m[1])) generics.set(m[1], m[2]);
      }
      // A class is a value AND a type. Declared only as a value, `<This extends Component>` in a
      // doc example failed on the framework's own base class.
      for (const m of partText.matchAll(/^(?:declare )?(?:abstract )?class (\w+)/gm)) declaredClass.add(m[1]);
    }

    for (const raw of exported) {
      const entry = raw.trim();
      if (entry === "") continue;
      const name = entry
        .replace(/^type /, "")
        .split(" as ")
        .pop()
        .trim();
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
      // A preamble beside the page says what this name means THERE, and that is more specific than
      // the framework's export of the same word — `lens` uses `state` for the reader's object while
      // core exports `state` as a decorator. The local declaration wins.
      if (except.has(name)) continue;
      // The DOM already declares this one, and its `var` wins over anything we add.
      if (DOM_GLOBALS.has(name)) {
        shadowed.add(name);
        continue;
      }
      // A name two packages both export is declared once; the first wins, which is core.
      if (taken.has(name)) continue;
      taken.add(name);
      const isType = entry.startsWith("type ") || declaredType.has(name);
      (isType ? types : values).add(`${name}\u0000${specifier}`);
      // Both, for a class: the constructor to call and the instance type to extend.
      if (declaredClass.has(name)) classes.add(`${name}\u0000${specifier}`);
    }
  }

  const lines = [
    "// Generated per run from the packages' own .d.ts — never committed.",
    "export {};",
    "declare global {",
  ];
  for (const entry of values) {
    const [name, from] = entry.split("\u0000");
    lines.push(`  const ${name}: typeof import("${from}")["${name}"];`);
  }
  for (const entry of types) {
    const [name, from] = entry.split("\u0000");
    const params = generics.get(name);
    if (params === undefined) {
      lines.push(`  type ${name} = import("${from}").${name};`);
      continue;
    }
    // `<S extends Schema = Schema, T = unknown>` on the left, `<S, T>` on the right.
    const names = params
      .slice(1, -1)
      .split(",")
      .map((part) => part.trim().split(/[\s=]/)[0])
      .filter(Boolean);
    lines.push(`  type ${name}${params} = import("${from}").${name}<${names.join(", ")}>;`);
  }
  for (const entry of classes) {
    const [name, from] = entry.split("\u0000");
    lines.push(`  type ${name}<P = any> = InstanceType<typeof import("${from}")["${name}"]>;`);
  }
  lines.push("}");
  return lines.join("\n");
}

/** A documented example misusing a variable it imports from `../css-system`. See `SELFTEST=system`. */
const PLANTED_SYSTEM = `import { $color } from "../css-system";

export const planted: number = $color.accent;
`;

/**
 * A documented example with a style block whose property does not exist. See `SELFTEST=block`.
 *
 * `packages/_preamble.d.ts` is what gives it `Component`, the same as any README block.
 */
const PLANTED = `export class Planted extends Component {
  render() {
    return (
      <div css=@@(
        display: flex;
        dsiplay: flex;
      )>x</div>
    );
  }
}
`;

/**
 * The smallest wrapper that makes a block parse.
 *
 * Plenty of examples are deliberately not whole files — a run of class members with no class around
 * them, a couple of properties from an options object. Asking an author to write the wrapper would
 * put ceremony in the docs to satisfy a script, so the script finds it instead: try the block as it
 * is, then inside a class, then inside a method. The first that parses is the one used, and its
 * `offset` is how many lines were added above so an error still names the right line.
 *
 * `export {}` makes the file a module, which is what a fragment with a top-level `await` needs and
 * what stops a `const` in one block colliding with the same name in another.
 *
 * ## A `@@( … )` style block is read first, and that is not a convenience
 *
 * The syntax is not TypeScript, so no wrapper makes it parse and every attempt returns `null` — the
 * block is filed under "not standalone code and skipped" and the run exits 0. **Measured by planting
 * a wrong example into a real README: `dsiplay: flex` was skipped in silence**, in a repository that
 * has already shipped three wrong examples exactly that way.
 *
 * So a block holding one is turned into its virtual reading before anything tries to wrap it, and
 * the reading is line for line — which is what lets an error still name the author's own line, since
 * this reports by line and has no source map to consult.
 */
function shape(code) {
  /**
   * The shape is decided from the AUTHOR's code, kept before the virtual reading replaces it.
   *
   * The heuristics below ask whether a block uses `this.`, whether it already IS a class, and
   * whether it opens with a `const` — and the virtual file answers all three wrongly. Its preamble
   * is one long line that the author's first line continues, so `/^\s*class /m` finds nothing in a
   * block that is a class declaration: measured, `class A extends Component<…>` holding a block was
   * wrapped in a class BODY and reported `TS1184: Modifiers cannot appear here` six times, about a
   * wrapper its author never wrote.
   */
  const written = code;

  /**
   * The virtual reading, when there is one. Strict: a documented example of a syntax IS the place a
   * malformed block must be caught, and the tolerant reading would quietly accept `disp`.
   */
  if (mayHoldABlock(code)) {
    /**
     * The project's OWN property map when there is one, and the shipped one when there is not.
     *
     * It was pinned to the shipped map, and that is what a project WITHOUT a config is checked
     * against — so `$color.accent` on a page about declaring variables came back
     * `Property 'color' does not exist on type '"Declare your variables in ramonda.css.ts…"'`. The
     * examples were being checked as a project that had never run codegen, which is not the project
     * any page here describes.
     */
    const virtual = virtualFile(code, { properties: generated ?? "@ramonda/css/properties" });
    if (virtual !== undefined) code = virtual.code;
  }

  // The filler `render` is only added when the fragment has none of its own. Plenty of blocks ARE a
  // `render` — `render() { return <p/>; }` is how the JSX page opens — and adding a second one made
  // every such block report a duplicate implementation.
  const filler = /^\s*(?:public |private |protected )?render\s*\(/m.test(code)
    ? ""
    : "  render(): any { return null; }\n";
  // Imports have to stay at the top of the file, so a block that has them AND uses `this` is split:
  // the imports keep their place and the rest goes in the class. `lens/index.md` is one of these.
  const importLines = [];
  const rest = [];
  for (const line of code.split("\n")) {
    (/^\s*import\s/.test(line) ? importLines : rest).push(line);
  }
  const head = importLines.length === 0 ? "" : `${importLines.join("\n")}\n`;
  const body = rest.join("\n");
  const offsetFor = (added) => (importLines.length === 0 ? added : added - importLines.length);

  const attempts = [
    { text: `${code}\nexport {};\n`, offset: 0 },
    // `render` is abstract on `Component`, so the wrapper has to satisfy it — otherwise every
    // wrapped fragment reports a missing member that its author never wrote.
    {
      text: `${head}class __Example extends Component<any> {
  [key: string]: any;
${body}
${filler}}
export {};
`,
      offset: offsetFor(2),
    },
    {
      // `async`, because a fragment may `await` at what is its own top level.
      text: `${head}class __Example extends Component<any> {
  [key: string]: any;
  render(): any { return null; }
  async __body() {
${body}
  }
}
export {};
`,
      offset: offsetFor(4),
    },
    {
      // Siblings. `<input {...a} />` beside `<input {...b} />` is two top-level elements, which is
      // not one expression and not a statement list either — and it is how a page shows two ways of
      // writing the same attribute. Ramonda has no fragment to wrap them in, so a `<div>` does it.
      text: `${head}class __Example extends Component<any> {
  [key: string]: any;
  render(): any {
    return (
      <div>
${body}
      </div>
    );
  }
}
export {};
`,
      offset: offsetFor(5),
    },
  ];
  // A block whose statements start with `this.` PARSES on its own — at the top of a module `this`
  // is legal and means nothing — and then every property on it is reported as possibly undefined,
  // about something the example never wrote. It belongs in a class.
  const needsClass =
    (/\bthis\./.test(written) || /^\s*return\s/m.test(written)) &&
    // What exports is a file already, and `return` in it is its own function's.
    !/^\s*(?:@|class |export |abstract class )/m.test(written);

  // A block with a top-level `const` cannot be a class BODY — it has to be inside a method. Both
  // shapes parse, so the choice has to be made here rather than left to the first that does.
  const needsMethod = /^\s*(?:const|let|var)\s/m.test(written);

  for (const [index, attempt] of attempts.entries()) {
    if (index === 0 && needsClass) continue;
    if (index === 1 && needsClass && needsMethod) continue;
    const sf = ts.createSourceFile("probe.tsx", attempt.text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
    if (sf.parseDiagnostics.length === 0) return attempt;
  }
  return null;
}

/**
 * The names a `.d.ts` declares at the top of its `declare global` block.
 *
 * Text, not the type-checker: these files are small and hand-written, and running a program to read
 * them would mean a program per preamble before the programs that use them.
 */
function declaredIn(text) {
  return new Set([...text.matchAll(/^  (?:class|interface|const|type|function) (\w+)/gm)].map((m) => m[1]));
}

/**
 * The same file with some declarations taken out.
 *
 * This is what makes the preambles a HIERARCHY rather than a pile. `query/testing.md` defines its own
 * `mount()` helper in one block and uses it in the next; `mount` is also a Ramonda decorator, and the
 * section preamble has no reason to know that one page means something else by it. Without this the
 * outer declaration won and the page-level one was silently ignored.
 */
function withoutNames(text, names) {
  if (names.size === 0) return text;
  const lines = text.split("\n");
  const kept = [];
  let skipDepth = null;
  for (const line of lines) {
    if (skipDepth !== null) {
      skipDepth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
      if (skipDepth <= 0) skipDepth = null;
      continue;
    }
    const match = /^  (?:class|interface|const|type|function) (\w+)/.exec(line);
    if (match && names.has(match[1])) {
      const opens = (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
      if (opens > 0) skipDepth = opens;
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

/* ── assemble ──────────────────────────────────────────────────────────────────────────────── */

const files = [
  ...globSync("apps/docs/content/**/*.md", { cwd: repo }),
  ...globSync("packages/*/README.md", { cwd: repo }),
].filter((f) => !filter || f.includes(filter));

const work = mkdtempSync(join(tmpdir(), "ramonda-examples-"));

/**
 * The docs' own `ramonda.css.ts`, carried into the work directory and generated from.
 *
 * Every block is checked here rather than where the page lives, so a config beside the page is
 * nowhere the checker would walk up to. Without it `$color.accent` is
 * `Property 'color' does not exist on type '"Declare your variables in ramonda.css.ts…"'` — the
 * message this package shows a project that has not declared anything, shown to a page ABOUT
 * declaring things.
 *
 * Copied rather than reinvented, so the examples are checked against a config a reader could
 * actually write, and a variable a page uses without declaring is still the page being wrong.
 */
/** The generated property map every block on this site is checked against — see `shape`. */
let generated;

const cssConfig = join(repo, "apps", "docs", "ramonda.css.ts");
if (existsSync(cssConfig)) {
  writeFileSync(join(work, "ramonda.css.ts"), readFileSync(cssConfig, "utf8"));
  // The config is RUN, not read, so its `import { kind } from "@ramonda/css/config"` has to
  // resolve — and a fresh temp directory has nothing to resolve it from.
  symlinkSync(join(repo, "node_modules"), join(work, "node_modules"));
  execFileSync(process.execPath, [join(repo, "packages", "css", "bin.mjs"), "codegen"], {
    cwd: work,
    stdio: "ignore",
  });
  if (existsSync(join(work, "css-system", "index.ts"))) generated = join(work, "css-system", "index.ts");
}

/**
 * `./routes` — the module every routed app has, so an example can import from it and be checked.
 *
 * An example imports `Link` and `Navigator` from `@ramonda/router` and `routes` from here. Every
 * block is written flat into this directory, so a sibling `routes.d.ts` is what `./routes` resolves
 * to from any of them.
 */
writeFileSync(
  join(work, "routes.d.ts"),
  `import type { RouteConfig } from "@ramonda/router";

export declare const routes: RouteConfig;
`,
);

/**
 * The registration an app writes beside its table — LOOSE, a table of any path — for every program
 * whose examples do not write their own.
 *
 * Without one, every `<Link href>` in an example is refused by the unregistered type, which is right
 * for an app and wrong for a page showing one component.
 */
/**
 * An example that writes its OWN registration keeps it, checked, under a name of its own.
 *
 * A section's pages are one program, and a registration is global to its program: the one
 * `routing/index.md` teaches typed every href on `routing/links.md` against its three paths, and two
 * pages registering two tables was a conflict (TS2717). Renamed, the block still has to type-check —
 * `typeof routes` has to be a table — and it registers nothing for anyone else.
 */
function ownRegistration(text, path) {
  const tag = path.replace(/[^\w]/g, "_").slice(-40);
  return text.replace(/\binterface Routes\b/g, `interface Routes_${tag}`);
}

const LOOSE_REGISTRATION = `import type { RouteConfig } from "@ramonda/router";
declare module "@ramonda/router" {
  interface Routes {
    // Any path, and any \`:param\` pattern too — a bare \`RouteConfig\` has no pattern, so
    // \`params("/players/:id")\` was typed against nothing. Its own name, so no example's \`app\` meets it.
    examples: RouteConfig<\`/\${string}\` | \`/\${string}:\${string}\`>;
  }
}
export {};
`;

const units = [];

const unparseable = [];

/**
 * `SELFTEST=block` plants a documented example whose style block is wrong.
 *
 * The fault this guards is the one measured before the virtual reading existed: the block never
 * parses, so every wrapper `shape` tries returns `null`, the block is filed under "not standalone
 * code and skipped", and **the run exits 0**. Silence, in a repository that has already shipped three
 * wrong examples exactly that way.
 *
 * So the floor is asserted rather than assumed: with this set, a run that does NOT report the planted
 * block is a run that has gone blind again.
 */
/**
 * `SELFTEST=system` plants an example that reads a variable through the project's generated module,
 * the way the variables page teaches — `import { $color } from "../css-system"` — and misuses it.
 *
 * Measured before this existed: the work directory is flat, so `../css-system` resolved to nothing,
 * `TS2307` is in `IGNORED` for the sake of third-party imports, and the import fell to `any` — every
 * example importing a group or `Var` was checked against nothing, and one taught a call the types
 * refuse.
 */
const selftestKind =
  process.env.SELFTEST === "block" || process.env.SELFTEST === "system" ? process.env.SELFTEST : undefined;
const selftest = selftestKind !== undefined;
/**
 * The planted example ALONE, not beside every page's.
 *
 * Both faults a self-test guards are the reader's own — a block that never parses, an import the work
 * directory cannot resolve — and neither depends on what else is in the run. Measured with every page
 * beside it: 42 s each, the same as the real run, so two thirds of this CI step went on checking the
 * documentation three times. Alone: 3 s, and with the planted example swapped for a correct one it
 * still says the gate has gone blind.
 *
 * The one thing the pages could do to the planted example — a page providing `./css-system` and so
 * replacing the generated module — is refused in the real run instead; see where `provides` is read.
 */
if (selftest) {
  files.length = 0;
  files.push("SELFTEST");
}

/** Specifier -> the page that provided it, so two pages cannot claim one. */
const claimed = new Map();

for (const file of files) {
  const blocks =
    file === "SELFTEST"
      ? [{ code: selftestKind === "system" ? PLANTED_SYSTEM : PLANTED, line: 1, expectReport: undefined }]
      : blocksIn(file);
  if (blocks.length === 0) continue;
  const ambient = preamblesFor(file);
  /** Specifier -> the block's text, for the CSS rules. `tsc` reads the copy written beside them. */
  const provided = new Map();

  blocks.forEach((block, index) => {
    const shaped = shape(block.code);
    if (shaped === null) {
      unparseable.push({ file, index, line: block.line });
      return;
    }
    const path = join(work, `${file.replace(/[^\w]/g, "_")}__${index}.tsx`);
    shaped.text = ownRegistration(towardsTheSystem(shaped.text), path);
    writeFileSync(path, shaped.text);

    /**
     * A block that IS a module gets a second copy under the name the specifier asks for, beside the
     * blocks that import it — so `./theme` resolves for `tsc` exactly as it would in a project.
     *
     * The work directory is FLAT, so a specifier belongs to whichever page claimed it. Two pages
     * teaching a `./theme` would silently share one, and this refuses instead.
     *
     * **A directory per page was tried first and it broke seven routing examples** — `TS2339` on
     * `BaseHook<undefined>`, a wrong TYPE rather than a missing name, from moving the units without
     * moving anything else. The cause was not established, and routing around it without saying so
     * is how a gate stops being trusted. Recorded in the TODO.
     */
    if (block.provides !== undefined) {
      /**
       * Not the generated module's name. The work directory is flat, so a page providing
       * `./css-system` writes `css-system.tsx` beside the `css-system/` codegen wrote, and bundler
       * resolution takes the FILE — every example's `../css-system` import would then be checked
       * against one page's hand-written stand-in. Refused here, in the real run, because
       * `SELFTEST=system` checks the planted example alone and cannot see what a page provides.
       */
      const name = block.provides.replace(/^(\.\.?\/)+/, "");
      if (name === "css-system" || name.startsWith("css-system/") || name.startsWith("css-system.")) {
        console.error(
          `\n[examples] ${file} provides \`${block.provides}\`, the name of the module codegen writes.\n\n` +
            "Every example reading `../css-system` would be checked against this one instead of the\n" +
            "generated module. Give it a different specifier.\n",
        );
        process.exit(1);
      }
      const already = claimed.get(block.provides);
      if (already !== undefined && already !== file) {
        console.error(
          `\n[examples] two pages both provide \`${block.provides}\`:\n\n    ${already}\n    ${file}\n\n` +
            "The examples share one work directory, so one would quietly overwrite the other. Give\n" +
            "one of them a different specifier.\n",
        );
        process.exit(1);
      }
      claimed.set(block.provides, file);
      writeFileSync(join(work, `${block.provides.replace(/^\.\//, "")}.tsx`), shaped.text);
      provided.set(block.provides, block.code);
    }

    units.push({
      path,
      file,
      index,
      line: block.line,
      /** The example as WRITTEN, for the CSS rules — they answer in the author's coordinates. */
      code: block.code,
      offset: shaped.offset,
      ambient,
      /** What this page's `module:` fences declared, so the CSS rules can resolve an import. */
      provided,
      /** A one-liner: the CSS rules read it, the type check cannot — see `blocksIn`. */
      fragment: block.fragment,
      expectReport: block.expectReport,
    });
  });
}

/**
 * `../css-system`, however many levels up, as the generated module in the work directory.
 *
 * A page imports the project's generated module from where a component would sit —
 * `import { $color } from "../css-system"` — and the work directory is flat, so that path pointed
 * nowhere; `TS2307` is ignored for third-party imports, and the import fell to `any`. Rewritten to
 * `./css-system`, which IS the module codegen wrote here, padded so every column after it stays put.
 * See `SELFTEST=system`.
 */
function towardsTheSystem(text) {
  return text.replace(/(["'])((?:\.\.\/)+)css-system\1/g, (whole, quote) => {
    const local = `${quote}./css-system${quote}`;
    return local + " ".repeat(whole.length - local.length);
  });
}

/* ── check ─────────────────────────────────────────────────────────────────────────────────── */

const core = join(repo, "packages/core/src");
const options = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  jsxImportSource: "@ramonda/core",
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  // The examples are teaching material, and three of `strict`'s parts are about whole programs
  // rather than about whether an example is right:
  //   - an unused import is often the point of the line above it;
  //   - `(title) => api.create(title)` infers in a real file and cannot in a fragment, so
  //     `noImplicitAny` would report the reader's own shorthand as an error;
  //   - a fragment is not asked to prove exhaustiveness.
  // Everything that says a NAME does not exist, or that a call is wrong, stays on — which is the
  // whole reason this runs.
  noUnusedLocals: false,
  noUnusedParameters: false,
  noImplicitAny: false,
  types: [],
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  baseUrl: repo,
  paths: {
    "@ramonda/core/jsx-runtime": [`${core}/jsx-runtime.ts`],
    "@ramonda/core/jsx-dev-runtime": [`${core}/jsx-dev-runtime.ts`],
    "@ramonda/core/testing": [`${core}/testing.ts`],
    "@ramonda/core": [`${core}/index.ts`],
    "@ramonda/router/server": [`${repo}/packages/router/src/server.ts`],
    "@ramonda/server": [`${repo}/packages/server/src/index.ts`],
    "@ramonda/router": [`${repo}/packages/router/src/index.ts`],
    "@ramonda/query": [`${repo}/packages/query/src/index.ts`],
    "@ramonda/form/bguard": [`${repo}/packages/form/src/bguard.ts`],
    "@ramonda/form": [`${repo}/packages/form/src/index.ts`],
    "@ramonda/lens": [`${repo}/packages/lens/src/index.ts`],
    // Two entries, and the order matters the same way the router's does — the longer specifier has
    // to be tried first or `@ramonda/css` swallows it.
    "@ramonda/css/properties": [`${repo}/packages/css/src/properties.ts`],
    "@ramonda/css/compiler": [`${repo}/packages/css/src/compiler/index.ts`],
    "@ramonda/css": [`${repo}/packages/css/src/index.ts`],
    "@ramonda/devtools": [`${repo}/packages/devtools/src/index.ts`],
    // The two opt-outs before the package itself, as with `@ramonda/css` above.
    "@ramonda/testing-library/dont-cleanup-after-each": [
      `${repo}/packages/testing-library/src/dont-cleanup-after-each.ts`,
    ],
    "@ramonda/testing-library/dont-fail-on-diagnostics": [
      `${repo}/packages/testing-library/src/dont-fail-on-diagnostics.ts`,
    ],
    "@ramonda/testing-library": [`${repo}/packages/testing-library/src/index.ts`],
    // A real dependency of `@ramonda/form`, and the form examples build their schema with it. Left
    // unresolved, `object(…)` fell back to a placeholder returning `any`, so `Form<typeof schema>`
    // knew no field names and every `f.email` was an error.
    bguard: [`${repo}/packages/form/node_modules/bguard`],
    "bguard/*": [`${repo}/packages/form/node_modules/bguard/*`],
  },
};

/**
 * One program per SET of preambles, not one for everything.
 *
 * Every ambient file lands in the same global scope, so a single program would make the sections
 * collide — `query` and `ssr` both want a `User`, `concepts` and `hooks` both want a `ThemeStore`,
 * and neither is wrong. Grouping by preamble set is what the design already means: a page sees the
 * context declared above it and nothing else.
 *
 * Measured: 34 names were declared in more than one preamble, and every one of them was a
 * duplicate-identifier error until this split.
 */
const groups = new Map();
for (const unit of units) {
  const key = unit.ambient.join("|");
  const group = groups.get(key) ?? { ambient: unit.ambient, units: [] };
  group.units.push(unit);
  groups.set(key, group);
}

const byUnit = new Map();
/** What the RULES reported, which is a different question from whether the block compiles. */
const reported = [];
/**
 * Which `expect-report` markers actually silenced something.
 *
 * A marker nobody needs any more is how a gate quietly stops being one: fix the example, leave the
 * fence alone, and that block is exempt from the rule forever with nothing to say so. The same
 * failure a stale line-number assertion has — it keeps passing while asserting nothing.
 */
const used = new Set();
/**
 * Per EXAMPLE, not per page. Keyed by the file, a marker counted as used whenever another example on
 * the same page made the same report — measured on `style-blocks/order.md`, whose second
 * `expect-report:override-out-of-order` stayed "used" with its example rewritten to report nothing,
 * because the first one on the page still did.
 */
const usedRules = new Map();
const useRule = (unit, rule) => {
  const set = usedRules.get(unit) ?? new Set();
  set.add(rule);
  usedRules.set(unit, set);
};
let groupIndex = 0;
for (const group of groups.values()) {
  // The globals are generated PER GROUP, so a section's own preamble can claim a name the framework
  // also exports. Generating one shared file made whichever loaded first win, silently.
  const texts = group.ambient.map((path) => readFileSync(path, "utf8"));
  const names = texts.map(declaredIn);
  const declaredHere = new Set(names.flatMap((set) => [...set]));

  // Innermost wins: each preamble gives up any name a more specific one claims.
  const ambientFiles = texts.map((text, index) => {
    const claimedInside = new Set(names.slice(index + 1).flatMap((set) => [...set]));
    const path = join(work, `__ambient-${groupIndex}-${index}.d.ts`);
    writeFileSync(path, withoutNames(text, claimedInside));
    return path;
  });

  const globalsFile = join(work, `__globals-${groupIndex}.d.ts`);
  writeFileSync(globalsFile, ramondaGlobals(declaredHere));
  const registrationFile = join(work, `__register-${groupIndex++}.d.ts`);
  writeFileSync(registrationFile, LOOSE_REGISTRATION);

  /**
   * The CSS rules, which the type check cannot stand in for.
   *
   * Measured by planting one: `display: flexx` in a documented example passed this gate in silence.
   * `display` has an open grammar, so there is no union for TypeScript to refuse it against — which
   * is the exact case `unknown-value` exists for. A page can teach a value that does not exist, and
   * this repository has shipped three wrong examples that way already.
   *
   * Read from the example's own text rather than from the virtual copy: the rules answer in the
   * author's coordinates, which is what a line number here has to be.
   *
   * **`checkSource` rather than the sequence written out here, and that was a real divergence.** This
   * used to call `readBlock` with no `resolve` and `checkBlock` with no `references`, while
   * `ramonda-check` passed both — so a reference to a named site read here as a HOLE rather than as
   * the name it compiles to, and `custom-property-set-by-another-name` could never fire on a documented
   * example. Three callers of one sequence, and this was the one that had drifted.
   *
   * A refused block loses the other blocks in its file rather than only itself, which the per-site
   * loop did not. That is the right trade: the refusal is already reported above and the file fails
   * either way, so what is lost is CSS findings on a file that is not going to pass.
   */
  for (const unit of group.units) {
    if (!mayHoldABlock(unit.code)) continue;
    let found;
    try {
      // No reader: a documented example is one fenced block, so it imports nothing this could
      // resolve — and a reader pointed at the repository would resolve a path the reader of
      // the page never has.
      found = checkSource(unit.code, unit.file, { read: (specifier) => unit.provided.get(specifier) });
    } catch {
      // A block the parser refuses is already reported as a refusal, above.
      continue;
    }
    if (found.length === 0) continue;
    const list = byUnit.get(unit) ?? [];
    for (const finding of found) {
      /**
       * `expect-report` silences a CSS rule exactly as it silences a framework one, and it did not.
       * The marker was honoured only in the `analyzeProgram` loop, so a page that teaches a CSS
       * mistake had no way to say so — measured on this page's own `var(--ackcent)` example, which
       * failed the gate while carrying the marker for the very rule that reported it. `usedRules` is
       * fed too, so a marker for a rule that has stopped firing is still caught as stale.
       */
      const allowed = unit.expectReport;
      if (allowed === true) {
        used.add(unit);
        continue;
      }
      if (allowed !== undefined && allowed.has(finding.rule)) {
        used.add(unit);
        useRule(unit, finding.rule);
        continue;
      }

      const before = unit.code.slice(0, finding.at);
      const line = before.split("\n").length - 1;
      list.push({
        where: `${unit.file}:${unit.line + line}`,
        column: finding.at - (before.lastIndexOf("\n") + 1) + 1,
        message: `${finding.rule}: ${finding.message}`,
        code: 0,
      });
    }
    if (list.length === 0) continue;
    byUnit.set(unit, list);
  }

  const program = ts.createProgram(
    [
      globalsFile,
      registrationFile,
      ...ambientFiles,
      ...group.units.filter((unit) => !unit.fragment).map((u) => u.path),
    ],
    options,
  );
  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    const source = diagnostic.file;
    if (!source) continue;
    const unit = group.units.find((u) => u.path === source.fileName);
    // Diagnostics inside the framework's own sources are not this script's business.
    if (!unit || IGNORED.has(diagnostic.code)) continue;
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
    // A name the DOM owns too — see `domGlobals`. The reader's import settles it; a fragment
    // showing no imports cannot.
    if ([...shadowed].some((name) => message.includes(`'${name}'`))) continue;
    // A Node built-in the block imports. TypeScript 5 said so with 2307, which is ignored above;
    // 6 says it with 2591, the code it also uses for a missing `process` or `__dirname` — and
    // those must stay reported, because a page that uses them without importing anything is
    // telling a browser reader something false.
    if (diagnostic.code === 2591 && message.startsWith("Cannot find name 'node:")) continue;
    const { line, character } = source.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    const list = byUnit.get(unit) ?? [];
    list.push({
      where: `${unit.file}:${unit.line + line - unit.offset}`,
      column: character + 1,
      message,
      code: diagnostic.code,
    });
    byUnit.set(unit, list);
  }

  /**
   * The second question, over the SAME program.
   *
   * Type-checking says an example compiles. It has never asked whether the example is one the
   * framework would report — which is how `reference/api.md` came to demonstrate the inline arrow
   * `RMD020` reports, with a green gate over it.
   *
   * `analyzeProgram` rather than `analyzeProject`, because the program is the cost of a run and
   * this script has already built it — one per preamble set, and re-deriving 24 tsconfigs would
   * both double the work and look at something slightly different from what was type-checked.
   *
   * **A block that leans on the ambient globals is invisible to a rule that identifies the
   * framework by MODULE.** The generated globals declare `const memoized: typeof
   * import("@ramonda/core")["memoized"]` — the right type behind a different symbol — so
   * `importedFromCore` cannot reach core from it. Measured: `concepts/caching.md` teaches
   * `cfg={this.configFor(row.id)}` under a `@memoized`, and `fresh-object-in-props` followed the
   * call and reported the page teaching its own fix; adding `import { memoized } from
   * "@ramonda/core"` to the example silenced it. So the gate is as good as the example's imports,
   * and an example that shows where a name comes from is better documentation anyway.
   *
   * Only `findings`, which is keyed by rule. The whole-program answers beside it —
   * `unresolved`, `unreachable`, `unreachableRoutes` — are not questions a fragment can pass: a
   * snippet has no root and no router, so every component in it is unreachable by construction.
   * Measured, they come to 321 reports and not one of them is about the example.
   *
   * Except `staleIgnores`, which a fragment answers as well as an app: an ignore on a line where
   * nothing is reported silences nothing in the example either. The docs taught one over an empty
   * backdrop, which no rule reports.
   */
  const analysed = analyzeProgram(program);
  const byRule = { ...analysed.findings, "ignore-that-silences-nothing": analysed.staleIgnores };
  for (const [rule, issues] of Object.entries(byRule)) {
    for (const issue of issues) {
      const unit = group.units.find((u) => u.path === issue.file);
      // A finding inside the framework's own sources is not this script's business: every program
      // here compiles core from source, so the rules see all of it.
      if (!unit) continue;
      const allowed = unit.expectReport;
      if (allowed === true) {
        used.add(unit);
        continue;
      }
      if (allowed !== undefined && allowed.has(rule)) {
        used.add(unit);
        useRule(unit, rule);
        continue;
      }
      reported.push({
        unit,
        rule,
        where: `${unit.file}:${unit.line + (issue.line - 1) - unit.offset}`,
      });
    }
  }
}

rmSync(work, { recursive: true, force: true });

/* ── report ────────────────────────────────────────────────────────────────────────────────── */

if (selftest) {
  const caught = [...byUnit].some(([unit]) => unit.file === "SELFTEST");
  const what = selftestKind === "system" ? "a variable misused through `../css-system`" : "the planted style block";
  console[caught ? "log" : "error"](
    caught
      ? `[examples] SELFTEST ${selftestKind}: ${what} was reported, as it must be`
      : `[examples] SELFTEST ${selftestKind}: ${what} was NOT reported — the gate is blind to it again`,
  );
  process.exit(caught ? 0 : 1);
}

const total = [...byUnit.values()].reduce((n, list) => n + list.length, 0);

const fragments = units.filter((unit) => unit.fragment).length;
const skipped =
  (unparseable.length === 0 ? "" : `, ${unparseable.length} not standalone code and skipped`) +
  (expected.length === 0 ? "" : `, ${expected.length} marked as not one program`) +
  // Said out loud rather than left to be inferred: a one-liner is read by the CSS rules and not by
  // the type check, and a summary that counted it with the rest would claim more than it did.
  (fragments === 0 ? "" : `, ${fragments} one-liners read by the CSS rules only`);

const stale = units.filter(
  (unit) =>
    unit.expectReport !== undefined &&
    (unit.expectReport === true
      ? !used.has(unit)
      : [...unit.expectReport].some((rule) => !usedRules.get(unit)?.has(rule))),
);

if (stale.length > 0) {
  console.error(`\n[examples] ${stale.length} \`expect-report\` marker(s) that silence nothing:\n`);
  for (const unit of stale) console.error(`    ${unit.file}:${unit.line}`);
  console.error(
    "\nThe block no longer produces the report its fence says to expect. Take the marker off — left\n" +
      "there it exempts the block from that rule forever, and nothing would say so.\n",
  );
}

if (reported.length > 0) {
  console.error(`\n[examples] ${reported.length} code block(s) teach something the framework reports:\n`);
  const byRule = new Map();
  for (const one of reported) byRule.set(one.rule, [...(byRule.get(one.rule) ?? []), one]);
  for (const [rule, list] of [...byRule].sort((a, b) => b[1].length - a[1].length)) {
    console.error(`  ${rule} — ${list.length}`);
    for (const one of list) console.error(`    ${one.where}`);
  }
  console.error(
    "\nAn example is copied. A block showing a pattern `ramonda-check` reports teaches it to\n" +
      "everyone who reads the page, and the gate went green over it because compiling and being\n" +
      "RIGHT are different questions. Fix the example, or — where the block exists to SHOW the\n" +
      "fault, as the diagnostics page does — mark the fence:\n\n" +
      "    ```tsx expect-report:the-rule-id\n\n" +
      "Naming the rule keeps every other rule live on that block. Bare `expect-report` switches them\n" +
      "all off, and is for a block that exists to be wrong throughout.\n",
  );
}

if (total === 0 && reported.length === 0 && stale.length === 0) {
  console.log(
    `[examples] ${units.length} code blocks in ${files.length} files type-check and are clean to \`ramonda-check\`${skipped}.`,
  );
  for (const u of unparseable) console.log(`           skipped ${u.file}:${u.line}`);
  process.exit(0);
}

if (total > 0) console.error(`\n[examples] ${total} problem(s) in ${byUnit.size} of ${units.length} code blocks:\n`);
for (const [unit, list] of byUnit) {
  console.error(`  ${unit.file}  (block ${unit.index + 1})`);
  // A CSS rule has no TypeScript code and says its own name in the message — see the block above.
  for (const problem of list) {
    console.error(`    ${problem.where}  ${problem.code === 0 ? "" : `TS${problem.code}: `}${problem.message}`);
  }
  console.error("");
}
if (total > 0)
  console.error(
    "A name the example is entitled to assume — the reader's own `api`, their `Todo` — belongs in a\n" +
      "`_preamble.ts` beside the page. A name nothing declares is the example being wrong.\n",
  );
process.exit(1);
