import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, test } from "vitest";
import { init } from "../adapters/plugin";
import { forgetGenerated, writeGenerated } from "../config/generate";

/**
 * **The config reaching the EDITOR, which is the half a person checks first.**
 *
 * The user asked for exactly this, in these words: forbid a property, and let me confirm it is not
 * in the autocomplete and that writing it screams — and only then narrow its values.
 *
 * It is worth its own file because the two halves come from different places and could disagree
 * without either being broken. The types come from the generated module; the value COMPLETIONS come
 * from `valueWords`, which read a shipped constant and knew nothing about a project's config. A
 * property the type refuses and the editor still suggests is the worst of both.
 */

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CARET = "/*|*/";
/** The repository node_modules, because a package does not contain itself. */
const REPO = resolve(PACKAGE, "..", "..");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * A REAL project: a config on disk, codegen run over it, and an editor opened on a file inside.
 *
 * Every shortcut here was tried and each made the test green while checking nothing:
 *
 * - a temp directory with no `node_modules` — `@ramonda/css/properties` resolves to nothing, the
 *   block's type is `any`, and every completion is the global scope. Measured: 1,000 entries
 *   beginning `AbortController`, so "this property is not offered" passes because none is.
 * - the generated module handed to the plugin as an option, with no config file — the plugin reads
 *   the project's own `ramonda.css.ts` for the completion half, so the types narrowed and the
 *   suggestions did not.
 *
 * So it is a real tree. Slower, and the only arrangement that can fail.
 */
function editorWith(rules: string, marked: string, variables: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "ramonda-editor-"));
  roots.push(root);
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "probe", type: "module", version: "0.0.0" }));
  const declared = Object.entries(variables)
    .map(([name, group]) => `  ${name}: ${group},`)
    .join("\n");
  writeFileSync(
    join(root, "ramonda.css.ts"),
    // `RAW:` hands the config text over whole, for the probes whose SUBJECT is a config that is
    // wrong — the shape below can only build one that is right.
    rules.startsWith("RAW:")
      ? rules.slice(4)
      : `import { kind } from "@ramonda/css/config";\n` +
          `export default { properties: ${rules}, tokens: {\n${declared}\n} };\n`,
  );
  try {
    writeGenerated(root, ts);
  } catch {
    // Codegen refusing a deliberately broken config is the point of those probes, not a failure.
  }
  forgetGenerated();

  const FILE = join(root, "src", "Card.tsx");
  const JSX_FILE = join(root, "src", "jsx.d.ts");
  const caret = marked.indexOf(CARET);
  const source = marked.replace(CARET, "");

  const files: Record<string, string> = {
    [FILE]: source,
    [JSX_FILE]: `declare namespace JSX {\n  interface IntrinsicElements { div: { id?: string; className?: string; children?: unknown } }\n  interface Element { readonly _brand: unique symbol }\n}\n`,
  };

  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => [FILE, JSX_FILE],
    getScriptVersion: () => "1",
    getScriptSnapshot: (name) => {
      const text = files[name] ?? ts.sys.readFile(name);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => ({
      jsx: ts.JsxEmit.Preserve,
      strict: true,
      target: ts.ScriptTarget.ES2022,
      types: [],
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    }),
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (name) => files[name] !== undefined || ts.sys.fileExists(name),
    readFile: (name) => files[name] ?? ts.sys.readFile(name),
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };

  const plain = ts.createLanguageService(host);
  (host as { getSourceFileLike?: (name: string) => ts.SourceFile | undefined }).getSourceFileLike = (name) =>
    plain.getProgram()?.getSourceFile(name);

  const service = init({ typescript: ts }).create({
    languageService: plain,
    languageServiceHost: host,
    config: {},
  } as never);

  return {
    offered: () => service.getCompletionsAtPosition(FILE, caret, undefined)?.entries.map((one) => one.name) ?? [],
    reported: () =>
      service.getSemanticDiagnostics(FILE).map((one) => ts.flattenDiagnosticMessageText(one.messageText, " ")),
  };
}

/**
 * A config the editor could NOT read, which was silence — and silence here reads as approval.
 *
 * Keeping the completions alive is right: a broken config must not take the whole language service
 * with it, and it does not. But it took every RULE with it and said nothing anywhere. Measured, a
 * block breaking two of the project's own settings, under nine broken configs:
 *
 *     GOOD             [unit-not-allowed] … | [hardcoded-not-allowed] …
 *     a syntax error   (nothing)            828 completions, as if all were well
 *     units: "px"      (nothing)            828 completions
 *     … and six more, every one of them silent
 *
 * The author set those rules. A file that is not being checked has to say so, or the green file is
 * a claim the tool cannot support. One diagnostic, and only on a file that holds a block — a file
 * with no CSS in it is not affected by the config and should not be marked.
 */
describe("a config the editor cannot read", () => {
  const BROKEN = `RAW:export default { units: "px" };\n`;
  const CARD = `const a = <div className={@@( padding-left: 2rem; )}>x</div>;\nexport default a;\n`;

  test("is reported, naming the config and saying the rules are not running", () => {
    const { reported } = editorWith(BROKEN, CARD);
    const said = reported();

    expect(said.length).toBeGreaterThan(0);
    expect(said.join(" ")).toContain("ramonda.css.ts");
    expect(said.join(" ")).toMatch(/none of this project's rules are running/i);
  });

  test("and the completions still work, which is what the silence was protecting", () => {
    const { offered } = editorWith(BROKEN, `const a = <div className={@@( pad/*|*/ )}>x</div>;\n`);

    expect(offered()).toContain("padding-left");
  });

  test("a file with no block is not marked, because the config does not reach it", () => {
    const { reported } = editorWith(BROKEN, `export const n = 1;\n`);

    expect(reported()).toEqual([]);
  });

  test("and a config that reads fine says nothing, which is the control", () => {
    const { reported } = editorWith(`{ "padding-left": { units: ["px"] } }`, CARD);

    // `unit-not-allowed` names the config in its own sentence, so the control asks for THIS one.
    expect(reported().join(" ")).not.toMatch(/none of this project's rules are running/i);
  });
});

describe("a property this project switched off", () => {
  const OFF = `{ "*": { shorthand: false }, margin: { shorthand: true } }`;

  test("is not offered where a property name goes", () => {
    const { offered } = editorWith(OFF, `const a = <div className={@@( /*|*/ )}>x</div>;\n`);
    const names = offered();

    // The control comes first: a list that is empty would pass the assertion below for free.
    expect(names).toContain("padding-left");
    expect(names).not.toContain("padding");
  });

  test("the one brought back by name IS offered", () => {
    const { offered } = editorWith(OFF, `const b = <div className={@@( /*|*/ )}>x</div>;\n`);

    expect(offered()).toContain("margin");
  });

  test("and writing it anyway is reported", () => {
    const { reported } = editorWith(OFF, `const c = <div className={@@( padding: 8px; )}>x</div>;\n`);

    expect(reported().join("\n")).toMatch(/padding/);
  });

  test("its longhand is silent, which is what switching it off is for", () => {
    const { reported } = editorWith(OFF, `const d = <div className={@@( padding-left: 8px; )}>x</div>;\n`);

    expect(reported()).toEqual([]);
  });
});

describe("a property narrowed to a list of values", () => {
  const LIST = `{ "z-index": { values: [1, 2, 5, 10] } }`;

  /**
   * The caret sits ON a partly-typed value, which is where an editor asks — a caret in empty space
   * after the colon belongs to no run yet and is answered with the property names, measured.
   */
  test("the editor offers those values and nothing else", () => {
    const { offered } = editorWith(LIST, `const e = <div className={@@( z-index: 5/*|*/ )}>x</div>;\n`);
    const names = offered();

    expect(names).toContain("5");
    expect(names).not.toContain("3");
  });

  /**
   * ONE message, and it is ours — the editor was showing two.
   *
   * **Reported by the user**, who hovered a narrowed `z-index` and read the rule's sentence beside
   * the raw type: *"i dalje ne dozvoljava string"*. The type lists `"0" | "1" | …` because a block
   * is CSS and `z-index: 1` reaches it as a string; the rule says the value is not permitted. Both
   * true, shown together, and together they read as a contradiction.
   *
   * Measured: every setting given a rule in pass 4 came back twice in the EDITOR, because `check.ts`
   * got the drop and `plugin.ts` did not. The recurring fault, in the consumer a person actually
   * looks at.
   */
  test("a value outside the list is reported once, by the rule", () => {
    const { reported } = editorWith(LIST, `const f = <div className={@@( z-index: 3; )}>x</div>;\n`);
    const said = reported();

    expect(said).toHaveLength(1);
    expect(said[0]).toContain("[value-not-allowed]");
    expect(said.join("\n")).not.toMatch(/is not assignable/);
  });

  test.each([
    ["a unit", `<div className={@@( letter-spacing: 2rem; )}>x</div>`, "[unit-not-allowed]"],
    ["a shorthand", `<div className={@@( margin: 8px; )}>x</div>`, "[shorthand-not-allowed]"],
    // A quoted value where the property takes a number: the quotes are the fault and the rule says
    // so, while the type refuses `"\"1\""` in terms nobody can act on.
    ["a quoted value", `<div className={@@( z-index: "1"; )}>x</div>`, "[string-not-allowed]"],
  ])("%s is reported once too", (_what, written, said) => {
    const reported = editorWith(
      `{ "*": { units: ["px"] }, margin: { shorthand: false }, "z-index": { values: [0, 1] } }`,
      `const h = ${written};\n`,
    ).reported();

    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain(said);
  });

  test("and one inside it is silent", () => {
    const { reported } = editorWith(LIST, `const g = <div className={@@( z-index: 5; )}>x</div>;\n`);

    expect(reported()).toEqual([]);
  });
});

/**
 * `$` in a block, with NO import in the file — which is what a user met and what settled the design.
 *
 * The first version left `$` to ordinary scope, and TypeScript answered
 * `Cannot find name '$'. Do you need to install type definitions for jQuery?` — a library nothing
 * here touches — with completion dead beside it, because the name resolved to nothing. A block is
 * this package's language and `$` belongs to it, so the virtual file binds it.
 */
describe("`$` without an import", () => {
  const VARS = `{}`;

  test("completes one level at a time", () => {
    const { offered } = editorWith(VARS, `const a = <div className={@@( color: $/*|*/ )}>x</div>;\n`, {
      $color: `kind("color", { accent: { main: "#10b981" } })`,
      $space: `kind("length", { gutter: { tight: "8px" } })`,
    });

    expect(offered()).toEqual(expect.arrayContaining(["color", "space"]));
  });

  test("and the next level down", () => {
    const { offered } = editorWith(VARS, `const b = <div className={@@( color: $color.accent./*|*/ )}>x</div>;\n`, {
      $color: `kind("color", { accent: { main: "#10b981", quiet: "#00b37e" } })`,
    });

    expect(offered()).toEqual(expect.arrayContaining(["main", "quiet"]));
  });

  test("a path is silent, mixed into a value and alone", () => {
    const { reported } = editorWith(
      VARS,
      `const c = <div className={@@( gap: 4px $space.gutter.tight; color: $color.accent.main; )}>x</div>;\n`,
      {
        $color: `kind("color", { accent: { main: "#10b981" } })`,
        $space: `kind("length", { gutter: { tight: "8px" } })`,
      },
    );

    expect(reported()).toEqual([]);
  });

  test("and nothing names jQuery, whatever else it says", () => {
    const { reported } = editorWith(VARS, `const d = <div className={@@( color: $nope.at.all; )}>x</div>;\n`, {
      $color: `kind("color", { accent: { main: "#10b981" } })`,
    });

    expect(reported().join("\n")).not.toMatch(/jQuery/);
    expect(reported().join("\n")).toMatch(/nope/);
  });
});

/**
 * A kind the project takes only from its variables is not OFFERED as a literal.
 *
 * The trap `DESIGN.md` named before any of this was built: *"the offer has to match what the rule
 * accepts, or the editor suggests what the checker reports."* Measured, it had gone wrong here:
 * `"<color>": { hardcoded: false }` and typing `color: ` still offered all 210 colour keywords —
 * every one of which `hardcoded-not-allowed` then refuses.
 *
 * What stays is what the setting itself leaves alone: `currentcolor`, which is a reference to the
 * inherited colour rather than a colour anybody wrote, and the CSS-wide keywords.
 */
describe("a kind this project takes only from variables", () => {
  const ONLY = `{ "<color>": { hardcoded: false } }`;
  const VARIABLES = { $brand: `kind("color", { main: "#10b981" })` };

  test("its keywords are not offered", () => {
    const { offered } = editorWith(ONLY, `const a = <div className={@@( color: /*|*/ )}>x</div>;\n`, VARIABLES);
    const names = offered();

    expect(names).not.toContain("rebeccapurple");
    expect(names).not.toContain("red");
  });

  test("but what the setting leaves alone still is", () => {
    const { offered } = editorWith(ONLY, `const a = <div className={@@( color: /*|*/ )}>x</div>;\n`, VARIABLES);
    const names = offered();

    expect(names).toContain("currentcolor");
    expect(names).toContain("inherit");
  });

  // Found by an agent building an app from the docs alone, under the template's strict config:
  // `background-color: transparent` was refused as "a colour written out", and needed a token
  // `$color.clear` for it. Neither word is a colour anybody picked off a palette.
  test("`transparent` is offered too", () => {
    const { offered } = editorWith(ONLY, `const a = <div className={@@( color: /*|*/ )}>x</div>;\n`, VARIABLES);
    expect(offered()).toContain("transparent");
  });

  test.each([
    ["transparent, where only a colour goes", "background-color: transparent;"],
    ["transparent, inside a shorthand", "border: 1px solid transparent;"],
    ["currentcolor", "color: currentcolor;"],
    ["currentColor, as people write it", "color: currentColor;"],
  ])("%s is not a colour written out", (_what, declaration) => {
    const { reported } = editorWith(ONLY, `const a = <div className={@@( ${declaration} )}>x</div>;\n`, VARIABLES);
    expect(reported()).toEqual([]);
  });

  // One spelling, as the type takes it — refused once wherever it is written, so a shorthand no
  // longer carries what a longhand cannot (decided 2026-12-21).
  test.each([
    ["in a longhand", "background-color: Transparent;"],
    ["in a shorthand", "border: 1px solid TRANSPARENT;"],
  ])("a colour reference in another spelling is refused once, %s", (_what, declaration) => {
    const { reported } = editorWith(ONLY, `const a = <div className={@@( ${declaration} )}>x</div>;\n`, VARIABLES);
    const said = reported();
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("is written `transparent`");
  });

  /**
   * And on the properties typed as a union, where the compiler refuses the word too — a keyword in
   * another case, and a word the property does not take. The rules say both now, because the build
   * runs no TypeScript, and the editor shows each once (2026-12-21).
   */
  test.each([
    ["a keyword in another case", "position: Absolute;", "`Absolute` is written `absolute`"],
    ["a word the property does not take", "position: statik;", "Did you mean `static`?"],
    ["the same in another property", "text-align: centre;", "`text-align` does not accept `centre`"],
    // The compiler's TS2322 here, not a TS2820, so it is the rule list that drops it, not the word.
    ["a number where a keyword goes", "position: 5;", "`position`"],
  ])("%s is said once, by the rule", (_what, declaration, words) => {
    const { reported } = editorWith(ONLY, `const a = <div className={@@( ${declaration} )}>x</div>;\n`, VARIABLES);
    const said = reported();
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(words);
  });

  /**
   * A type error OUTSIDE the block stays, on the line of a block that a rule spoke about. A block
   * with no trailing `;` shares its declaration key with the JSX after it, and measured, the
   * compiler's word about `id={5}` was dropped behind `display: flx` (review, 2026-12-21).
   */
  test("a type error after the block, on its line, keeps its own report", () => {
    const { reported } = editorWith(ONLY, `const a = <div className={@@( display: flx )} id={5}>x</div>;\n`, VARIABLES);
    const said = reported();
    expect(said.some((one) => one.includes("`display` does not accept `flx`"))).toBe(true);
    expect(said.some((one) => one.includes("not assignable to type 'string'"))).toBe(true);
  });

  /**
   * Under a config every colour property is narrowed, and the narrowed type takes the spellings the
   * specification prints as the rules do — `currentColor` was TS2820 there (review round 7).
   */
  test.each(["color: currentColor;", "background-color: Canvas;", "border: 1px solid ButtonText;"])(
    "%s is clean under a config",
    (declaration) => {
      const { reported } = editorWith(
        `{ "<length>": { units: ["px"] } }`,
        `const a = <div className={@@( ${declaration} )}>x</div>;\n`,
      );
      expect(reported()).toEqual([]);
    },
  );

  /** The editor keeps a slot's word about the property beside the rule's about the value (review round 7). */
  test("a property the slot does not take is reported beside a typo in its value", () => {
    const { reported } = editorWith(
      "{}",
      `declare function Card(p: { tone?: import("@ramonda/css/properties").CssBlock<{ color?: "blue" }> }): JSX.Element;\n` +
        `const a = <Card tone={@@( display: flx; )} />;\n`,
    );
    const said = reported();
    expect(said.some((one) => one.includes("`display` does not accept `flx`"))).toBe(true);
    expect(said.some((one) => one.includes("'display' does not exist"))).toBe(true);
  });

  /** The editor's key starts at a block's `@@` too, as the command's does (review round 5). */
  test("a type error in a second block on the line keeps its own report", () => {
    const { reported } = editorWith(
      "{}",
      `declare function Card(p: { a?: string; tone?: import("@ramonda/css/properties").CssBlock<{ color?: "blue" }> }): JSX.Element;\n` +
        `const a = <Card a={@@( display: flx )} tone={@@( color: red )} />;\n`,
    );
    const said = reported();
    expect(said.some((one) => one.includes("`display` does not accept `flx`"))).toBe(true);
    expect(said.some((one) => one.includes('"red"'))).toBe(true);
  });

  /**
   * The compiler's *did you mean* goes only for the word the rule spoke about: on the same line, a
   * misspelt prop is a different fault and its TS2820 stays (review round 1).
   */
  test("a misspelt prop beside a misspelt colour reference keeps its own report", () => {
    const { reported } = editorWith(
      ONLY,
      `declare function Pick(p: { variant: "primary" | "secondary"; className?: string }): JSX.Element;\n` +
        `const a = <Pick variant="Primary" className={@@( background-color: Transparent; )} />;\n`,
      VARIABLES,
    );
    const said = reported();
    expect(said.some((one) => one.includes("is written `transparent`"))).toBe(true);
    expect(said.some((one) => one.includes('"Primary"'))).toBe(true);
    expect(said.some((one) => one.includes('"Transparent"'))).toBe(false);
  });

  test("and a colour that IS written out is still refused", () => {
    const { reported } = editorWith(
      ONLY,
      `const a = <div className={@@( background-color: red; )}>x</div>;\n`,
      VARIABLES,
    );
    expect(reported().length).toBeGreaterThan(0);
  });

  test("and a property of another kind is untouched", () => {
    const { offered } = editorWith(ONLY, `const a = <div className={@@( position: /*|*/ )}>x</div>;\n`, VARIABLES);

    expect(offered()).toContain("absolute");
  });

  test("with no such setting, the colours are offered as they always were", () => {
    const { offered } = editorWith(`{}`, `const b = <div className={@@( color: /*|*/ )}>x</div>;\n`, VARIABLES);

    expect(offered()).toContain("rebeccapurple");
  });
});
