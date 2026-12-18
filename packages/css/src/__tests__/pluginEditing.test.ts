import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import { SELECTORS } from "../compiler/keywords.generated";
import { NO_COMPILER, init } from "../adapters/plugin";
import {
  CARET,
  FILE,
  JSX_FILE,
  JSX_TYPES,
  PACKAGE,
  POSITION_VALUES,
  SOME_PROPERTIES,
  editor,
  names,
} from "./pluginFixture";

/**
 * The language service plugin over hover, definitions, spans and edits, and the typed rules in
 * the editor. Split from `plugin.test.ts` by subject; what the files share is `pluginFixture.ts`.
 */

/**
 * Hovering a declaration reads as CSS, not as the object literal it is checked through.
 *
 * The type map is an object type, so TypeScript's own answer is
 * `(property) "padding-left"?: CssValue | undefined` — true, and the least useful true thing to put
 * on the first and largest line. What a person hovering a CSS property wants is its GRAMMAR.
 *
 * The grammar is already there: the generated type carries it as JSDoc, whose first line is
 * `` `name` — `syntax` ``, written by `build-css-properties.mjs`. So this moves it up rather than
 * finding it again — one source, and a test that pins the shape so it cannot drift in silence.
 */
describe("hovering a declaration", () => {
  const hover = (source: string) => {
    const { service, caret } = editor(source);
    const got = service.getQuickInfoAtPosition(FILE, caret);
    return {
      signature: got?.displayParts?.map((one) => one.text).join("") ?? "",
      documentation: got?.documentation?.map((one) => one.text).join("") ?? "",
    };
  };

  test("the first line is the property and its grammar", () => {
    const { signature } = hover(`const a = <div className={@@( padd${CARET}ing-left: 12px; )}>x</div>;\n`);

    expect(signature).toBe("padding-left: <length-percentage [0,∞]>");
  });

  test("and what is left below is what the first line does not say", () => {
    const { documentation } = hover(`const a = <div className={@@( padd${CARET}ing-left: 12px; )}>x</div>;\n`);

    expect(documentation).toContain("Initial: `0`. Inherited: no.");
    // Not twice — the grammar moved up, it was not copied.
    expect(documentation).not.toContain("<length-percentage");
  });

  test("hovering the VALUE says the same thing, because it is the same declaration", () => {
    const { signature } = hover(`const a = <div className={@@( padding-left: 12${CARET}px; )}>x</div>;\n`);

    expect(signature).toBe("padding-left: <length-percentage [0,∞]>");
  });

  test("a shorthand says what it sets", () => {
    const { signature } = hover(`const a = <div className={@@( pad${CARET}ding: 12px; )}>x</div>;\n`);

    expect(signature).toContain("padding:");
  });

  /** A custom property has no grammar to state, so TypeScript's own answer stands. */
  test("a custom property is left to TypeScript", () => {
    const { signature } = hover(`const a = <div className={@@( --Acc${CARET}ent: red; )}>x</div>;\n`);

    expect(signature).not.toBe("");
    expect(signature).toContain("--Accent");
  });

  test("and a hover outside the CSS is untouched", () => {
    const { signature } = hover(
      `const acc${CARET}ent = "red";\nconst a = <div className={@@( color: red; )}>x</div>;\n`,
    );

    expect(signature).toContain("accent");
  });
});

/**
 * Going to a binding a block READS, from inside the block.
 *
 * **Reported by a user**: ctrl+click on `CONTROL` or `TONES` inside a `...$( … )` landed on the JSDoc
 * above the declaration rather than on the declaration, and they could see no pattern in it. The
 * pattern is length: a span that starts a few characters early is invisible until the thing above it
 * is long, and both of those carry a paragraph of comment.
 *
 * Three things could produce it and they are fixed differently, so this measures rather than guesses:
 * whether the span TypeScript returns already covers the comment, whether the plugin maps it, and
 * whether the mapping is off by a boundary. The assertion is on the character the span lands on,
 * which says which of the three it is in one run.
 */
/**
 * The same file, asked for under a path spelled a different way — which is what broke it.
 *
 * **Reported by the user twice**, and the first investigation could not reproduce it because it
 * always asked under the identical string. The mapping back to the author's file is skipped for a
 * definition in ANOTHER file, and "another" was decided by `!==` on two paths. TypeScript normalises
 * the path it puts in a definition entry; an editor does not always ask under the normalised one —
 * a symlinked checkout, a differently-cased drive, a `./` left in a project reference — and then the
 * two strings differ, the entry comes back untouched, and a VIRTUAL offset is used as an author
 * offset.
 *
 * The symptom is what makes it hard to place: the position is wrong by exactly the length of the
 * virtual file's preamble, so it lands mid-word in whatever happens to sit there — for the user, in
 * the middle of the paragraph of JSDoc above the declaration. It does it from the block AND from the
 * declaration itself, which is the clue that says it is not about blocks at all.
 */
/**
 * Turning an offset into a line and a column — the one method nothing proxied, and the whole reason
 * go-to-definition landed in the wrong place.
 *
 * **Reported by the user three times.** Two investigations looked at whether the SPAN was mapped, and
 * it was: measured against their own file through a real `tsserver`, the plugin answered
 * `virtual 10081 → author 9799`, which is exactly right. The span was never the problem.
 *
 * `tsserver` then converts that offset to a line and a column, and `toFileSpan` does it with
 * **`languageService.toLineColumnOffset`** rather than with the editor's own line map. That method
 * reads the program's source file — the VIRTUAL text — so a correct author offset came back as a
 * position in a file nobody wrote. Measured, and it matches the report to the character:
 *
 *     offset 9799   in the author's text  -> 307:7     the declaration
 *                   in the virtual text   -> 302:55    inside the comment above it
 *
 * `navtree` was the control that made it findable: it reports the same declaration at 307:7, because
 * it converts through the editor's `ScriptInfo` instead. One question, two answers, and only one of
 * them went through this method.
 */
describe("an offset turned into a line and a column", () => {
  const SOURCE =
    `/**\n * A comment long enough that landing inside it is unmistakable, and then some more of it.\n */\n` +
    `const CONTROL = @@( color: red; );\n\nconst card = @@(\n  ...$(CONTROL);\n  padding: 8px;\n);\n`;

  /** Where a position really is, counted in the author's own text. */
  const trueLine = (source: string, at: number) => {
    const before = source.slice(0, at);
    return { line: before.split("\n").length - 1, character: at - (before.lastIndexOf("\n") + 1) };
  };

  test("is counted in the author's text, not in the virtual one", () => {
    const { service, source } = editor(SOURCE);
    const at = source.indexOf("const CONTROL") + "const ".length;

    expect(service.toLineColumnOffset?.(FILE, at)).toEqual(trueLine(source, at));
  });

  test("and above a block too, where the two texts still agree", () => {
    const { service, source } = editor(SOURCE);
    const at = source.indexOf("A comment long");

    expect(service.toLineColumnOffset?.(FILE, at)).toEqual(trueLine(source, at));
  });

  test("a file with no block at all is left to the service", () => {
    const plain = `export const a = 1;\n`;
    const { service } = editor(plain);

    expect(service.toLineColumnOffset?.(FILE, plain.indexOf("a = 1"))).toEqual(trueLine(plain, plain.indexOf("a = 1")));
  });
});

describe("a file asked for under a differently spelled path", () => {
  const SOURCE =
    `/**\n * A comment long enough that landing inside it is unmistakable, and then some more of it.\n */\n` +
    `const CONTROL = @@( color: red; );\n\nconst card = @@(\n  ...$(CONTROL);\n  padding: 8px;\n);\n`;

  // Built by concatenation, not by `join` — which normalises, and normalising is the whole point.
  const DIRECTORY = join(PACKAGE, "src", "__tests__");

  test.each([
    ["a `.` segment in the middle", `${DIRECTORY}/./Card.tsx`],
    ["a doubled separator", `${DIRECTORY}//Card.tsx`],
  ])("%s still maps the definition home", (_what, spelled) => {
    const { service, source } = editor(SOURCE, { properties: join(PACKAGE, "src", "properties"), as: spelled });
    const at = source.lastIndexOf("...$(CONTROL)") + 5;

    const [only] = service.getDefinitionAtPosition(spelled, at) ?? [];
    if (only === undefined) throw new Error("no definition");

    expect(source.slice(only.textSpan.start, only.textSpan.start + only.textSpan.length)).toBe("CONTROL");
  });

  test("and so does a document highlight", () => {
    const spelled = `${join(PACKAGE, "src", "__tests__")}/./Card.tsx`;
    const { service, source } = editor(SOURCE, { properties: join(PACKAGE, "src", "properties"), as: spelled });
    const at = source.lastIndexOf("...$(CONTROL)") + 5;

    const [group] = service.getDocumentHighlights(spelled, at, [spelled]) ?? [];
    if (group === undefined) throw new Error("no highlights");

    for (const span of group.highlightSpans) {
      expect(source.slice(span.textSpan.start, span.textSpan.start + span.textSpan.length)).toBe("CONTROL");
    }
  });
});

describe("going to a binding a block reads", () => {
  const source =
    `/**\n * A paragraph of comment, long enough that landing on it is unmistakable.\n *\n * A second one, for the same reason.\n */\nconst CONTROL = @@( color: red; );\n\n` +
    `const card = @@(\n  ...$(CONTROL);\n  padding: 8px;\n);\n`;

  test("lands on the declaration, not on the comment above it", () => {
    const { service } = editor(source);
    const at = source.indexOf("...$(CONTROL)") + 5;

    const [only] = service.getDefinitionAtPosition(FILE, at) ?? [];
    if (only === undefined) throw new Error("no definition");

    expect(source.slice(only.textSpan.start, only.textSpan.start + only.textSpan.length)).toBe("CONTROL");
  });

  /**
   * The same, with the comment above it holding text that LOOKS like a block.
   *
   * This is the shape the user actually had: `panels.tsx` explains the syntax in its own JSDoc, so
   * the paragraph above the declaration contains `...$( … )` and `when $( … ) { … }` as prose. If
   * any scanner reads a comment as a site, every position after it shifts — and the symptom is a
   * definition landing a few characters early, which is exactly what was reported.
   */
  test("even when the comment above it explains the syntax", () => {
    const explained =
      `/**\n * A block, explained.\n *\n * \`...$( … )\` merges another block here, and \`when $( … ) { … }\` merges a group.\n *\n * Spreading a lookup — \`...$(TONES[this.tone])\` — is exhaustive.\n */\nconst CONTROL = @@( color: red; );\n\n` +
      `const card = @@(\n  ...$(CONTROL);\n  padding: 8px;\n);\n`;
    const { service } = editor(explained);
    const at = explained.lastIndexOf("...$(CONTROL)") + 5;

    const [only] = service.getDefinitionAtPosition(FILE, at) ?? [];
    if (only === undefined) throw new Error("no definition");

    expect(explained.slice(only.textSpan.start, only.textSpan.start + only.textSpan.length)).toBe("CONTROL");
  });

  test("and the bound span covers the name under the cursor", () => {
    const { service } = editor(source);
    const at = source.indexOf("...$(CONTROL)") + 5;

    const got = service.getDefinitionAndBoundSpan(FILE, at);
    if (got === undefined) throw new Error("no bound span");

    expect(source.slice(got.textSpan.start, got.textSpan.start + got.textSpan.length)).toBe("CONTROL");
  });
});

/**
 * `optionalReplacementSpan`, which is the span an editor REPLACES when a completion is accepted.
 *
 * **Reported by a user as "no completion inside a `when` group", and it took eleven measurements to
 * find because the entries were always right.** The list came back with all 551 properties and the
 * one they wanted among them; what was wrong was the span beside it.
 *
 * Every other span this proxy returns is mapped back out of the virtual file — `entry.replacementSpan`
 * on the line below, `textSpan` in `getDefinitionAndBoundSpan`, and so on. This one arrived through
 * `...got` and was handed on with the VIRTUAL file's coordinates, which point at unrelated characters
 * in the author's:
 *
 *     inside a `when` group, typing `op`     the span covered `dd`
 *     at the top of a block, typing `dis`     the span covered `ip}>flip the tone<`
 *
 * The caret is outside a span like that, so an editor is entitled to drop the list — and VS Code
 * did, in the group, while recovering at the top of a block. That difference is why it looked like
 * groups were special when nothing about the group was involved.
 */
describe("the span a completion replaces", () => {
  test.each([
    ["at the top of a block", `const a = <div className={@@(\n  dis${CARET}\n)}>x</div>;\n`, "dis"],
    ["after a declaration", `const a = <div className={@@(\n  display: flex;\n  op${CARET}\n)}>x</div>;\n`, "op"],
    ["inside an `if` group", `const a = <div className={@@(\n  when $(on) {\n    op${CARET}\n  }\n)}>x</div>;\n`, "op"],
    [
      "second in an `if` group",
      `const a = <div className={@@(\n  when $(on) {\n    opacity: 0.5;\n    cu${CARET}\n  }\n)}>x</div>;\n`,
      "cu",
    ],
    ["inside a nested rule", `const a = <div className={@@(\n  &:hover {\n    cu${CARET}\n  }\n)}>x</div>;\n`, "cu"],
  ])("%s covers what was typed", (_what, marked, typed) => {
    const { service, source, caret } = editor(marked);
    const got = service.getCompletionsAtPosition(FILE, caret, undefined);
    if (got === undefined) throw new Error("no completions");

    const span = got.optionalReplacementSpan;
    if (span === undefined) throw new Error("no optionalReplacementSpan");

    // The characters the editor would replace are the ones the author is typing over.
    expect(source.slice(span.start, span.start + span.length)).toBe(typed);
    // And the caret is inside it, which is what an editor checks before it shows the list at all.
    expect(span.start + span.length).toBe(caret);
  });
});

/**
 * And no span may reach past the line the caret is on.
 *
 * **Found while fixing the one above, and it is the worse of the two**: a span that is merely absent
 * costs a completion, and a span that is too LONG deletes code. Measured on the real file, typing
 * `dis` at the top of a block came back with a span of seventeen characters — `dis`, the newline, and
 * the `...` of the spread below it. Accepting `display` would have left:
 *
 *     display{CONTROL};
 *
 * with the spread's own line gone. The cause is the tolerant reading: a declaration with no colon
 * becomes a quoted key, and the quote runs to the end of what it can take.
 *
 * A property name never contains a newline, so a span that does is not a name and is dropped —
 * the editor then replaces the word under the caret, which is what it does with no span at all.
 */
describe("a span that would eat the line below", () => {
  test.each([
    [
      "at the top of a block, above a spread",
      `const a = <div className={@@(\n  dis${CARET}\n  ...$(base);\n)}>x</div>;\n`,
    ],
    ["above another declaration", `const a = <div className={@@(\n  dis${CARET}\n  color: red;\n)}>x</div>;\n`],
    ["above a nested rule", `const a = <div className={@@(\n  dis${CARET}\n  &:hover { color: red; }\n)}>x</div>;\n`],
    ["above the block's own close", `const a = <div className={@@(\n  dis${CARET}\n)}>x</div>;\n`],
  ])("%s", (_what, marked) => {
    const { service, source, caret } = editor(marked);
    const got = service.getCompletionsAtPosition(FILE, caret, undefined);
    if (got === undefined) throw new Error("no completions");

    for (const span of [got.optionalReplacementSpan, got.entries.find((e) => e.name === "display")?.replacementSpan]) {
      if (span === undefined) continue;
      expect(source.slice(span.start, span.start + span.length)).not.toContain("\n");
    }
  });

  /** And what the editor would be left with, which is the fault stated as a fault. */
  test("accepting a completion does not take the line below with it", () => {
    const marked = `const a = <div className={@@(\n  dis${CARET}\n  ...$(base);\n)}>x</div>;\n`;
    const { service, source, caret } = editor(marked);
    const got = service.getCompletionsAtPosition(FILE, caret, undefined);
    const entry = got?.entries.find((one) => one.name === "display");
    if (entry === undefined) throw new Error("no `display`");

    const span = entry.replacementSpan ?? got?.optionalReplacementSpan;
    const applied =
      span === undefined
        ? source
        : source.slice(0, span.start) + (entry.insertText ?? entry.name) + source.slice(span.start + span.length);

    expect(applied).toContain("...$(base);");
  });
});

/**
 * A caret on a blank line at the END of a block, or of a group inside one.
 *
 * **The user's actual fault, and it took thirteen measurements to corner** because every reduced
 * fixture put the blank line BETWEEN two declarations, where it works. At the end of a group it does
 * not: the virtual file closed `__block([…])` before the author's trailing newlines and emitted them
 * after it, so a caret there was outside the call — in the JSX — and TypeScript answered with its
 * globals instead of the properties.
 *
 * Measured on the user's own file: 81 completions with no `cursor` and no `display` among them, where
 * the line above gave 551 with both.
 *
 * The blank line a person is about to type on is exactly where completion is wanted, so this is not
 * an edge: it is what pressing Enter does.
 */
describe("a caret on a blank line at the end", () => {
  test.each([
    ["of a block", `const a = <div className={@@(\n  display: flex;\n  ${CARET}\n)}>x</div>;\n`],
    [
      "of a block, with nothing on the line",
      `const a = <div className={@@(\n  display: flex;\n${CARET}\n)}>x</div>;\n`,
    ],
    [
      "of an `if` group",
      `const a = <div className={@@(\n  when $(on) {\n    opacity: 0.5;\n    ${CARET}\n  }\n)}>x</div>;\n`,
    ],
    [
      "of a group, two blank lines and stray spaces",
      `const a = <div className={@@(\n  when $(on) {\n    opacity: 0.5;\n\n      ${CARET}\n\n  }\n)}>x</div>;\n`,
    ],
    [
      "of a nested rule",
      `const a = <div className={@@(\n  &:hover {\n    color: red;\n    ${CARET}\n  }\n)}>x</div>;\n`,
    ],
  ])("%s offers the property names", (_what, marked) => {
    const offered = names(marked);

    expect(offered.length).toBeGreaterThan(400);
    for (const property of SOME_PROPERTIES) expect(offered).toContain(property);
  });
});

/**
 * Hover, where the answer used to be about the virtual file rather than about CSS.
 *
 * **Reported by a user**: hovering `::after` showed
 * `(property) "&::after": ({ content: string } | …)[]`, which is a true sentence about the object
 * literal the virtual file builds and tells a reader nothing. Measured, three shapes were wrong in
 * two different ways:
 *
 *     display, content    CSS grammar plus Initial/Inherited     already right
 *     ::after, :hover     (property) "&::after": {               noise
 *     @media (…)          (property) "@media (…)": {             noise
 *     if, ...           nothing at all
 *
 * A property already answers well because `asCss` reshapes what the generated types carry. A
 * selector, an at-rule and this language's own markers had nobody to answer for them.
 *
 * ## What is generated and what is written
 *
 * `mdn-data` has 144 selectors with their group and their MDN url and **no description** — so the
 * NAMES are generated, and the sentences are written for the ones whose behaviour surprises people.
 * The generator asserts every written name exists in `mdn-data`, so a sentence cannot be attached to
 * a selector CSS does not have.
 *
 * `when` and `...` are this language's own and have no upstream to read; what they say is what this
 * repository measured about them.
 */
describe("hover", () => {
  const hovered = (code: string, at: string) => {
    const { service, source } = editor(code);
    const got = service.getQuickInfoAtPosition(FILE, source.indexOf(at) + 1);
    return {
      signature: got?.displayParts?.map((one) => one.text).join("") ?? "",
      documentation: got?.documentation?.map((one) => one.text).join("") ?? "",
    };
  };

  const BLOCK =
    `const a = <div css=@@(\n` +
    `  display: flex;\n` +
    `  &::after { content: ""; }\n` +
    `  &:hover { color: red; }\n` +
    `  when $(on) { opacity: 0.5; }\n` +
    `  ...$(base);\n` +
    `  @media (min-width: 40rem) { gap: 8px; }\n` +
    `)>x</div>;\n`;

  test("a pseudo-element says what it is, and what it needs", () => {
    const { signature, documentation } = hovered(BLOCK, "::after");

    expect(signature).toContain("::after");
    expect(signature).not.toContain("(property)");
    expect(documentation).toContain("content");
  });

  test("a pseudo-class says what it is", () => {
    const { signature, documentation } = hovered(BLOCK, ":hover");

    expect(signature).toContain(":hover");
    expect(signature).not.toContain("(property)");
    expect(documentation).not.toBe("");
  });

  test("and carries the MDN link, which is where the rest of it is", () => {
    expect(hovered(BLOCK, "::after").documentation).toContain("developer.mozilla.org");
  });

  test("`when` says what a group does", () => {
    const { signature, documentation } = hovered(BLOCK, "when");

    expect(signature).toContain("when");
    expect(documentation).toContain("later");
  });

  test("`...` says what a spread does", () => {
    const { signature } = hovered(BLOCK, "...$(base)");

    expect(signature).toContain("...");
  });

  /** Every word the block's logic is written in says what it does — not only the first one. */
  const LOGIC =
    `const a = <div className={@@(\n` +
    `  when $(on) { opacity: 0.5; } else when $(off) { opacity: 1; } else { opacity: 0.8; }\n` +
    `  match $(size) { s => ( padding: 2px; ); _ => ( padding: 4px; ); }\n` +
    `  color: match $(tone) { hot => red; _ => blue; };\n` +
    `)}>x</div>;\n`;

  test.each([
    ["`else when`", "else when", "else when $( … )", "first"],
    ["`else`", "else {", "else", "first"],
    ["`match` over groups", "match $(size)", "match $( … )", "arm"],
    ["`match` in a value", "match $(tone)", "match $( … )", "arm"],
  ])("%s says what it does", (_what, at, signature, words) => {
    const said = hovered(LOGIC, at);

    expect(said.signature).toContain(signature);
    expect(said.documentation).toContain(words);
  });

  test("and the spread's note no longer says there is no `else`", () => {
    expect(hovered(BLOCK, "...$(base)").documentation).not.toContain("@else");
  });

  test("an at-rule condition says which at-rule it is", () => {
    const { signature } = hovered(BLOCK, "@media");

    expect(signature).toContain("@media");
    expect(signature).not.toContain("(property)");
  });

  /**
   * And it carries the at-rule's own link. All 19 at-rules in `mdn-data` have one, so this needs no
   * sentence written for it — the condition a person hovers is already the specific question, and
   * the link is where the answer to it lives.
   */
  test("and the at-rule's MDN link, which is generated rather than written", () => {
    const { documentation } = hovered(BLOCK, "@media");

    expect(documentation).toContain("developer.mozilla.org/docs/Web/CSS/Reference/At-rules/@media");
  });

  test.each([
    ["@supports", `const a = <div className={@@(\n  @supports (display: grid) { gap: 8px; }\n)}>x</div>;\n`],
    ["@container", `const a = <div className={@@(\n  @container (min-width: 20rem) { gap: 8px; }\n)}>x</div>;\n`],
  ])("%s too", (name, code) => {
    const { signature, documentation } = hovered(code, name);

    expect(signature).toContain(name);
    expect(documentation).toContain(`developer.mozilla.org/docs/Web/CSS/Reference/At-rules/${name}`);
  });

  /** An at-rule nobody has heard of shows its own text, which is still the honest answer. */
  test("and one with no entry shows its own text", () => {
    const { signature } = hovered(
      `const a = <div className={@@(\n  @invented (x) { gap: 8px; }\n)}>x</div>;\n`,
      "@invented",
    );

    expect(signature).toContain("@invented");
  });

  /** What already worked must keep working — the reason the property path is untouched. */
  test("a property still shows its grammar and its initial value", () => {
    const { signature, documentation } = hovered(BLOCK, "display");

    expect(signature).toContain("display:");
    expect(documentation).toContain("Initial");
  });

  test("and so does a value, through the declaration it belongs to", () => {
    expect(hovered(BLOCK, "flex").signature).toContain("display:");
  });
});

/**
 * WHICH config the editor measures a file against — the fourth answer to one question.
 *
 * A review found this walking up from `host.getCurrentDirectory()`, which for a monorepo opened at
 * its root is one config for files that have their own. So the squiggles an author sees need not be
 * the units the build enforces, and nothing says which of the two is in force. The file is the
 * anchor now, the same as in `check.ts`, `vite.ts` and `esbuild.ts`; see `configReader`.
 */
describe("which config the editor measures a file against", () => {
  const monorepo = () => {
    const repo = mkdtempSync(join(tmpdir(), "ramonda-editor-which-"));
    mkdirSync(join(repo, ".git"), { recursive: true });
    for (const name of ["web", "admin"]) mkdirSync(join(repo, "packages", name), { recursive: true });
    writeFileSync(join(repo, "packages", "web", "ramonda.css.ts"), `export default { units: { length: ["px"] } };\n`);
    writeFileSync(
      join(repo, "packages", "admin", "ramonda.css.ts"),
      `export default { units: { length: ["px", "em"] } };\n`,
    );
    const source = `const a = <div className={@@(\n  padding: 1em;\n)}>x</div>;\nexport default a;\n`;
    for (const name of ["web", "admin"]) writeFileSync(join(repo, "packages", name, "Card.tsx"), source);
    writeFileSync(join(repo, "jsx.d.ts"), JSX_TYPES);
    return repo;
  };

  /** An editor opened at `cwd`, holding both packages' files. */
  const opened = (repo: string, cwd: string) => {
    const files = [join(repo, "packages", "web", "Card.tsx"), join(repo, "packages", "admin", "Card.tsx")];
    const host: ts.LanguageServiceHost = {
      getScriptFileNames: () => [...files, join(repo, "jsx.d.ts")],
      getScriptVersion: () => "1",
      getScriptSnapshot: (name) => {
        const text = ts.sys.readFile(name);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => cwd,
      getCompilationSettings: () => ({
        jsx: ts.JsxEmit.Preserve,
        strict: true,
        target: ts.ScriptTarget.ES2022,
        types: [],
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      }),
      getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
      fileExists: ts.sys.fileExists,
      readFile: ts.sys.readFile,
      readDirectory: ts.sys.readDirectory,
      directoryExists: ts.sys.directoryExists,
      getDirectories: ts.sys.getDirectories,
    };
    const inner = ts.createLanguageService(host);
    return init({ typescript: ts }).create({
      languageService: inner,
      languageServiceHost: host,
      config: { properties: join(PACKAGE, "src", "properties") },
    });
  };

  test("the file's own package, not the folder the editor was opened at", () => {
    const repo = monorepo();
    // Opened at the repository root, where there is no config at all.
    const service = opened(repo, repo);

    const said = service
      .getSemanticDiagnostics(join(repo, "packages", "web", "Card.tsx"))
      .map((one) => ts.flattenDiagnosticMessageText(one.messageText, " "));

    expect(said.join("\n")).toContain("`em` is a length this project does not use");
  });

  test("and the package next door keeps its own answer, in the same session", () => {
    const repo = monorepo();
    const service = opened(repo, repo);

    const said = service
      .getSemanticDiagnostics(join(repo, "packages", "admin", "Card.tsx"))
      .map((one) => ts.flattenDiagnosticMessageText(one.messageText, " "));

    expect(said.join("\n")).not.toContain("CSS unit");
  });
});

/**
 * WHAT A COMPLETION REPLACES, in the two shapes a review found it wrong in.
 *
 * A span that is missing costs a completion; a span that is too long DELETES the author's code, and
 * that has already happened once here. Two more ways it could:
 *
 * **A rewritten run's span is the WHOLE run**, which is the right answer for a diagnostic — a *did
 * you mean* about `dsiplay` underlines `dsiplay` whatever quoting the virtual file needed — and never
 * the right answer for something an editor is about to overwrite. Measured: a caret inside
 * `@media (min-width: 40rem)` came back with a span over the entire prelude and the space before the
 * `{`, on all 551 entries, so accepting the first would have left `accent-color{ color: red; }`.
 *
 * **And a rewritten run was mistaken for a copied one whenever the two lengths coincided.** `spanOf`
 * asked `to - from === sourceLength`, which is an inference and not a fact: a value is emitted
 * quoted and whitespace-folded, so the lengths are equal exactly when folding drops two characters —
 * ordinary aligned CSS. Every span in such a value then shifted by one, the opening quote's worth,
 * and accepting `solid` over `sol   id` produced `ssolidd`: the author's own `s` and `d` left behind.
 *
 * The answer to both is the same, and it is the one this file already reaches for elsewhere:
 * **an editor with no span replaces the word under the caret, which is right, so a span that is not
 * exactly the author's text is not offered at all.**
 */
describe("what a completion is allowed to replace", () => {
  /** The span every entry agrees on, or `undefined` when none is offered — see `replaces`. */
  const replaced = (marked: string) => {
    const { service, caret, source } = editor(marked);
    const got = service.getCompletionsAtPosition(FILE, caret, undefined);
    const spans = new Set(
      [got?.optionalReplacementSpan, ...(got?.entries ?? []).map((entry) => entry.replacementSpan)].map((span) =>
        span === undefined ? "—" : JSON.stringify(source.slice(span.start, span.start + span.length)),
      ),
    );
    return [...spans].sort();
  };

  test.each([
    [
      "a nested rule's prelude",
      `const a = <div className={@@(\n  @media (min-width: 40${CARET}rem) { color: red; }\n)}>x</div>;\n`,
    ],
    [
      "a selector list",
      `const a = <div className={@@(\n  &:hov${CARET}er, &:focus-visible { color: red; }\n)}>x</div>;\n`,
    ],
    ["a short prelude", `const a = <div className={@@(\n  &:ho${CARET} { color: red; }\n)}>x</div>;\n`],
  ])("nothing in %s, because the run stands for all of it", (_what, marked) => {
    expect(replaced(marked)).toEqual(["—"]);
  });

  /**
   * The value whose lengths coincide. `sol   id` folds to `sol id` and gains two quotes, so the
   * rewritten run measures exactly as long as the author's text and was read as a copied one.
   */
  test.each([
    ["three interior spaces", `const a = <div className={@@( border-left-style: sol${CARET}   id; )}>x</div>;\n`],
    ["two trailing spaces", `const a = <div className={@@( flex-direction: col${CARET}  ; )}>x</div>;\n`],
    [
      "one trailing space, the control that always worked",
      `const a = <div className={@@( flex-direction: col${CARET} ; )}>x</div>;\n`,
    ],
  ])("nothing in a value, %s", (_what, marked) => {
    expect(replaced(marked)).toEqual(["—"]);
  });

  /**
   * And what still works, which is the reason this is a filter and not a blanket refusal: a property
   * name is a COPIED run, so its own word is exactly replaceable and is still offered. Some entries
   * carry no span of their own and never did — hence both answers here.
   */
  test("the word being typed, where the run really is the author's own text", () => {
    const marked = `const a = <div className={@@(\n  disp${CARET}\n)}>x</div>;\n`;

    expect(replaced(marked)).toContain('"disp"');
  });
});

/**
 * A DEFINITION IN ANOTHER FILE THAT ALSO HOLDS A BLOCK.
 *
 * `elsewhere` mapped an entry only when it was in the file being asked about, and its comment said
 * an entry in another file "already holds the position it should". A review measured that false: the
 * host is patched program-wide, so EVERY file the program sees is virtual. A definition in a second
 * styled file came back in that file's virtual coordinates — past the end of the author's text, by
 * the length of the preamble.
 *
 * Reached by go-to-definition, go-to-type-definition, go-to-implementation, find-references,
 * definition-and-bound-span and document highlights.
 */
describe("a definition in another file that also holds a block", () => {
  const THEME = join(PACKAGE, "src", "__tests__", "Theme.tsx");
  const THEME_SOURCE = `export const tone = "#10b981";\nexport const box = <i className={@@( color: $(tone); )}>x</i>;\n`;
  const CARD_SOURCE = `import { tone } from "./Theme";\nconst a = <div className={@@( color: $(tone); )}>x</div>;\n`;

  /** Both files in one program, both holding a block, so both are overlaid. */
  const twoFiles = () => {
    const files: Record<string, string> = { [FILE]: CARD_SOURCE, [THEME]: THEME_SOURCE, [JSX_FILE]: JSX_TYPES };
    const host: ts.LanguageServiceHost = {
      getScriptFileNames: () => [FILE, THEME, JSX_FILE],
      getScriptVersion: () => "1",
      getScriptSnapshot: (name) => {
        const text = files[name] ?? ts.sys.readFile(name);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => PACKAGE,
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
    const inner = ts.createLanguageService(host);
    const service = init({ typescript: ts }).create({
      languageService: inner,
      languageServiceHost: host,
      config: { properties: join(PACKAGE, "src", "properties") },
    });
    return { service, sources: { [FILE]: CARD_SOURCE, [THEME]: THEME_SOURCE } as Record<string, string> };
  };

  /** The caret on `tone` inside this file's block — the import's own binding. */
  const caretOnTone = CARD_SOURCE.lastIndexOf("$(tone)") + 2;

  test("the span lands on the declaration, in the author's own text", () => {
    const { service, sources } = twoFiles();

    const [found] = service.getDefinitionAtPosition(FILE, caretOnTone) ?? [];

    expect(found?.fileName).toBe(THEME);
    const text = sources[THEME];
    expect(found.textSpan.start + found.textSpan.length).toBeLessThanOrEqual(text.length);
    expect(text.slice(found.textSpan.start, found.textSpan.start + found.textSpan.length)).toBe("tone");
  });

  test("and so does every reference to it", () => {
    const { service, sources } = twoFiles();

    const found = service.getReferencesAtPosition(FILE, caretOnTone) ?? [];

    expect(found.length).toBeGreaterThan(1);
    for (const one of found) {
      const text = sources[one.fileName];
      if (text === undefined) continue;
      expect(text.slice(one.textSpan.start, one.textSpan.start + one.textSpan.length)).toBe("tone");
    }
  });
});

/**
 * RENAME, and everything else that hands an editor an EDIT.
 *
 * `findRenameLocations` had no proxy at all, and a rename WRITES at the spans it returns. Measured by
 * a review, on a file whose blocks read a binding: renaming it produced
 * `const tone = "redaccentt a = <div css=@@( … ` — the author's own source, corrupted, from one
 * keystroke. The position went in unmapped too, so the wrong symbol was found to begin with.
 *
 * This file already answers this question for formatting edits, code fixes and refactors: **the one
 * place refusing beats answering.** An edit computed against the virtual text has a range nobody
 * wrote and can carry the scaffolding as its new text. So every remaining surface that returns
 * something an editor applies, or a position it selects, declines on a file we overlay.
 *
 * A rename that cannot be offered is a feature missing. A rename that is offered and wrong is the
 * author's file destroyed, and there is no version of this trade where the second is better.
 */
describe("an edit an editor would apply", () => {
  const BLOCK = `const tone = "red";\nconst a = <div className={@@( color: $(tone); )}>x</div>;\n`;
  const caretOnTone = BLOCK.indexOf("tone");

  test("rename is declined on a file with a block", () => {
    const { service } = editor(BLOCK);

    expect(service.findRenameLocations(FILE, caretOnTone, false, false, {})).toBeUndefined();
  });

  test("and so is the rename it would have been asked about first", () => {
    const { service } = editor(BLOCK);

    expect(service.getRenameInfo(FILE, caretOnTone, {}).canRename).toBe(false);
  });

  test("expanding a selection is declined too, because typing then overwrites it", () => {
    const { service } = editor(BLOCK);

    expect(service.getSmartSelectionRange(FILE, caretOnTone)).toEqual({ textSpan: { start: 0, length: 0 } });
  });

  /** A file with no block is nobody's business here and keeps everything it had. */
  test("a file with no block renames normally", () => {
    const { service } = editor(`const tone = "red";\nexport const b = tone;\n`);

    const found = service.findRenameLocations(FILE, `const `.length, false, false, {});

    expect(found?.length).toBe(2);
  });
});

/**
 * The caret right after `@@`, where NOTHING TypeScript knows can stand.
 *
 * **Reported by a user**, twice: *"kada napisem `css={@@` i krenem da kucam `(` desi se
 * `css={@@Component()}`"*, and later the same with `$` at the top of the list. Measured, the list
 * held **1003 entries** — every global, every local, every keyword — because `css={@@}` holds no
 * parens yet, so `findBlocks` sees no site, no overlay is built, and the question goes to
 * TypeScript against the author's own text, where the caret is an expression position.
 *
 * The first entry is preselected, so the next keystroke commits it and writes a name the author
 * never typed into the one place a block was about to be.
 *
 * Only four things can follow `@@`: a `(`, or one of the three named sites this compiles. So that
 * is the list, and the rest is refused rather than filtered — `isGlobalCompletion: false` tells the
 * editor not to fall back to its own word list either.
 */
describe("the caret right after `@@`", () => {
  test("offers the named sites, and nothing else", () => {
    expect(names(`const a = <div className={@@${CARET}}>x</div>;\n`).sort()).toEqual([
      "font-face",
      "keyframes",
      "property",
    ]);
  });

  test("a name half typed narrows to what it could still be", () => {
    expect(names(`const a = <div className={@@key${CARET}}>x</div>;\n`)).toEqual(["keyframes"]);
  });

  test("and a name that could be none of them offers none", () => {
    expect(names(`const a = <div className={@@zzz${CARET}}>x</div>;\n`)).toEqual([]);
  });

  /** The globals are GONE, which is the fault — not merely reordered. */
  test.each([["Component"], ["$"], ["abstract"], ["AbortController"]])("%s is not offered", (name) => {
    expect(names(`const a = <div className={@@${CARET}}>x</div>;\n`)).not.toContain(name);
  });

  /** And once the block is open, the caret is inside CSS and the property names come back. */
  test("inside an opened block it is the properties again, unchanged", () => {
    const got = names(`const a = <div className={@@( ${CARET} )}>x</div>;\n`);

    for (const property of SOME_PROPERTIES) expect(got).toContain(property);
  });

  /**
   * Typing `(` must open a plain block, not commit the first name — which it did.
   *
   * The user met it one message after the list was narrowed: `@@` then `(` wrote `@@keyframes()`.
   * Narrowing the list to three did nothing about this, because the first entry is preselected and
   * VS Code's TypeScript extension adds `(` to the commit characters whenever the position is NOT a
   * new-identifier location.
   *
   * **What this asserts is the contract, not the editor.** Committing is VS Code's behaviour and
   * cannot be exercised from a language service; what can be exercised is the two things it reads,
   * and both are here. `isNewIdentifierLocation` is true because it is TRUE — after `@@` the author
   * may type the `(` of an ordinary block, which is not in the list.
   */
  test("nothing here can be committed by typing, because a `(` is a block and not a name", () => {
    const { service, caret } = editor(`const a = <div className={@@${CARET}}>x</div>;\n`);
    const got = service.getCompletionsAtPosition(FILE, caret, undefined);

    expect(got?.isNewIdentifierLocation).toBe(true);
    for (const entry of got?.entries ?? []) expect(entry.commitCharacters).toEqual([]);
  });

  /** A single `@` is an ordinary decorator and none of this may touch it. */
  test("one `@` is a decorator and is left to TypeScript", () => {
    const got = names(`declare const dec: any;\nclass C {\n  @${CARET}\n}\n`);

    expect(got).not.toEqual(["font-face", "keyframes", "property"]);
  });
});

/**
 * A caret in a nested rule's PRELUDE — `&:` — where the pseudo-classes belong.
 *
 * **Asked for by the user while using it**: *"voleo bih kada napisem `:` da imam autocomplete za
 * `&:hover` i ostale."* Measured before this, `&:` was answered with **828 property names** — the
 * key position's list, in a position where no property can stand. The same fault the `@@` opener
 * had, and the same one `valueWords` exists to fix in a value: the caret maps somewhere TypeScript
 * has an answer for, and the answer is about the wrong thing.
 *
 * The data was already here. `SELECTORS` holds 129 names and `unknown-selector` reads it, so what
 * is offered and what is accepted come from ONE table — which is the trap named in `DESIGN.md`
 * before this was built: an editor that suggests what the checker then reports is worse than one
 * that suggests nothing.
 *
 * A prelude in this language starts with `&` — `CssBlockShape` says so, the key is
 * `` `&${string}` `` — and that is what separates `&:ho` from `color: ho`, whose `:` looks the same
 * from the caret backwards.
 */
describe("a caret in a nested rule's prelude", () => {
  test("`&:` offers the pseudo-classes, not the property names", () => {
    const got = names(`const a = <div className={@@(\n  color: red;\n  &:${CARET}\n)}>x</div>;\n`);

    expect(got).toContain("hover");
    expect(got).toContain("focus");
    expect(got).toContain("first-child");
    expect(got).not.toContain("display");
    expect(got).not.toContain("padding");
  });

  test("half typed, it narrows", () => {
    const got = names(`const a = <div className={@@(\n  &:ho${CARET}\n)}>x</div>;\n`);

    expect(got).toContain("hover");
    expect(got).not.toContain("focus");
  });

  test("`&::` offers the pseudo-ELEMENTS, which are a different set", () => {
    const got = names(`const a = <div className={@@(\n  &::${CARET}\n)}>x</div>;\n`);

    expect(got).toContain("before");
    expect(got).toContain("after");
    // A one-colon pseudo-class is not a pseudo-element, and offering it here would be a report.
    expect(got).not.toContain("hover");
  });

  /**
   * The control that matters: a DECLARATION's colon looks identical from the caret backwards.
   * What separates them is the `&` at the head of the run.
   */
  test("a declaration's colon is untouched, and still answers about values", () => {
    const got = names(`const a = <div className={@@(\n  position: ${CARET}\n)}>x</div>;\n`);

    for (const value of POSITION_VALUES) expect(got).toContain(value);
    expect(got).not.toContain("hover");
  });

  test("and inside the rule's BODY it is the properties again", () => {
    const got = names(`const a = <div className={@@(\n  &:hover { ${CARET} }\n)}>x</div>;\n`);

    for (const property of SOME_PROPERTIES) expect(got).toContain(property);
    expect(got).not.toContain("hover");
  });

  /**
   * A VENDOR-PREFIXED name sorts last, and it was sorting first.
   *
   * Measured in a real project: `&::` offered eight `-moz-` and `-ms-` pseudo-elements before any
   * real one, because the list is alphabetical and a dash sorts before a letter. Somebody typing
   * `&::` wants `before` or `after`; `-moz-progress-bar` is a name they will never reach for.
   *
   * `entryFor` already sorts a function call after a bare word for the same reason — the ordinary
   * answer first — and a prefix is the same judgement one step further.
   */
  test("`&::` offers the ordinary pseudo-elements first", () => {
    const got = names(`const a = <div className={@@(\n  &::${CARET}\n)}>x</div>;\n`);
    const first = got.slice(0, 8);

    expect(first).toContain("before");
    expect(first).toContain("after");
    expect(first.every((one) => !one.startsWith("-"))).toBe(true);
  });

  test("and a prefixed one is still offered, at the end", () => {
    const got = names(`const a = <div className={@@(\n  &::${CARET}\n)}>x</div>;\n`);

    expect(got).toContain("-moz-progress-bar");
    expect(got.indexOf("-moz-progress-bar")).toBeGreaterThan(got.indexOf("before"));
  });

  test("the same for a pseudo-class", () => {
    const got = names(`const a = <div className={@@(\n  &:${CARET}\n)}>x</div>;\n`);

    expect(got.slice(0, 8).every((one) => !one.startsWith("-"))).toBe(true);
    expect(got).toContain("hover");
  });

  /**
   * Everything offered comes from the table the CHECKER reads — one table, both halves.
   *
   * The trap named in `DESIGN.md` before this was built: *"the offer has to match what the rule
   * accepts, or the editor suggests what the checker reports."* It has gone wrong here once already,
   * with `UNION_TYPED` against a project's own config.
   */
  test.each([
    ["a pseudo-class", ":", `&:`],
    ["a pseudo-element", "::", `&::`],
  ])("every %s offered is a key of SELECTORS", (_what, colons, written) => {
    const got = names(`const a = <div className={@@(\n  ${written}${CARET}\n)}>x</div>;\n`);

    expect(got).not.toEqual([]);
    for (const one of got) expect(Object.keys(SELECTORS)).toContain(`${colons}${one}`);
  });
});

/**
 * A project that cannot COMPILE a block, and what the editor owes it.
 *
 * The extension contributes this plugin to every project an editor opens. Where the project has no
 * `@ramonda/css` of its own, the extension's copy answers — about a syntax that project cannot
 * build: measured, `@@( colour: red; )` is `unknown-property` here and *Expected identifier but
 * found "@"* from esbuild. Saying only the first is promising a page the build will not give.
 *
 * **The shape is TypeScript's own**, measured rather than recalled. JSX in a project with no `jsx`
 * option is parsed, is checked, and gets one more diagnostic naming what is missing:
 *
 *     TS17004: Cannot use JSX unless the '--jsx' flag is provided.
 *     TS7026:  JSX element implicitly has type 'any' because no interface 'JSX.IntrinsicElements'…
 *
 * So this sits BESIDE the CSS reports. They are still true about the CSS; this is what makes them a
 * preview rather than a promise.
 */
describe("a project with nothing that compiles a block", () => {
  const source = "const a = <div className={@@(\n  colour: red;\n)}>x</div>;\n";

  test("is told so, once, on the block", () => {
    const { service } = editor(source, { [NO_COMPILER]: true });
    const said = service
      .getSemanticDiagnostics(FILE)
      .filter((one) => String(one.messageText).includes("[no-compiler]"));

    expect(said).toHaveLength(1);
    expect(String(said[0].messageText)).toContain("a build will refuse this file");
    // The page that says how to set it up — the overview no longer carries the steps.
    expect(String(said[0].messageText)).toContain("https://ramonda.dev/style-blocks/setup");
    expect(said[0].category).toBe(ts.DiagnosticCategory.Error);
  });

  test("and still hears what is wrong with the CSS, which is the point of saying both", () => {
    const said = editor(source, { [NO_COMPILER]: true })
      .service.getSemanticDiagnostics(FILE)
      .map((one) => String(one.messageText));

    expect(said.some((one) => one.includes("[no-compiler]"))).toBe(true);
    expect(said.some((one) => one.includes("unknown-property"))).toBe(true);
  });

  /** The control: a project with the package hears nothing about compiling. */
  test("while a project that has the compiler is not told anything", () => {
    const said = editor(source)
      .service.getSemanticDiagnostics(FILE)
      .map((one) => String(one.messageText));

    expect(said.some((one) => one.includes("[no-compiler]"))).toBe(false);
    expect(said.some((one) => one.includes("unknown-property"))).toBe(true);
  });

  /** And a file with no block is not marked, or every file in the project would be. */
  test("and a file with no block in it is left alone", () => {
    const said = editor("const a = 1;\n", { [NO_COMPILER]: true })
      .service.getSemanticDiagnostics(FILE)
      .map((one) => String(one.messageText));

    expect(said.some((one) => one.includes("[no-compiler]"))).toBe(false);
  });
});

/**
 * The rules that need a `ts.Program`, in the EDITOR.
 *
 * They were CI-only when they were written, which is half a feature: a rule a person meets on a
 * push is a rule they meet after they have stopped thinking about the code. The language service
 * has a program of its own, so there is no reason for the wait.
 */
/**
 * **Every span the plugin hands back lands inside the author's own file.**
 *
 * This is the invariant the whole overlay rests on, and the note on the completion proxy says what
 * breaking it costs: *a span that is too short costs a completion; a span that is too long DELETES
 * CODE*. An editor does not check — it applies what it is given.
 *
 * `spanOf` clamps a span to the run it starts in, so the property should hold for every offset in
 * every shape. Eighteen of the fifty proxies return one and none of them was compared against
 * anything; this asks the question that actually matters of all of them at once, at every position
 * in the file rather than at one chosen to pass.
 */
describe("no span the plugin returns can reach outside the file", () => {
  const SHAPES: [string, string][] = [
    [
      "a block among ordinary code",
      `const n = 1;\nconst a = <div className={@@( color: red; padding: 8px; )}>x</div>;\nconst m = n;\nexport default [a, m];\n`,
    ],
    [
      "a block on several lines",
      `const a = (\n  <div\n    id="x"\n    className={@@(\n      color: red;\n      &:hover { gap: 2px; }\n    )}\n  >x</div>\n);\nexport default a;\n`,
    ],
    [
      "two blocks in one file",
      `const a = <div className={@@( color: red; )}>x</div>;\nconst b = <p className={@@( gap: 1px; )}>y</p>;\nexport default [a, b];\n`,
    ],
    [
      "a block with a condition and a match",
      `declare const t: "a" | "b";\nconst a = <div className={@@( when $(t) { color: red; } cursor: match $(t) { a => pointer; b => default; }; )}>x</div>;\nexport default a;\n`,
    ],
  ];

  /**
   * Every `{ start, length }` in an answer that is about THIS file.
   *
   * A `fileName` anywhere in the answer says which file the spans under it belong to — a definition
   * in `lib.d.ts` carries offsets into `lib.d.ts`, and measuring those against the author's length
   * is measuring nothing. The first version of this did exactly that and reported 152 escapes in a
   * file of 120 characters, which was the probe rather than the plugin.
   */
  function spansIn(value: unknown, mine: boolean, found: ts.TextSpan[] = [], seen = new WeakSet()): ts.TextSpan[] {
    if (value === null || typeof value !== "object") return found;
    // An answer can hold a `ts.Type` or a `ts.Symbol`, and those point back at themselves. Walking
    // one without this overflows the stack — which is what the first version of this did.
    if (seen.has(value as object)) return found;
    seen.add(value as object);
    if (Array.isArray(value)) {
      for (const one of value) spansIn(one, mine, found, seen);
      return found;
    }
    const record = value as Record<string, unknown>;
    const here = typeof record.fileName === "string" ? record.fileName === FILE : mine;
    if (here && typeof record.start === "number" && typeof record.length === "number") {
      found.push({ start: record.start, length: record.length });
    }
    for (const one of Object.values(record)) spansIn(one, here, found, seen);
    return found;
  }

  /**
   * **`contextSpan`, which one member of this family forgot.**
   *
   * A highlight, a reference and a definition each carry two spans: `textSpan`, the name itself, and
   * `contextSpan`, the statement an editor shows around it. `elsewhere` and `findReferences` map
   * both; `getDocumentHighlights` mapped only the first. Measured on a file of 103 characters:
   *
   *     at 6    text 6+1     context 948+12
   *     at 19   text 19+1    context 961+64
   *
   * The name came home and the context stayed in the virtual copy, a thousand characters past the
   * end of the author's file — where the preamble lives. What an editor does with that is read a
   * range that is not there.
   */
  test("a highlight's contextSpan comes home too, not just its textSpan", () => {
    const { service, source } = editor(
      `const n = 1;\nconst a = <div className={@@( color: red; )}>x</div>;\nconst m = n;\nexport default [a, m];\n`,
    );

    const contexts = [];
    for (let at = 0; at <= source.length; at++) {
      for (const one of service.getDocumentHighlights(FILE, at, [FILE]) ?? []) {
        for (const span of one.highlightSpans) if (span.contextSpan !== undefined) contexts.push(span.contextSpan);
      }
    }

    // There must BE some, or this asserts nothing.
    expect(contexts.length).toBeGreaterThan(0);
    expect(contexts.filter((one) => one.start + one.length > source.length)).toEqual([]);
  });

  test.each(SHAPES)("%s", (_what, fixture) => {
    const { service, source } = editor(fixture);
    const asked: ts.TextSpan[] = [];

    const fromMethod = new Map<string, ts.TextSpan[]>();
    const note = (name: string, spans: ts.TextSpan[]) => {
      for (const one of spans) (fromMethod.get(name) ?? fromMethod.set(name, []).get(name)!).push(one);
      void 0;
      return spans;
    };
    void note;
    for (let at = 0; at <= source.length; at++) {
      asked.push(
        ...note("getDefinitionAtPosition", spansIn(service.getDefinitionAtPosition(FILE, at), true)),
        ...note("getReferencesAtPosition", spansIn(service.getReferencesAtPosition(FILE, at), true)),
        ...note("getDocumentHighlights", spansIn(service.getDocumentHighlights(FILE, at, [FILE]), true)),
        ...note("getSmartSelectionRange", spansIn(service.getSmartSelectionRange(FILE, at), true)),
        ...note("getBraceMatchingAtPosition", spansIn(service.getBraceMatchingAtPosition(FILE, at), true)),
        ...note("getNameOrDottedNameSpan", spansIn(service.getNameOrDottedNameSpan(FILE, at, at), true)),
        ...note("getSpanOfEnclosingComment", spansIn(service.getSpanOfEnclosingComment(FILE, at, false), true)),
        ...note("getDefinitionAndBoundSpan", spansIn(service.getDefinitionAndBoundSpan(FILE, at), true)),
        ...note("getSignatureHelpItems", spansIn(service.getSignatureHelpItems(FILE, at, undefined), true)),
        ...note(
          "getCompletionsAtPosition",
          spansIn(service.getCompletionsAtPosition(FILE, at, undefined, undefined), true),
        ),
      );
    }
    asked.push(
      ...note("getOutliningSpans", spansIn(service.getOutliningSpans(FILE), true)),
      ...note("getNavigationTree", spansIn(service.getNavigationTree(FILE), true)),
      ...note("getNavigationBarItems", spansIn(service.getNavigationBarItems(FILE), true)),
      ...note("getSemanticDiagnostics", spansIn(service.getSemanticDiagnostics(FILE), true)),
      ...note("getSuggestionDiagnostics", spansIn(service.getSuggestionDiagnostics(FILE), true)),
    );

    // The sweep has to have ASKED something, or "no span escaped" is a claim about an empty list.
    expect(asked.length).toBeGreaterThan(20);
    const bad: string[] = [];
    for (const [name, spans] of fromMethod) {
      for (const one of spans) {
        if (one.start < 0 || one.length < 0 || one.start + one.length > source.length) {
          bad.push(`${name} ${one.start}+${one.length} > ${source.length}`);
        }
      }
    }
    // Named in the failure rather than written to a file: the method is what a reader needs, and it
    // is what took three passes to learn while this was being written.
    expect([...new Set(bad)]).toEqual([]);
  });
});

describe("the typed rules, in the editor", () => {
  test("a style prop nobody uses is reported where it is declared", () => {
    const marked =
      `import type { CssBlock } from "../properties";\n` +
      `export function Card(props: { css?: CssBlock }) {\n` +
      `  return <div className={@@( color: red; )}>x</div>;\n}\n`;
    const { service, source } = editor(marked);
    const found = service
      .getSemanticDiagnostics(FILE)
      .filter((one) => ts.flattenDiagnosticMessageText(one.messageText, " ").includes("[style-prop-never-used]"));

    expect(found).toHaveLength(1);
    expect(found[0].start).toBe(source.indexOf("css?: CssBlock"));
  });

  test("and one that is used is not", () => {
    const marked =
      `import type { CssBlock } from "../properties";\n` +
      `export function Card(props: { css?: CssBlock }) {\n` +
      `  return <div className={@@( color: red; ...$(props.css); )}>x</div>;\n}\n`;
    const { service } = editor(marked);

    expect(service.getSemanticDiagnostics(FILE)).toEqual([]);
  });

  test("a declaration below the spread that clears what a caller may send is reported", () => {
    const marked =
      `import type { CssBlock } from "../properties";\n` +
      `export function Card(props: { css?: CssBlock<{ "padding-left"?: string }> }) {\n` +
      `  return <div className={@@( ...$(props.css); padding: 8px; )}>x</div>;\n}\n`;
    const { service, source } = editor(marked);
    const found = service
      .getSemanticDiagnostics(FILE)
      .filter((one) => ts.flattenDiagnosticMessageText(one.messageText, " ").includes("[style-prop-overridden]"));

    expect(found).toHaveLength(1);
    expect(found[0].start).toBe(source.indexOf("padding: 8px"));
  });

  /**
   * **A state typed as a tuple, in a file with no block at all.**
   *
   * The allow-list is a TYPE, so this one has nothing to do with where a block is written — and a
   * file declaring the props of a component is often exactly that, a file with no block in it. The
   * editor has to ask anyway, which is the same shape as the wrapper below.
   */
  test("a state written as a tuple is reported on the state", () => {
    const marked =
      `import type { CssBlock } from "../properties";\n` +
      `export type CardStyle = { color?: string; "&:hover"?: [{ color?: string }] };\n` +
      `export function Card(props: { css?: CssBlock<CardStyle> }) { return <div className={props.css}>x</div>; }\n`;
    const { service, source } = editor(marked);
    const found = service
      .getSemanticDiagnostics(FILE)
      .filter((one) => ts.flattenDiagnosticMessageText(one.messageText, " ").includes("[state-is-a-tuple]"));

    expect(found).toHaveLength(1);
    expect(found[0].start).toBe(source.indexOf("[{ color?: string }]"));
  });

  /**
   * **An allow-list written as an interface, and the `TS2344` it stands in for.**
   *
   * The editor is where this one matters most: a props file usually holds no block, and that path
   * hands the compiler's diagnostics straight through. Two squiggles on one identifier, and the
   * compiler's is the one that names an index signature and never says `interface`.
   */
  test("an interface allow-list is reported, and the compiler's TS2344 is not", () => {
    const marked =
      `import type { CssBlock } from "../properties";\n` +
      `interface CardStyle { color?: string }\n` +
      `export function Card(props: { css?: CssBlock<CardStyle> }) { return <div className={props.css}>x</div>; }\n`;
    const { service, source } = editor(marked);
    const all = service.getSemanticDiagnostics(FILE);
    const said = (id: string) =>
      all.filter((one) => ts.flattenDiagnosticMessageText(one.messageText, " ").includes(id));

    expect(said("[allow-list-is-an-interface]")).toHaveLength(1);
    expect(said("[allow-list-is-an-interface]")[0].start).toBe(source.lastIndexOf("CardStyle"));
    expect(all.filter((one) => one.code === 2344)).toEqual([]);
  });

  /** The same file with a `type` — nothing to say about it either way. */
  test("and a type alias is quiet", () => {
    const marked =
      `import type { CssBlock } from "../properties";\n` +
      `type CardStyle = { color?: string };\n` +
      `export function Card(props: { css?: CssBlock<CardStyle> }) { return <div className={props.css}>x</div>; }\n`;
    const { service } = editor(marked);

    expect(service.getSemanticDiagnostics(FILE)).toEqual([]);
  });

  /**
   * **A file that declares a style prop and holds no block of its own** — a wrapper that only hands
   * its prop on, which is an ordinary shape.
   *
   * The build reports it. The editor has to agree: a plugin that stayed quiet where the build
   * refuses is the editor promising a page the build will not give, which is the one thing this
   * package says it cannot afford.
   */
  test("a file with no block of its own is still asked about", () => {
    const marked =
      `import type { CssBlock } from "../properties";\n` +
      `export function Card(props: { css?: CssBlock }) {\n` +
      `  return <div className="card">x</div>;\n}\n`;
    const { service } = editor(marked);
    const said = service
      .getSemanticDiagnostics(FILE)
      .map((one) => ts.flattenDiagnosticMessageText(one.messageText, " "));

    expect(said.filter((one) => one.includes("[style-prop-never-used]"))).toHaveLength(1);
  });

  /** The control: a file with a block and no style prop must be as quiet as it ever was. */
  test("a file with no style prop is untouched", () => {
    const { service } = editor(`const a = <div className={@@( display: flex; )}>x</div>;\nexport default a;\n`);

    expect(service.getSemanticDiagnostics(FILE)).toEqual([]);
  });

  /**
   * A host on its own, for a server built in one of the two REDUCED modes.
   *
   * It cannot reuse `editor`'s: that one is patched in place by the plugin and carries a
   * `getSourceFileLike` pointing at a FULL program, which is exactly the thing a reduced server
   * does not have — so borrowing it would measure a server that is not the one under test.
   */
  const reducedHost = (source: string): ts.LanguageServiceHost => {
    const files: Record<string, string> = { [FILE]: source, [JSX_FILE]: JSX_TYPES };
    return {
      getScriptFileNames: () => [FILE, JSX_FILE],
      getScriptVersion: () => "1",
      getScriptSnapshot: (name) => {
        const text = files[name] ?? ts.sys.readFile(name);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => PACKAGE,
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
  };

  /**
   * The SYNTAX server, which the extension contributes to as well.
   *
   * The worry was that these rules would fire wrongly there — a reduced program cannot resolve
   * `CssBlock`, and a squiggle on every file an editor opens would be worse than no rule. Measured,
   * the question does not arise: **TypeScript itself refuses the call.** `getSemanticDiagnostics`
   * is *not allowed in LanguageServiceMode.PartialSemantic`, and a `Syntactic` service has no
   * program at all. So a reduced server never asks, and the plugin never answers.
   *
   * What is asserted instead is the thing that would really break: that the plugin still STARTS
   * under both modes. A throw in `create` is logged at INFO and leaves the un-proxied service, so
   * it would take formatting and folding down silently — which is what the extension exists to fix.
   */
  test("the plugin starts under both reduced server modes", () => {
    const marked =
      `import type { CssBlock } from "../properties";\n` +
      `export function Card(props: { css?: CssBlock }) {\n` +
      `  return <div className={@@( color: red; )}>x</div>;\n}\n`;

    for (const mode of [ts.LanguageServiceMode.PartialSemantic, ts.LanguageServiceMode.Syntactic]) {
      const host = reducedHost(marked);
      const service = init({ typescript: ts }).create({
        languageService: ts.createLanguageService(host, undefined, mode),
        languageServiceHost: host,
        config: {},
      });

      // The outline is one of the commands a syntax server really answers, and the reason the
      // extension contributes the plugin at all.
      expect(() => service.getOutliningSpans(FILE), ts.LanguageServiceMode[mode]).not.toThrow();
    }
  });

  /** And the measured reason the rules cannot misfire there: the call is refused before us. */
  test("a reduced server is not even asked for semantic diagnostics", () => {
    const host = reducedHost(`const a = <div className={@@( display: flex; )}>x</div>;\n`);
    const plain = ts.createLanguageService(host, undefined, ts.LanguageServiceMode.PartialSemantic);

    expect(() => plain.getSemanticDiagnostics(FILE)).toThrow(/not allowed in LanguageServiceMode/);
  });
});

/**
 * The editor, on a block that carries a RUNTIME VALUE.
 *
 * **Every test above uses a block with no hole, and the virtual file now has two helpers** — a
 * block carrying a runtime value is emitted through the second one, so it has been taking a code
 * path nothing here ever walked. What is asserted is that the editor cannot tell the difference:
 * the same completions, the same diagnostics, the same quiet.
 */
/**
 * A block carrying an EXPRESSION, which since the hole went means a `match` or a condition.
 *
 * The vehicle changed and the questions did not: the author's own text is left where they wrote it,
 * so a typo beside it is still reported at the typo, completions still arrive, and the scaffolding
 * the preamble declares is still kept out of what an editor offers.
 */
describe("a block carrying an expression", () => {
  const WITH_A_MATCH = (body: string) =>
    `class Host {\n  brand: "a" | "b" = "a";\n  render() {\n    return <div className={@@(\n${body}\n    )}>x</div>;\n  }\n}\nexport default Host;\n`;

  const MATCH = `      color: match $(this.brand) { a => red; b => blue; };`;

  test("a correct one is as quiet as a static one", () => {
    const { service } = editor(WITH_A_MATCH(`${MATCH}\n      display: flex;`));

    expect(service.getSyntacticDiagnostics(FILE)).toEqual([]);
    expect(service.getSemanticDiagnostics(FILE)).toEqual([]);
  });

  test("a property typo beside it is still reported, at the property", () => {
    const { service, source } = editor(WITH_A_MATCH(`${MATCH}\n      dsiplay: flex;`));
    const [only, ...rest] = service.getSemanticDiagnostics(FILE);

    expect(rest).toEqual([]);
    expect(only.start).toBe(source.indexOf("dsiplay"));
    expect(ts.flattenDiagnosticMessageText(only.messageText, " ")).toContain("[unknown-property]");
  });

  /**
   * **The runtime value itself is reported here too**, which is what the editor owes: the build
   * refuses it, so an editor that stayed quiet would send a person to a failing build.
   */
  test("a runtime value in a declaration is reported, on the hole the author wrote", () => {
    const { service, source } = editor(
      `class Host {\n  brand = "red";\n  render() {\n    return <div className={@@(\n      color: $(this.brand);\n    )}>x</div>;\n  }\n}\nexport default Host;\n`,
    );
    const [only] = service.getSemanticDiagnostics(FILE);

    expect(ts.flattenDiagnosticMessageText(only.messageText, " ")).toContain("[hole-not-allowed]");
    expect(only.start).toBeGreaterThan(source.indexOf("@@("));
    expect(only.start).toBeLessThan(source.indexOf(")}>x"));
  });

  test("property completions still arrive beside it", () => {
    const got = names(WITH_A_MATCH(`${MATCH}\n      /*|*/`));

    for (const one of SOME_PROPERTIES) expect(got, one).toContain(one);
  });

  /**
   * The helpers are scaffolding, and they have to stay out of what an author is offered.
   *
   * **The caret has to be in a TYPESCRIPT position**, and the first version of this test put it
   * inside the block — where the plugin serves CSS property names and the binding filter is never
   * reached, so it passed with a helper deliberately left out of `bindings`. Outside the block is
   * where TypeScript offers everything in scope, which is where the preamble leaks.
   */
  test("no helper is offered where TypeScript offers what is in scope", () => {
    const got = names(
      `class Host {\n  brand: "a" | "b" = "a";\n  render() {\n    return <div className={@@(\n${MATCH}\n    )}>x</div>;\n  }\n}\nconst near = /*|*/;\nexport default [Host, near];\n`,
    );

    expect(got.length).toBeGreaterThan(0);
    expect(got.filter((one) => one.startsWith("__"))).toEqual([]);
  });
});

/**
 * The editor, on a buffer that CHANGES — which is the only state a real one is ever in.
 *
 * Two things answer here and they are not the same thing: the diagnostics come from the language
 * service's PROGRAM, and their positions are mapped home through the plugin's cached VIRTUAL file.
 * If those two ever hold different versions of the file, every position in it is wrong by however
 * much the edit moved — and wrong quietly, because a squiggle in the wrong place still looks like a
 * squiggle.
 */
describe("a file edited under the plugin", () => {
  const SHORT = `class Host {\n  brand = "red";\n  render() {\n    return <div className={@@( dsiplay: flex; )}>x</div>;\n  }\n}\nexport default Host;\n`;
  /** The same file with two long comments ABOVE it, so every offset below them moves. */
  const LONG = `// ${"x".repeat(90)}\n// ${"y".repeat(90)}\n${SHORT}`;

  /** A host whose buffer and version can both move, which `editor` deliberately fixes. */
  function movable() {
    let text = SHORT;
    let version = 0;
    const files: Record<string, string> = { [JSX_FILE]: JSX_TYPES };
    const host: ts.LanguageServiceHost = {
      getScriptFileNames: () => [FILE, JSX_FILE],
      getScriptVersion: (name) => (name === FILE ? String(version) : "1"),
      getScriptSnapshot: (name) => {
        const found = name === FILE ? text : (files[name] ?? ts.sys.readFile(name));
        return found === undefined ? undefined : ts.ScriptSnapshot.fromString(found);
      },
      getCurrentDirectory: () => PACKAGE,
      getCompilationSettings: () => ({
        jsx: ts.JsxEmit.Preserve,
        strict: true,
        target: ts.ScriptTarget.ES2022,
        types: [],
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      }),
      getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
      fileExists: (name) => name === FILE || files[name] !== undefined || ts.sys.fileExists(name),
      readFile: (name) => (name === FILE ? text : (files[name] ?? ts.sys.readFile(name))),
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
      config: { properties: join(PACKAGE, "src", "properties") },
    });

    /** Put a new buffer in, the way an editor does, and read what the plugin says about it. */
    return (next: string) => {
      text = next;
      version += 1;
      return service.getSemanticDiagnostics(FILE).map((one) => ({
        under: text.slice(one.start ?? 0, (one.start ?? 0) + "dsiplay".length),
        said: ts.flattenDiagnosticMessageText(one.messageText, " "),
      }));
    };
  }

  test("a squiggle stays on the character it is about, across an edit that moves it", () => {
    const ask = movable();

    for (const [what, source] of [
      ["as first written", SHORT],
      ["after two lines are inserted above", LONG],
      ["and after they are taken away again", SHORT],
    ] as const) {
      const [only, ...rest] = ask(source);

      expect(rest, what).toEqual([]);
      expect(only?.under, what).toBe("dsiplay");
      expect(only?.said, what).toContain("[unknown-property]");
    }
  });
});

/**
 * A project with no `@ramonda/css` at all, which is every unrelated project an editor opens.
 *
 * The extension contributes its own copy of the plugin, so this runs against a stranger's code all
 * day. What it must say there is one thing — a block cannot be compiled here — and nothing else; a
 * typed rule firing in a project that has never heard of style props would be the extension putting
 * a squiggle in somebody's unrelated file.
 */
describe("the typed rules where nothing can be compiled", () => {
  const withAProp =
    `type CssBlock = { className: string };\n` +
    `export function Card(props: { css?: CssBlock }) {\n` +
    `  return <div className="card">x</div>;\n}\n`;

  test("only the one diagnostic about compiling is given", () => {
    const { service } = editor(withAProp, { [NO_COMPILER]: true });
    const said = service
      .getSemanticDiagnostics(FILE)
      .map((one) => ts.flattenDiagnosticMessageText(one.messageText, " "));

    expect(said.filter((one) => one.includes("style-prop"))).toEqual([]);
  });

  /**
   * And with a name that LOOKS like ours: `CssBlock` here is the file's own type, declared two
   * lines up, and nothing about it is a compiled block. The rules key on the declared name, so this
   * is the shape that would catch them out.
   */
  test("a local type that happens to be called CssBlock is not one", () => {
    const { service } = editor(withAProp);
    const said = service
      .getSemanticDiagnostics(FILE)
      .map((one) => ts.flattenDiagnosticMessageText(one.messageText, " "));

    expect(said.filter((one) => one.includes("style-prop"))).toEqual([]);
  });
});

/** What the build refuses, the editor shows — see `editorRefusals.test.ts` for the shapes. */
describe("a block the build refuses", () => {
  test("is an error in the editor, on the word, in the build's words", () => {
    const marked = `const a = <div className={@@(\n  else { color: red; }\n)}>x</div>;\n`;
    const { service, source } = editor(marked);
    const found = service
      .getSemanticDiagnostics(FILE)
      .filter((one) => ts.flattenDiagnosticMessageText(one.messageText, " ").includes("[block-refused]"));

    expect(found).toHaveLength(1);
    expect(found[0].start).toBe(source.indexOf("else"));
    expect(found[0].category).toBe(ts.DiagnosticCategory.Error);
    expect(ts.flattenDiagnosticMessageText(found[0].messageText, " ")).toContain("`else` belongs right after");
  });
});

/**
 * Logic half typed, which is the state an editor is in most.
 *
 * Found by typing every new construct one character at a time through the plugin: `match`, `match `
 * and `match $` at the head of an item threw — the forgiving read made a match with no subject, and
 * the virtual file wrote a subject that did not exist. Every request the editor makes failed while
 * the word was being typed.
 */
describe("logic being typed", () => {
  const HEAD = `declare const tone: "hot" | "cold";\nconst slide = @@keyframes( from { opacity: 0; } );\nexport const a = <div className={@@(\n  display: flex;\n  `;
  const TAIL = `\n)}>x</div>;\n`;

  test.each([
    ["the word `match` alone", `match${CARET}`],
    ["`match` and a space", `match ${CARET}`],
    ["`match $`", `match $${CARET}`],
    ["`match $(`", `match $(${CARET}`],
    ["a block match with no arms yet", `match $(tone) {${CARET}`],
    ["a choice whose condition names a keyframes block", `animation-name: $(slide) ? a : b;${CARET}`],
    ["`when` alone", `when${CARET}`],
    ["`else` alone", `else${CARET}`],
    ["a choice with no `:` yet", `color: $(true) ? red${CARET}`],
  ])("%s answers every request", (_what, typed) => {
    const { service, caret } = editor(`${HEAD}${typed}${TAIL}`);

    expect(() => service.getSyntacticDiagnostics(FILE)).not.toThrow();
    expect(() => service.getSemanticDiagnostics(FILE)).not.toThrow();
    expect(() => service.getCompletionsAtPosition(FILE, caret, undefined)).not.toThrow();
    expect(() => service.getQuickInfoAtPosition(FILE, Math.max(0, caret - 1))).not.toThrow();
  });
});

/** The `style` attribute's half of `token-set-against-its-declaration`, in the editor — see `check.test.ts`. */
describe("a `style` attribute setting a token, in the editor", () => {
  test("a fixed one is reported on the name, and an undeclared one is not", () => {
    const dir = mkdtempSync(join(tmpdir(), "ramonda-editor-style-"));
    writeFileSync(
      join(dir, "ramonda.css.ts"),
      `import { kind } from ${JSON.stringify(join(PACKAGE, "dist", "config.js"))};\n` +
        `export default { tokens: { $color: kind("color", { sunken: "#f3f4f6" }) } };\n`,
    );
    const file = join(dir, "Card.tsx");
    const source = `export const a = <p style={{ "--color-sunken": "red", "--brand": "red" }}>x</p>;\n`;
    writeFileSync(file, source);
    writeFileSync(join(dir, "jsx.d.ts"), JSX_TYPES);
    const host: ts.LanguageServiceHost = {
      getScriptFileNames: () => [file, join(dir, "jsx.d.ts")],
      getScriptVersion: () => "1",
      getScriptSnapshot: (name) => {
        const text = ts.sys.readFile(name);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => dir,
      getCompilationSettings: () => ({
        jsx: ts.JsxEmit.Preserve,
        strict: true,
        target: ts.ScriptTarget.ES2022,
        types: [],
      }),
      getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
      fileExists: ts.sys.fileExists,
      readFile: ts.sys.readFile,
      readDirectory: ts.sys.readDirectory,
      directoryExists: ts.sys.directoryExists,
      getDirectories: ts.sys.getDirectories,
    };
    const service = init({ typescript: ts }).create({
      languageService: ts.createLanguageService(host),
      languageServiceHost: host,
      config: { properties: join(PACKAGE, "src", "properties") },
    });

    const found = service
      .getSemanticDiagnostics(file)
      .filter((one) =>
        ts.flattenDiagnosticMessageText(one.messageText, " ").includes("[token-set-against-its-declaration]"),
      );

    expect(found.map((one) => one.start)).toEqual([source.indexOf("--color-sunken")]);
  });
});
