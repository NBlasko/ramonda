import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import { cpuTime } from "./cpuTime";
import { CARET, FILE, PACKAGE, POSITION_VALUES, SOME_PROPERTIES, editor, names } from "./pluginFixture";

const require = createRequire(import.meta.url);

/** The language service plugin, as an editor drives it. See `pluginFixture.ts`. */

describe("completion, at every caret a person passes through", () => {
  /**
   * All nine were measured one at a time, and three of them failed on the first design: with nothing
   * typed yet the caret belonged to no mapped run at all and got zero completions — an empty block, a
   * blank line after a declaration, and the position after a semicolon. An empty object literal in
   * the virtual file is what gives that caret somewhere to be.
   */
  test.each([
    ["an empty block", `const a = <div className={@@(${CARET} )}>x</div>;\n`],
    ["a property being typed", `const a = <div className={@@( disp${CARET} )}>x</div>;\n`],
    ["a blank line after a declaration", `const a = <div className={@@(\n  display: flex;\n  ${CARET}\n)}>x</div>;\n`],
    ["after a semicolon on the same line", `const a = <div className={@@( display: flex; ${CARET} )}>x</div>;\n`],
    ["inside a nested rule", `const a = <div className={@@( &:hover { colo${CARET} } )}>x</div>;\n`],
    [
      "a blank line inside a nested rule",
      `const a = <div className={@@(\n  &:hover {\n    ${CARET}\n  }\n)}>x</div>;\n`,
    ],
    ["a block that has no closing paren yet", `const a = <div css=@@( disp${CARET}\nconst after = 1;\n`],
  ])("%s offers the property names", (_what, marked) => {
    const offered = names(marked);

    expect(offered.length).toBeGreaterThan(400);
    for (const property of SOME_PROPERTIES) expect(offered).toContain(property);
  });

  /**
   * THE VIRTUAL FILE'S OWN DECLARATIONS are not the author's, and were offered as if they were.
   *
   * The block helper, composition's two, the hole's type and one per named site are declared at the
   * top of the file, so they are in scope everywhere in it — measured, 1005 entries where 1000
   * belong, with `__block` sorting first. `binding` picks a name the author's source does not
   * contain, so filtering them takes nothing of theirs.
   */
  test.each([
    ["inside a block", `const a = <div className={@@( disp${CARET} )}>x</div>;\n`],
    ["inside a hole", `const tone = 1;\nconst a = <div className={@@( opacity: $(to${CARET}); )}>x</div>;\n`],
    ["in ordinary code beside a block", `const a = <div className={@@( color: red; )}>x</div>;\nconst b = ${CARET}\n`],
    ["in a file with a named site", `const k = @@keyframes( from { opacity: 0; } );\nconst b = ${CARET}\n`],
  ])("%s offers none of this file's own declarations", (_what, marked) => {
    const offered = names(marked);

    expect(offered.filter((one) => one.startsWith("__"))).toEqual([]);
  });

  test("a value being typed offers what that property accepts, and nothing else", () => {
    const offered = names(`const a = <div className={@@( position: stat${CARET} )}>x</div>;\n`);

    for (const value of POSITION_VALUES) expect(offered).toContain(value);
    expect(offered).not.toContain("display");
  });

  /**
   * An open grammar has no union, so TypeScript offers nothing — and this package offers the words
   * itself. See *completion in a value* below for what that is and why it is a second table.
   */
  test("and a value whose grammar is open is answered by us, not by a union", () => {
    const offered = names(`const a = <div className={@@( display: fl${CARET} )}>x</div>;\n`);

    expect(offered).toContain("flex");
    // TypeScript's own union list carries these; ours does not, which is how the two are told apart.
    expect(offered).not.toContain("flex !important");
  });

  test("ordinary code in the same file is untouched", () => {
    const offered = names(
      `const before = 1;\nconst a = <div className={@@( display: flex; )}>x</div>;\nconst c = bef${CARET};\n`,
    );

    expect(offered).toContain("before");
  });

  test("a file with no block at all falls through to the real service", () => {
    const offered = names(`const before = 1;\nconst c = bef${CARET};\n`);

    expect(offered).toContain("before");
  });
});

describe("the red squiggles", () => {
  /**
   * The loud one. The author's file does not parse as TypeScript, so the REAL service reports the
   * block as a syntax error — a squiggle on correct code, which is the worst way for a tool to be
   * wrong. Both diagnostic kinds have to come from the virtual file.
   */
  test("a correct block gets none, even though the file does not parse as TypeScript", () => {
    const marked = `const a = <div className={@@( display: flex; gap: 8px; )}>x</div>;\nexport default a;\n`;
    const { service, withoutThePlugin } = editor(marked);

    expect(withoutThePlugin().length).toBeGreaterThan(0);
    expect(service.getSyntacticDiagnostics(FILE)).toEqual([]);
    expect(service.getSemanticDiagnostics(FILE)).toEqual([]);
  });

  test("a property typo gets one, at the property", () => {
    const marked = `const a = (\n  <div className={@@(\n    dsiplay: flex;\n  )}>x</div>\n);\nexport default a;\n`;
    const { service, source } = editor(marked);

    const [only, ...rest] = service.getSemanticDiagnostics(FILE);
    expect(rest).toEqual([]);
    expect(only.start).toBe(source.indexOf("dsiplay"));
    expect(only.length).toBe("dsiplay".length);
    // OURS since review pass 6 — the rule reports a bare name too, so the build sees it, and the
    // compiler's `TS2561` on that position is dropped. One typo, one squiggle.
    expect(ts.flattenDiagnosticMessageText(only.messageText, " ")).toContain("[unknown-property]");
    expect(ts.flattenDiagnosticMessageText(only.messageText, " ")).toContain("display");
  });

  test("an ordinary type error in the same file still arrives, at its own place", () => {
    const marked = `const n: number = "no";\nconst a = <div className={@@( display: flex; )}>x</div>;\nexport default [n, a];\n`;
    const { service, source } = editor(marked);

    const [only] = service.getSemanticDiagnostics(FILE);
    expect(only.start).toBe(source.indexOf("n: number"));
  });

  /**
   * An ordinary type error SHARING the line with a block whose fault a rule of ours speaks for.
   *
   * The drop was keyed on the LINE, and a line holds as much as an author puts on it — measured, a
   * one-line component swallowed `const n: number = "no"` because the block beside it had a
   * property typo. The unit is the declaration, not the line, exactly as in `check.ts`.
   */
  test("a type error sharing the line with a block's own fault still arrives", () => {
    const marked = `const n: number = "no"; const a = <div className={@@( dsiplay: flex; )}>x</div>;\nexport default [n, a];\n`;
    const { service, source } = editor(marked);

    const found = service.getSemanticDiagnostics(FILE);
    expect(found.map((one) => one.start)).toContain(source.indexOf("n: number"));
    expect(found.map((one) => ts.flattenDiagnosticMessageText(one.messageText, " "))).toContainEqual(
      expect.stringContaining("[unknown-property]"),
    );
    expect(found).toHaveLength(2);
  });

  /**
   * THE DIMMING, which is a diagnostic nobody thinks of as one.
   *
   * VS Code fades unused code out, and what it fades is `getSuggestionDiagnostics` — a third list
   * beside the semantic and syntactic ones. It was not proxied, so it came straight off the VIRTUAL
   * file with virtual positions, and an editor applied them to the author's text at face value.
   *
   * Reported by the user, who saw a word half-coloured and hovered a `<div>` they wrote:
   *
   *     TS6133 at 200+6   lands on "olor: "   '__vars' is declared but its value is never read
   *     TS6133 at 397+6   past the end        '__cond' …
   *     TS6133 at 519+6   past the end        '__from' …
   *
   * Two faults in one: the positions are somebody else's, and the subject is scaffolding this
   * package wrote. `__vars`, `__cond` and `__from` are names no author can act on.
   *
   * It is the same fault the semantic-token note below records — a list of SPANS handed over
   * unmapped — which is why this is a class and not an oversight: every method that answers with a
   * position has to be mapped or dropped, and the next one added will be too.
   */
  test("the unused-code dimming is the author's own, or is not shown", () => {
    const marked =
      `export class Card {\n  toggle = true;\n  render() {\n` +
      `    const shade = this.toggle ? "red" : "blue";\n` +
      `    return (\n      <div\n        className={@@(\n          color: white;\n` +
      `          &:hover { color: $(shade); }\n        )}\n      >x</div>\n    );\n  }\n}\n`;
    const { service } = editor(marked);

    for (const one of service.getSuggestionDiagnostics(FILE)) {
      const said = ts.flattenDiagnosticMessageText(one.messageText, " ");
      // Nothing about the scaffolding: those are names the author never wrote.
      expect(said).not.toMatch(/__vars|__cond|__from|__block|__val/);
    }
  });

  test("and an unused name the author DID write is still dimmed, which is the control", () => {
    const marked = `const spare = 1;\nconst a = <div className={@@( display: flex; )}>x</div>;\nexport default a;\n`;
    const { service, source } = editor(marked);

    const found = service.getSuggestionDiagnostics(FILE).filter((one) => one.code === 6133);
    expect(found).toHaveLength(1);
    expect(source.slice(found[0].start ?? 0, (found[0].start ?? 0) + (found[0].length ?? 0))).toBe("spare");
  });

  /**
   * A `// TODO` the author wrote, at the place they wrote it.
   *
   * Found by the same sweep as the dimming: every method that answers with a POSITION has to be
   * mapped or dropped, and this one was neither. Measured, a comment on line five came back at
   * offset 838 of a file a hundred characters long.
   */
  test("a TODO comment keeps the author's own position", () => {
    const marked = `const a = <div className={@@( color: white; )}>x</div>;\n// TODO: one the author wrote\nexport default a;\n`;
    const { service, source } = editor(marked);

    const found = service.getTodoComments(FILE, [{ text: "TODO", priority: 1 }]);
    expect(found).toHaveLength(1);
    expect(source.slice(found[0].position, found[0].position + 4)).toBe("TODO");
  });

  /**
   * A project-wide setup fault — the block shape not resolving — is deliberately NOT surfaced here.
   * An editor would show it on every file the author opens; `ramonda-css` says it once.
   *
   * **The control matters more than the assertion.** Asserting an empty list is what a plugin that
   * silently returned nothing would also pass, so the inner service is asked the same question first
   * and has to have something to say.
   */
  test("the scaffolding's own diagnostics are not shown", () => {
    const marked = `const a = <div className={@@( display: flex; )}>x</div>;\nexport default a;\n`;
    // A shape that genuinely does not resolve. Leaving `properties` unset does NOT do it — measured:
    // `@ramonda/css/properties` resolves through this package's own `node_modules`, so the default is
    // the real map and there is nothing to report.
    const { service, unmapped } = editor(marked, { properties: "./nothing-is-here" });

    expect(unmapped().length).toBeGreaterThan(0);
    expect(service.getSemanticDiagnostics(FILE)).toEqual([]);
  });
});

describe("the CSS rules, as squiggles", () => {
  /**
   * Where the hole rule earns its place. The build refuses a hole written where a custom property
   * cannot go — there is no correct compilation — so the only place it can be SAID rather than
   * enforced is here, under the character, while it is being typed.
   */
  test("a hole where a custom property cannot go is an error under the `$(`", () => {
    const marked = `const a = (\n  <div className={@@(\n    $(name): 24px;\n  )}>x</div>\n);\n`;
    const { service, source } = editor(marked);

    const [only] = service.getSemanticDiagnostics(FILE);
    expect(only.start).toBe(source.indexOf("$(", source.indexOf("@@(") + 3));
    expect(only.length).toBe(1);
    expect(only.category).toBe(ts.DiagnosticCategory.Error);
    expect(ts.flattenDiagnosticMessageText(only.messageText, " ")).toContain("hole-out-of-place");
  });

  /**
   * **An error, and it was a warning until the build began refusing these.**
   *
   * The old note said a warning was the honest answer because a page with `display: flexx` renders
   * and the declaration is simply dropped. That stopped being true the day `transform` started
   * running the checker: every finding these rules produce now REFUSES the build, so a yellow
   * squiggle sat under something that does not compile — the editor promising a page the build will
   * not give.
   *
   * The severity is not a judgement about how bad the CSS is. It is the answer to "will this
   * build?", and there is one answer.
   */
  test.each([
    ["an unknown value", `const a = <div className={@@( position: statikk; )}>x</div>;\n`],
    ["a `//` comment", `const a = <div className={@@(\n  // why\n  color: red;\n)}>x</div>;\n`],
    ["a dashed property near a real one", `const a = <div className={@@( padding-lft: 8px; )}>x</div>;\n`],
  ])("%s is an error, because the build refuses it", (_what, marked) => {
    const { service } = editor(marked);
    const [only] = service.getSemanticDiagnostics(FILE);

    expect(only.category).toBe(ts.DiagnosticCategory.Error);
  });

  /**
   * **And the bare attribute is an error now, wherever it is written.**
   *
   * It was a SUGGESTION, and the note here said nothing was wrong with a block an editor cannot
   * colour — true while the spelling compiled. It does not compile any more: a block is a TypeScript
   * value and a bare attribute is the one spelling that is not one. So the severity follows the same
   * question every other rule answers, "will this build?", and there is one answer.
   *
   * The position is deliberately NOT the block: it is the attribute NAME, because that is what has
   * to change and it is where the braces go.
   */
  test("a block written as a bare attribute is an error, wherever it is", () => {
    const marked = `const a = <div css=@@( color: red; )>x</div>;\n`;
    const { service, source } = editor(marked);

    const found = service
      .getSemanticDiagnostics(FILE)
      .filter((one) => ts.flattenDiagnosticMessageText(one.messageText, " ").includes("block-as-a-jsx-attribute"));

    expect(found).toHaveLength(1);
    expect(found[0].category).toBe(ts.DiagnosticCategory.Error);
    expect(found[0].start).toBe(source.indexOf("css="));
    expect(found[0].length).toBe("css".length);
    expect(ts.flattenDiagnosticMessageText(found[0].messageText, " ")).toContain("css={@@( … )}");
  });

  /** The first attribute on the tag's own line was the one position it worked in. Not any more. */
  test("including the one position that used to be allowed", () => {
    const marked = `const a = <div css=@@( color: red; )>x</div>;\n`;
    const { service } = editor(marked);

    expect(
      service
        .getSemanticDiagnostics(FILE)
        .filter((one) => ts.flattenDiagnosticMessageText(one.messageText, " ").includes("block-as-a-jsx-attribute")),
    ).toHaveLength(1);
  });

  /**
   * One fault, one squiggle. `TS2353` says the same thing the rule does and without the suggestion,
   * because a quoted object key gets none — measured through a real `tsserver`, the editor was
   * showing both while `ramonda-css` had been dropping the duplicate since it was written.
   */
  test("the compiler's word is dropped where a rule of ours said it better", () => {
    const marked = `const a = (\n  <div className={@@(\n    flex-dirction: row;\n  )}>x</div>\n);\n`;
    const { service } = editor(marked);

    const found = service.getSemanticDiagnostics(FILE);
    expect(found).toHaveLength(1);
    expect(ts.flattenDiagnosticMessageText(found[0].messageText, " ")).toContain("flex-direction");
  });

  test("a property typo the types cannot suggest gets the rule's suggestion", () => {
    const marked = `const a = (\n  <div className={@@(\n    flex-dirction: row;\n  )}>x</div>\n);\n`;
    const { service, source } = editor(marked);

    const ours = service
      .getSemanticDiagnostics(FILE)
      .filter((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " ").startsWith("["));

    expect(ours).toHaveLength(1);
    expect(ours[0].start).toBe(source.indexOf("flex-dirction"));
    expect(ts.flattenDiagnosticMessageText(ours[0].messageText, " ")).toContain("flex-direction");
  });

  /**
   * The diagnostic hangs on a source file built from the AUTHOR's text, not the virtual copy. An
   * editor resolves a position against that file, and the two differ inside a block — so the wrong
   * one would put the squiggle wherever they happen to diverge.
   */
  test("the file a diagnostic names holds the author's own text", () => {
    const marked = `const a = (\n  <div className={@@(\n    display: flexx;\n  )}>x</div>\n);\n`;
    const { service, source } = editor(marked);

    const [only] = service.getSemanticDiagnostics(FILE);
    expect(only.file?.text).toBe(source);
    expect(source.slice(only.start ?? 0, (only.start ?? 0) + (only.length ?? 0))).toBe("flexx");
  });

  test("and a correct block still gets none", () => {
    const { service } = editor(`const a = <div className={@@( display: flex; gap: 8px; )}>x</div>;\n`);

    expect(service.getSemanticDiagnostics(FILE)).toEqual([]);
  });
});

describe("hover", () => {
  test("over a hole's expression, it is the expression's own type", () => {
    const marked = `const accent: string = "#10b981";\nconst a = <div className={@@( color: $(acc${CARET}ent); )}>x</div>;\n`;
    const { service, caret } = editor(marked);

    const info = service.getQuickInfoAtPosition(FILE, caret);
    expect(info).toBeDefined();
    expect(ts.displayPartsToString(info?.displayParts ?? [])).toContain("string");
  });

  /**
   * A value is a string literal in the virtual file, and TypeScript answers nothing about a position
   * inside one — measured through a real `tsserver`, this came back empty. The question is asked
   * again at the declaration, which is what a reader wanted: the property, its grammar, its initial
   * value, and a link to the page that documents it.
   */
  test("over a value, it is the property that value belongs to", () => {
    const marked = `const a = <div className={@@( flex-direction: col${CARET}umn; )}>x</div>;\n`;
    const { service, caret } = editor(marked);

    const info = service.getQuickInfoAtPosition(FILE, caret);
    // The grammar — out of MDN's own data — is the SIGNATURE line now rather than a footnote.
    // See *hovering a declaration*: it moved up, it was not copied.
    expect(ts.displayPartsToString(info?.displayParts ?? [])).toContain("flex-direction");
    expect(ts.displayPartsToString(info?.displayParts ?? [])).toContain("row-reverse");
  });

  /**
   * Over a SHORTHAND's value, the longhands it is written as — the split the build makes, so a reader
   * sees which part of `4px solid var(--accent)` goes where. A user asked for the value to say
   * something about itself rather than repeat the property's grammar.
   */
  test("over a shorthand's value, it is the longhands the value becomes", () => {
    const marked = `const a = <div className={@@( border-left: 4px so${CARET}lid currentColor; )}>x</div>;\n`;
    const { service, caret, source } = editor(marked);

    const info = service.getQuickInfoAtPosition(FILE, caret);
    const said = ts.displayPartsToString(info?.displayParts ?? []);
    expect(said).toContain("border-left-width: 4px");
    expect(said).toContain("border-left-style: solid");
    expect(said).toContain("border-left-color: currentColor");
    expect(source.slice(info?.textSpan.start, (info?.textSpan.start ?? 0) + (info?.textSpan.length ?? 0))).toBe(
      "4px solid currentColor",
    );
  });

  /** Found in review: the trailing-`;` strip was CUBIC — 5000 spaces took 65 s — and a hover is per caret move. */
  test("and a hover over a value of long whitespace answers at once", () => {
    const marked = (round: number) =>
      `const a = <div className={@@( border-left: 4px${" ".repeat(20_000 + round)}so${CARET}lid red; )}>x</div>;\n`;
    // A program of its own each round, built before the clock starts — a language service builds it on
    // the first question, so it is asked for here — and only the hover is timed.
    const open = (round: number) => {
      const opened = editor(marked(round));
      opened.service.getProgram();
      return opened;
    };
    expect(cpuTime(open, ({ service, caret }) => service.getQuickInfoAtPosition(FILE, caret))).toBeLessThan(500);
  });

  /** The user's own example: a `var()` may stand for any part, so the build keeps it whole, and says so. */
  test("and over one with a var(), why it is kept whole", () => {
    const marked = `const a = <div className={@@( border-left: 4px so${CARET}lid var(--accent); )}>x</div>;\n`;
    const { service, caret } = editor(marked);

    const info = service.getQuickInfoAtPosition(FILE, caret);
    const said = ts.displayPartsToString(info?.displayParts ?? []);
    expect(said).toBe("border-left: 4px solid var(--accent)");
    expect(ts.displayPartsToString(info?.documentation ?? [])).toContain("`var()`");
  });

  test("and a longhand's value is still the property's own answer", () => {
    const marked = `const a = <div className={@@( color: r${CARET}ed; )}>x</div>;\n`;
    const { service, caret } = editor(marked);
    expect(ts.displayPartsToString(service.getQuickInfoAtPosition(FILE, caret)?.displayParts ?? [])).not.toContain(
      "color-",
    );
  });

  test("and a shorthand value it cannot split keeps the property's own answer", () => {
    const marked = `const a = <div className={@@( border-left: $(w)px so${CARET}lid red; )}>x</div>;\n`;
    const { service, caret } = editor(marked);
    expect(ts.displayPartsToString(service.getQuickInfoAtPosition(FILE, caret)?.displayParts ?? [])).not.toContain(
      "border-left-style: solid",
    );
  });

  test("over a property name, it is that property with what it accepts", () => {
    const marked = `const a = <div className={@@( flex-dir${CARET}ection: column; )}>x</div>;\n`;
    const { service, caret } = editor(marked);

    const info = service.getQuickInfoAtPosition(FILE, caret);
    expect(ts.displayPartsToString(info?.displayParts ?? [])).toContain("flex-direction");
    expect(ts.displayPartsToString(info?.documentation ?? [])).toContain("Inherited");
  });

  test("and a file with no block falls through", () => {
    const marked = `const accent: string = "x";\nconst b = acc${CARET}ent;\n`;
    const { service, caret } = editor(marked);

    expect(ts.displayPartsToString(service.getQuickInfoAtPosition(FILE, caret)?.displayParts ?? [])).toContain(
      "string",
    );
  });
});

describe("what the plugin does not touch", () => {
  test("everything else falls through, so nothing an editor offers disappears", () => {
    const marked = `const a = <div className={@@( display: flex; )}>x</div>;\nexport default a;\n`;
    const { service } = editor(marked);

    // A method the proxy does not override, answering from the real service.
    expect(typeof service.getProgram).toBe("function");
    expect(service.getProgram()).toBeDefined();
  });

  test("a file with no block gets the real service's diagnostics, both kinds", () => {
    const { service } = editor(`const n: number = "no";\nexport default n;\n`);

    expect(service.getSyntacticDiagnostics(FILE)).toEqual([]);
    expect(service.getSemanticDiagnostics(FILE)).toHaveLength(1);
  });

  /**
   * **A file with NO BLOCK is answered by the real service, method for method.**
   *
   * Every proxy added for the surface has two sides, and the tests above only ever exercise one:
   * refusing or mapping for an overlaid file. The other side is the claim that matters to everybody
   * who is not using this syntax in a particular file — nothing an editor offers may disappear
   * because a plugin is installed.
   *
   * Asserted as SAMENESS against a service with no plugin in front of it, rather than as an outcome,
   * because "what TypeScript would have said" is the whole claim and an outcome would only restate
   * this test's own fixture.
   */
  test("every method the surface proxies answers exactly as it would with no plugin", () => {
    const plainSource = `const tone = "red";\nconst other = tone;\nexport default other;\n`;
    const { service, plain, source } = editor(plainSource);
    const at = source.indexOf("other");
    const range = { pos: at, end: at + 5 };
    const span = { start: 0, length: source.length };

    const same = (what: string, run: (one: ts.LanguageService) => unknown) => {
      expect([what, JSON.stringify(run(service)) ?? null]).toEqual([what, JSON.stringify(run(plain)) ?? null]);
    };

    same("toggleLineComment", (one) => one.toggleLineComment(FILE, range));
    same("toggleMultilineComment", (one) => one.toggleMultilineComment(FILE, range));
    same("commentSelection", (one) => one.commentSelection(FILE, range));
    same("uncommentSelection", (one) => one.uncommentSelection(FILE, range));
    same("getDocCommentTemplateAtPosition", (one) => one.getDocCommentTemplateAtPosition(FILE, 0));
    same("getJsxClosingTagAtPosition", (one) => one.getJsxClosingTagAtPosition(FILE, at));
    same("getLinkedEditingRangeAtPosition", (one) => one.getLinkedEditingRangeAtPosition(FILE, at));
    same("findReferences", (one) => one.findReferences(FILE, source.indexOf("tone")));
    same("getBreakpointStatementAtPosition", (one) => one.getBreakpointStatementAtPosition(FILE, at));
    same("getSpanOfEnclosingComment", (one) => one.getSpanOfEnclosingComment(FILE, at, false));
    same("getNameOrDottedNameSpan", (one) => one.getNameOrDottedNameSpan(FILE, at, at + 5));
    same("getBraceMatchingAtPosition", (one) => one.getBraceMatchingAtPosition(FILE, source.indexOf('"')));
    same("getIndentationAtPosition", (one) => one.getIndentationAtPosition(FILE, at, {}));
    same("isValidBraceCompletionAtPosition", (one) => one.isValidBraceCompletionAtPosition(FILE, at, 123));
    same("provideInlayHints", (one) => one.provideInlayHints(FILE, span, {}));
    same("prepareCallHierarchy", (one) => one.prepareCallHierarchy(FILE, at));
    same("getSyntacticClassifications", (one) => one.getSyntacticClassifications(FILE, span));
    same("getSemanticClassifications", (one) => one.getSemanticClassifications(FILE, span));
    same("getEncodedSyntacticClassifications", (one) => one.getEncodedSyntacticClassifications(FILE, span));
    same("getEncodedSemanticClassifications", (one) => one.getEncodedSemanticClassifications(FILE, span, undefined));
    same("getEditsForFileRename", (one) =>
      one.getEditsForFileRename(join(dirname(FILE), "theme.ts"), join(dirname(FILE), "colours.ts"), {}, {}),
    );
    same("getOutliningSpans", (one) => one.getOutliningSpans(FILE));
    same("getSmartSelectionRange", (one) => one.getSmartSelectionRange(FILE, at));
    same("getRenameInfo", (one) => one.getRenameInfo(FILE, source.indexOf("tone"), {}));
    same("getFormattingEditsForDocument", (one) => one.getFormattingEditsForDocument(FILE, {}));
    same("getFormattingEditsForRange", (one) => one.getFormattingEditsForRange(FILE, 0, source.length, {}));
    same("getFormattingEditsAfterKeystroke", (one) => one.getFormattingEditsAfterKeystroke(FILE, at, ";", {}));
    same("getCodeFixesAtPosition", (one) => one.getCodeFixesAtPosition(FILE, at, at + 5, [2304], {}, {}));
    same("getApplicableRefactors", (one) => one.getApplicableRefactors(FILE, at, {}));
    same("getDocumentHighlights", (one) => one.getDocumentHighlights(FILE, at, [FILE]));
    same("getSignatureHelpItems", (one) => one.getSignatureHelpItems(FILE, at, undefined));
    same("getDefinitionAndBoundSpan", (one) => one.getDefinitionAndBoundSpan(FILE, at));
    same("getNavigationBarItems", (one) => one.getNavigationBarItems(FILE));
    same("getNavigationTree", (one) => one.getNavigationTree(FILE));
  });

  /** And the call-hierarchy pair, which needs an item to ask about rather than a position. */
  test("the call hierarchy is the real service's for a file with no block", () => {
    const plainSource = `function one() { two(); }\nfunction two() {}\nexport default one;\n`;
    const { service, plain, source } = editor(plainSource);
    const at = source.indexOf("two()");

    const item = plain.prepareCallHierarchy(FILE, at);
    expect(item).toBeDefined();
    const only = Array.isArray(item) ? item[0] : item;
    expect(JSON.stringify(service.provideCallHierarchyIncomingCalls(FILE, only?.selectionSpan.start ?? at))).toBe(
      JSON.stringify(plain.provideCallHierarchyIncomingCalls(FILE, only?.selectionSpan.start ?? at)),
    );
    expect(JSON.stringify(service.provideCallHierarchyOutgoingCalls(FILE, only?.selectionSpan.start ?? at))).toBe(
      JSON.stringify(plain.provideCallHierarchyOutgoingCalls(FILE, only?.selectionSpan.start ?? at)),
    );
  });

  test("a caret past the end of the file answers nothing rather than guessing", () => {
    const { service, source } = editor(`const a = <div className={@@( display: flex; )}>x</div>;\n`);

    expect(service.getCompletionsAtPosition(FILE, source.length + 50, undefined)).toBeUndefined();
    expect(service.getQuickInfoAtPosition(FILE, source.length + 50)).toBeUndefined();
  });

  test("and a file that is not source at all behaves exactly as it would with no plugin", () => {
    // `.css`, `.json`, somebody else's virtual module: not ours to read. "Left alone" is the whole
    // claim, so it is asserted as SAMENESS rather than as an outcome — measured, the real service
    // throws for a file outside the program, and the plugin has no business changing that.
    const { service, plain } = editor(`const a = <div className={@@( display: flex; )}>x</div>;\n`);
    const styles = join(PACKAGE, "src", "__tests__", "styles.css");

    const through = (run: () => unknown) => {
      try {
        return { threw: false, value: run() };
      } catch (error) {
        return { threw: true, message: (error as Error).message };
      }
    };

    expect(through(() => service.getSemanticDiagnostics(styles))).toEqual(
      through(() => plain.getSemanticDiagnostics(styles)),
    );
  });
});

/**
 * The colours the LANGUAGE SERVICE paints, which are not the grammar's.
 *
 * ## The fault this exists for
 *
 * An editor paints twice: a TextMate grammar first, then semantic tokens from the language service
 * over the top. The plugin serves the VIRTUAL file to the service, so every span the service reports
 * is an offset into text the author never wrote — and the preamble alone makes that hundreds of
 * characters. Applied to the author's file at face value, every semantic colour in the file lands on
 * the wrong characters, ABOVE the block as well as below, because the shift is the same everywhere.
 *
 * It cannot be seen in a diagnostic, because a diagnostic is mapped. It is only visible as colour,
 * which is why it survived the whole of track K: the plugin was measured by what it reported.
 */
describe("semantic colours", () => {
  const CODE = `const before = 1;
const a = <div className={@@( display: flex; )}>x</div>;
const after = 2;
export default [before, a, after];
`;

  const spansOf = (service: ts.LanguageService, source: string) => {
    const { spans } = service.getEncodedSemanticClassifications(
      FILE,
      { start: 0, length: source.length },
      ts.SemanticClassificationFormat.TwentyTwenty,
    );

    const out: { text: string; at: number }[] = [];
    for (let i = 0; i < spans.length; i += 3)
      out.push({ at: spans[i], text: source.slice(spans[i], spans[i] + spans[i + 1]) });
    return out;
  };

  test("a span lands on the identifier it is meant to colour", () => {
    const { service, source } = editor(CODE);

    // `before` is declared ABOVE the block, so nothing about it is the block's business.
    expect(spansOf(service, source)).toContainEqual({ text: "before", at: source.indexOf("before") });
  });

  /**
   * Inside a block the GRAMMAR is the authority, and TypeScript's opinion is not just redundant, it
   * is wrong. Measured in a real editor: `display` came out white and `flex-direction` blue, in the
   * same block, and the two have identical TextMate scopes. The difference was the semantic layer —
   * `display` is a bare key in the virtual file and gets a token, `flex-direction` has to be quoted
   * and gets none — so a CSS property was painted as a TypeScript property, at random.
   *
   * A hole is the exception, and it has to be: it really is TypeScript, and `this.weight` inside one
   * should read as `this.weight` reads anywhere else.
   */
  test("no semantic token paints the CSS, and a hole still gets one", () => {
    const marked = `const accent = "red";\nconst a = <div className={@@( display: flex; color: $(accent); )}>x</div>;\nexport default [a, accent];\n`;
    const { service, source } = editor(marked);
    const covers = (what: string) => {
      const at = source.indexOf(what, source.indexOf("css=@@("));
      return spansOf(service, source).some((span) => span.at <= at && at < span.at + span.text.length);
    };

    expect(covers("display")).toBe(false);
    expect(covers("flex")).toBe(false);
    expect(covers("accent")).toBe(true);
  });

  /** The sweeping version: a semantic token is an identifier, so every span has to slice out one. */
  test("every span slices an identifier out of the author's own text", () => {
    const { service, source } = editor(CODE);
    const notIdentifiers = spansOf(service, source).filter((span) => !/^[A-Za-z_$][\w$]*$/.test(span.text));

    expect(notIdentifiers).toEqual([]);
  });
});

/**
 * Everything else an editor asks about a POSITION.
 *
 * ## The fault this exists for
 *
 * The plugin used to map four methods and let the rest fall through, on the belief that a
 * fall-through answers about the author's own file. It does not: the host is patched in place, so
 * the service reads the virtual text for every question, and an unmapped answer is an offset into
 * text nobody wrote. Measured on a four-line file, all of it was wrong at once — folding spans that
 * sliced nothing, an outline listing `__block` beside the author's own names, go-to-definition
 * landing on the empty string, and a document highlight covering half the file.
 *
 * None of it is visible in a diagnostic, which is why it survived a plugin measured by what it
 * reported.
 */
/**
 * THE SURFACE ITSELF — which methods carry a position or an edit, and whether each is answered for.
 *
 * `Object.create(service)` means everything not overridden falls through, and the host is patched IN
 * PLACE, so a fall-through answers about the VIRTUAL text. That is the fault review 4 called "the
 * whole position surface", and it was repaired one method at a time — which is a repair that rots,
 * because TypeScript adds methods and nothing here would notice.
 *
 * So the surface is read out of `typescript.d.ts` and compared. A method that carries a position or
 * an edit is either proxied or listed below with the reason it needs no proxy — and a new one is a
 * failing test rather than a fault somebody meets in an editor.
 */
describe("the language service surface", () => {
  /** Every method on `interface LanguageService`, with the parameters it declares. */
  const surface = (): { name: string; args: string }[] => {
    const dts = readFileSync(join(dirname(require.resolve("typescript")), "typescript.d.ts"), "utf8");
    const at = dts.indexOf("interface LanguageService {");
    const body = dts.slice(at, dts.indexOf("\n    }", at));
    return [...body.matchAll(/^\s{8}(\w+)\??\(([^)]*)\)/gm)].map((one) => ({
      name: one[1],
      args: one[2].replace(/\s+/g, " ").trim(),
    }));
  };

  /** Whether an answer or an argument is an offset into a file, and so has to be the author's. */
  const positional = (one: { name: string; args: string }) =>
    /position|start|end|span|offset|range/i.test(one.args) ||
    /Span|Edit|Location|Definition|Rename|Range/.test(one.name);

  /**
   * The ones that need no proxy, each with why. A name here is a claim, and every claim below was
   * measured rather than reasoned about.
   */
  const ANSWERED_WITHOUT_A_PROXY: Record<string, string> = {
    // Reachable only with an action `getApplicableRefactors` handed out, and that answers `[]` for
    // an overlaid file — measured: `Debug Failure. Unrecognized action name`.
    getEditsForRefactor: "no refactor is ever offered for an overlaid file",
    getMoveToRefactoringFileSuggestions: "same — it is part of a refactor that is never offered",
    // Reachable only with an entry `getCompletionsAtPosition` handed out, which is proxied, and both
    // take the position back through the same mapping.
    getCompletionEntryDetails: "proxied where the entries come from",
    getCompletionEntrySymbol: "proxied where the entries come from",
    // Not offsets into a file: a paste's ranges are the SOURCE document's.
    preparePasteEditsForFile: "its ranges are the copied document's, not this file's",
  };

  test("every method carrying a position or an edit is proxied, or listed with its reason", () => {
    const plugin = readFileSync(join(PACKAGE, "src", "adapters", "plugin.ts"), "utf8");
    const proxied = new Set([...plugin.matchAll(/proxy\.(\w+)\s*=/g)].map((one) => one[1]));

    const unanswered = surface()
      .filter(positional)
      .map((one) => one.name)
      .filter((name) => !proxied.has(name) && ANSWERED_WITHOUT_A_PROXY[name] === undefined);

    expect(unanswered).toEqual([]);
  });

  /** And the list itself cannot rot into naming methods that no longer exist. */
  test("every reason names a method the language service still has", () => {
    const names = new Set(surface().map((one) => one.name));

    expect(Object.keys(ANSWERED_WITHOUT_A_PROXY).filter((name) => !names.has(name))).toEqual([]);
  });
});

/**
 * The three that were measured WRITING into the author's file, and the one that pointed into text
 * nobody wrote.
 *
 * Review 4 refused `findRenameLocations` because "a rename that is offered and wrong is the file
 * gone". These are the same thing through doors left open, and the first of them fires from renaming
 * an unrelated file.
 */
describe("what an editor would have written", () => {
  const WITH_IMPORT = `import { tone } from "./theme";
const a = <div className={@@(
  color: $(tone);
)}>hello</div>;
`;

  /**
   * **Renaming any file rewrote this one at an offset nobody wrote.** TypeScript computes
   * import-path edits for every file in a project when one is renamed. Measured on a 103-character
   * file: an edit at offset 565, which is inside the preamble this plugin writes.
   */
  test("renaming another file does not edit a file holding a block", () => {
    const { service } = editor(WITH_IMPORT);
    const theme = join(dirname(FILE), "theme.ts");

    const edits = service.getEditsForFileRename(theme, join(dirname(FILE), "colours.ts"), {}, {});

    expect(edits.filter((one) => one.fileName === FILE)).toEqual([]);
  });

  /**
   * **Cmd+/ commented the wrong line.** Measured on a block's second line: the edit inserted `//` at
   * offset 0 — it had found the start of the line holding that offset in the VIRTUAL text, which is
   * the preamble's first line, which is offset 0 in both files and line one in the author's.
   */
  test.each(["toggleLineComment", "toggleMultilineComment", "commentSelection", "uncommentSelection"] as const)(
    "%s writes nothing into a file holding a block",
    (which) => {
      const source = `const a = <div className={@@(
  color: red;
)}>hello</div>;
`;
      const { service } = editor(source);
      const line = { pos: source.indexOf("color"), end: source.indexOf("red;") + 4 };

      expect(service[which](FILE, line)).toEqual([]);
    },
  );

  /**
   * **Typing `/**` offered a JSDoc for a function the author has never seen** — the template was
   * built from this plugin's own `__block(declarations: …)` declaration, which is what sits at the
   * top of the virtual text.
   */
  test("a doc comment template is not offered from the scaffolding", () => {
    const { service } = editor(WITH_IMPORT);

    expect(service.getDocCommentTemplateAtPosition(FILE, 0)).toBeUndefined();
  });

  /**
   * `findReferences` is what the "Find All References" PANEL calls — the other API for the question
   * `getReferencesAtPosition` answers, and only one of the two was proxied. Measured on a
   * 106-character file: a reference at offset 583.
   */
  test("find-all-references points inside the author's file", () => {
    const source = `const tone = "red";
const a = <div className={@@(
  color: $(tone);
)}>x</div>;
`;
    const { service } = editor(source);

    const found = service.findReferences(FILE, source.indexOf("tone"));

    expect(found?.length).toBeGreaterThan(0);
    for (const one of found ?? []) {
      for (const reference of one.references) {
        expect(reference.textSpan.start + reference.textSpan.length).toBeLessThanOrEqual(source.length);
        expect(source.slice(reference.textSpan.start, reference.textSpan.start + reference.textSpan.length)).toBe(
          "tone",
        );
      }
    }
  });

  /**
   * Every span an editor DRAWS is inside the file the author has open.
   *
   * The claim, rather than an outcome, because the outcome differs per method and the thing that
   * must hold is the same for all of them: a span past the end of the author's text is a box drawn
   * over nothing, and a span inside it that covers the wrong characters is a box drawn over the
   * wrong thing. Both were what the virtual offsets gave.
   */
  test.each([
    ["getNameOrDottedNameSpan", (one: ts.LanguageService, at: number) => one.getNameOrDottedNameSpan(FILE, at, at + 4)],
    [
      "getSpanOfEnclosingComment",
      (one: ts.LanguageService, at: number) => one.getSpanOfEnclosingComment(FILE, at, false),
    ],
    [
      "getBreakpointStatementAtPosition",
      (one: ts.LanguageService, at: number) => one.getBreakpointStatementAtPosition(FILE, at),
    ],
  ])("%s answers inside the author's file", (_what, run) => {
    const source = `const tone = "red";\nconst a = <div className={@@(\n  color: $(tone);\n)}>x</div>;\n`;
    const { service } = editor(source);

    const span = run(service, source.indexOf("tone"));
    if (span === undefined) return;
    expect(span.start + span.length).toBeLessThanOrEqual(source.length);
  });

  /** Brace matching, which answers with a PAIR and had to keep both halves or neither. */
  test("brace matching answers with braces the author wrote", () => {
    const source = `const a = { k: 1 };\nconst b = <div className={@@( color: red; )}>x</div>;\n`;
    const { service } = editor(source);

    for (const span of service.getBraceMatchingAtPosition(FILE, source.indexOf("{"))) {
      expect(span.start + span.length).toBeLessThanOrEqual(source.length);
      expect(["{", "}"]).toContain(source.slice(span.start, span.start + span.length));
    }
  });

  /**
   * The two that answer with a number and a boolean: nothing to map on the way back, and the
   * position going in still has to be the author's.
   */
  test("indentation and brace completion take the author's own position", () => {
    const source = `const a = <div className={@@(\n  color: red;\n)}>x</div>;\nconst b = {\n`;
    const { service } = editor(source);
    const at = source.length - 1;

    // `NaN` is what TypeScript answers for a position it cannot indent, and it is the real service's
    // answer rather than this plugin's — asserted as "a number came back", which is the claim here.
    expect(typeof service.getIndentationAtPosition(FILE, at, {})).toBe("number");
    expect(typeof service.isValidBraceCompletionAtPosition(FILE, at, 123)).toBe("boolean");
  });

  /** A caret this cannot place answers nothing, rather than answering about the scaffolding. */
  test("a caret with no home in the author's file answers nothing", () => {
    const source = `const a = <div className={@@( color: red; )}>x</div>;\n`;
    const { service } = editor(source);
    const past = source.length + 200;

    expect(service.getBreakpointStatementAtPosition(FILE, past)).toBeUndefined();
    expect(service.getNameOrDottedNameSpan(FILE, past, past + 2)).toBeUndefined();
    expect(service.getBraceMatchingAtPosition(FILE, past)).toEqual([]);
    expect(service.findReferences(FILE, past)).toBeUndefined();
    expect(service.getIndentationAtPosition(FILE, past, {})).toBe(0);
    expect(service.isValidBraceCompletionAtPosition(FILE, past, 123)).toBe(false);
  });

  /** Pasting into a file holding a block writes nothing, the same as every other edit. */
  test("a paste into a file holding a block is not offered", () => {
    const source = `const a = <div className={@@( color: red; )}>x</div>;\n`;
    const { service } = editor(source);

    expect(
      service.getPasteEdits(
        {
          targetFile: FILE,
          pastedText: ["const b = 1;"],
          pasteLocations: [{ pos: 0, end: 0 }],
          copiedFrom: undefined,
          preferences: {},
        },
        {},
      ).edits,
    ).toEqual([]);
  });

  /** And a breakpoint lands on a statement the author wrote, rather than one this package did. */
  test("a breakpoint span is inside the author's file", () => {
    const source = `const tone = "red";
const a = <div className={@@(
  color: $(tone);
)}>x</div>;
`;
    const { service } = editor(source);

    const span = service.getBreakpointStatementAtPosition(FILE, source.indexOf("tone"));

    expect(span).toBeDefined();
    expect((span?.start ?? 0) + (span?.length ?? 0)).toBeLessThanOrEqual(source.length);
  });
});

describe("every other answer that carries a position", () => {
  const CODE = `const before = 1;
const a = <div className={@@( display: flex; )}>x</div>;
const after = before;
export default [a, after];
`;

  /** What a span really covers in the AUTHOR's file — the only thing an editor can draw. */
  const text = (source: string, span: ts.TextSpan) => source.slice(span.start, span.start + span.length);

  test("folding covers real text", () => {
    const { service, source } = editor(CODE);
    const spans = service.getOutliningSpans(FILE);

    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) expect(text(source, span.textSpan).trim()).not.toBe("");
  });

  test("the outline names what the author wrote, and nothing this package wrote", () => {
    const { service, source } = editor(CODE);
    const items = service.getNavigationTree(FILE).childItems ?? [];

    expect(items.map((item) => item.text)).not.toContain("__block");
    for (const item of items) expect(text(source, item.spans[0]).trim()).not.toBe("");
  });

  test("go-to-definition lands on the declaration", () => {
    const { service, source } = editor(CODE);
    const use = source.indexOf("before", source.indexOf("after"));

    const found = service.getDefinitionAtPosition(FILE, use) ?? [];
    expect(found.map((one) => text(source, one.textSpan))).toEqual(["before"]);
  });

  test("highlighting a name highlights the name, not half the file", () => {
    const { service, source } = editor(CODE);
    const use = source.indexOf("before", source.indexOf("after"));

    const spans = service.getDocumentHighlights(FILE, use, [FILE])?.[0]?.highlightSpans ?? [];
    expect(spans.map((span) => text(source, span.textSpan))).toEqual(["before", "before"]);
  });

  /**
   * The dangerous half, and the one place refusing beats answering: an edit is computed against the
   * virtual text, so applying one to the author's file writes scaffolding into it at an offset that
   * is wrong anyway. `ramonda-css format` is what formats these files.
   */
  test("an edit is refused rather than applied to the wrong text", () => {
    const { service } = editor(CODE);

    expect(service.getFormattingEditsForDocument(FILE, {})).toEqual([]);
    expect(service.getCodeFixesAtPosition(FILE, 0, 5, [2304], {}, {})).toEqual([]);
  });
  /** A caret the block swallowed — inside the scaffolding — answers nothing rather than guessing. */
  test("a position with no home answers nothing", () => {
    const { service, source } = editor(CODE);
    const past = source.length + 50;

    expect(service.getDefinitionAtPosition(FILE, past)).toBeUndefined();
    expect(service.getTypeDefinitionAtPosition(FILE, past)).toBeUndefined();
    expect(service.getImplementationAtPosition(FILE, past)).toBeUndefined();
    expect(service.getReferencesAtPosition(FILE, past)).toBeUndefined();
    expect(service.getDefinitionAndBoundSpan(FILE, past)).toBeUndefined();
    expect(service.getDocumentHighlights(FILE, past, [FILE])).toBeUndefined();
    expect(service.getSignatureHelpItems(FILE, past, undefined)).toBeUndefined();
  });

  /**
   * A position the mapping reaches but TypeScript has nothing to say about — a blank line. Each of
   * these has to hand back the service's own silence rather than invent an answer out of a span it
   * never got.
   */
  test("a position with nothing to say answers nothing", () => {
    const { service, source } = editor(CODE);
    const blank = source.indexOf("\n") + 1;

    expect(service.getDefinitionAndBoundSpan(FILE, blank)).toBeUndefined();
    expect(service.getDocumentHighlights(FILE, blank, [FILE])).toBeUndefined();
    expect(service.getSignatureHelpItems(FILE, blank, undefined)).toBeUndefined();
  });

  /**
   * A binding a block reads through `$( … )` is one of its references. The block holds the site's
   * generated NAME, so the virtual file read nothing of the binding there until it wrote the author's
   * own expression beside the declaration — and a reference list missed the use.
   */
  test("a reference list includes a `$( … )` that names the site", () => {
    const SPINS = `const spin = @@keyframes(\n  to { transform: rotate(360deg); }\n);\nexport const mark = @@(\n  animation: $(spin) 900ms linear infinite;\n);\n`;
    const { service, source } = editor(SPINS);
    const declared = source.indexOf("spin");
    const used = source.indexOf("$(spin)") + 2;

    const found = (service.getReferencesAtPosition(FILE, declared) ?? []).map((one) => one.textSpan.start);
    expect(found).toContain(declared);
    expect(found).toContain(used);
  });

  test("a reference list, a bound span and the flat outline all land on the author's text", () => {
    const { service, source } = editor(CODE);
    const use = source.indexOf("before", source.indexOf("after"));

    expect((service.getReferencesAtPosition(FILE, use) ?? []).map((one) => text(source, one.textSpan))).toEqual([
      "before",
      "before",
    ]);

    const bound = service.getDefinitionAndBoundSpan(FILE, use);
    expect(text(source, bound?.textSpan ?? { start: 0, length: 0 })).toBe("before");
    expect((bound?.definitions ?? []).map((one) => text(source, one.textSpan))).toEqual(["before"]);

    for (const item of service.getNavigationBarItems(FILE)) {
      expect(item.text).not.toBe("__block");
      expect(text(source, item.spans[0]).trim()).not.toBe("");
    }
  });

  test("a type and an implementation are found where they are written", () => {
    const marked = `interface Shape { n: number }\nconst s: Shape = { n: 1 };\nconst a = <div className={@@( display: flex; )}>x</div>;\nexport default [s, a];\n`;
    const { service, source } = editor(marked);
    const use = source.indexOf("s", source.indexOf("export default"));

    expect((service.getTypeDefinitionAtPosition(FILE, use) ?? []).map((one) => text(source, one.textSpan))).toEqual([
      "Shape",
    ]);
    expect(service.getImplementationAtPosition(FILE, use)).toBeDefined();
  });

  test("signature help points at the call being written", () => {
    const marked = `function f(n: number) { return n; }\nconst a = <div className={@@( display: flex; )}>x</div>;\nconst b = f(1);\nexport default [a, b];\n`;
    const { service, source } = editor(marked);
    const inside = source.indexOf("f(1)") + 2;

    const help = service.getSignatureHelpItems(FILE, inside, undefined);
    expect(text(source, help?.applicableSpan ?? { start: 0, length: 0 })).toBe("1");
  });

  /**
   * **The twelve that are answered with NOTHING, and the one predicate all of them hang on.**
   *
   * Each is written `overlaid(fileName) ? [] : service.…(…)`: on a file holding a block they return
   * the empty answer on purpose, because their spans are computed against the virtual copy and a
   * span that is too long DELETES CODE — the note on the completion proxy measured that. On any
   * other file they must delegate, and that is `overlaid` being false.
   *
   * So a single wrong predicate takes all twelve at once, and until this they were named by no test
   * at all. They are not obscure: this is Cmd-/, inlay hints, the JSX tag an editor closes for you,
   * and the colours. Every project a person opens with this extension installed goes through them.
   *
   * Both halves are asserted, because only one of them is safe to get wrong in silence.
   */
  const PLAIN = `const before = 1;\nconst after = before;\nexport default after;\n`;
  const COMMENTED = `// const before = 1;\nconst after = 2;\nexport default after;\n`;
  const NOTED = `/* a note */\nconst after = 2;\nexport default after;\n`;
  const TAGS = `const a = <div>x</div>;\nexport default a;\n`;
  /** `getJsxClosingTagAtPosition` answers while a tag is being TYPED — so the tag is unclosed. */
  const TYPING = `const a = <div>\n`;

  type Ask = (service: ts.LanguageService, source: string) => unknown;

  test.each<[string, Ask, string]>([
    ["commentSelection", (s, t) => s.commentSelection(FILE, { pos: 0, end: t.indexOf("\n") }), PLAIN],
    ["uncommentSelection", (s, t) => s.uncommentSelection(FILE, { pos: 0, end: t.indexOf("\n") }), COMMENTED],
    ["toggleLineComment", (s, t) => s.toggleLineComment(FILE, { pos: 0, end: t.indexOf("\n") }), PLAIN],
    ["toggleMultilineComment", (s, t) => s.toggleMultilineComment(FILE, { pos: 0, end: t.indexOf("\n") }), PLAIN],
    [
      "provideInlayHints",
      (s, t) => s.provideInlayHints(FILE, { start: 0, length: t.length }, { includeInlayVariableTypeHints: true }),
      PLAIN,
    ],
    ["getJsxClosingTagAtPosition", (s, t) => s.getJsxClosingTagAtPosition(FILE, t.indexOf("<div>") + 5), TYPING],
    ["getLinkedEditingRangeAtPosition", (s, t) => s.getLinkedEditingRangeAtPosition(FILE, t.indexOf("div") + 1), TAGS],
    ["getSpanOfEnclosingComment", (s, t) => s.getSpanOfEnclosingComment(FILE, t.indexOf("note"), false), NOTED],
    [
      "getSyntacticClassifications",
      (s, t) => s.getSyntacticClassifications(FILE, { start: 0, length: t.length }),
      PLAIN,
    ],
    [
      "getSemanticClassifications",
      (s, t) =>
        s.getSemanticClassifications(
          FILE,
          { start: 0, length: t.length },
          ts.SemanticClassificationFormat.TwentyTwenty,
        ),
      PLAIN,
    ],
    [
      "getEncodedSyntacticClassifications",
      (s, t) => s.getEncodedSyntacticClassifications(FILE, { start: 0, length: t.length }),
      PLAIN,
    ],
  ])("%s falls through on a file with no block", (_name, ask, fixture) => {
    const { service, plain, source } = editor(fixture);

    // The plain answer must SAY something, or the comparison passes on two empty lists and this
    // test could not fail — measured, six of these did exactly that on a file with nothing in it.
    expect(ask(plain, source)).toBeDefined();
    expect(ask(plain, source)).not.toEqual([]);
    expect(ask(service, source)).toEqual(ask(plain, source));
  });

  /**
   * And the other half: on a file that HOLDS a block the same proxies answer with nothing. A span
   * from the virtual copy applied to the author's text is not a worse answer, it is a destructive
   * one — which is why the empty answer is the deliberate one.
   */
  test.each<[string, Ask]>([
    ["commentSelection", (s, t) => s.commentSelection(FILE, { pos: 0, end: t.indexOf("\n") })],
    ["toggleLineComment", (s, t) => s.toggleLineComment(FILE, { pos: 0, end: t.indexOf("\n") })],
    ["provideInlayHints", (s, t) => s.provideInlayHints(FILE, { start: 0, length: t.length }, {})],
    ["getSyntacticClassifications", (s, t) => s.getSyntacticClassifications(FILE, { start: 0, length: t.length })],
  ])("%s answers with nothing on a file that holds one", (_name, ask) => {
    const { service, source } = editor(`const a = <div className={@@( display: flex; )}>x</div>;\nexport default a;\n`);

    expect(ask(service, source)).toEqual([]);
  });

  /**
   * A file with no block is not ours, and every one of these has to behave as if the plugin were not
   * installed — asserted as sameness, because "it answered something" is what a broken proxy does too.
   */
  test("a file with no block is answered by the real service, for every one of them", () => {
    const plainCode = `function f(n: number) { return n; }\nconst before = 1;\nconst after = before;\nexport default [f(1), after];\n`;
    const { service, plain, source } = editor(plainCode);
    const use = source.indexOf("before", source.indexOf("after"));

    expect(service.getOutliningSpans(FILE)).toEqual(plain.getOutliningSpans(FILE));
    expect(service.getNavigationTree(FILE)).toEqual(plain.getNavigationTree(FILE));
    expect(service.getNavigationBarItems(FILE)).toEqual(plain.getNavigationBarItems(FILE));
    expect(service.getDefinitionAtPosition(FILE, use)).toEqual(plain.getDefinitionAtPosition(FILE, use));
    expect(service.getTypeDefinitionAtPosition(FILE, use)).toEqual(plain.getTypeDefinitionAtPosition(FILE, use));
    expect(service.getImplementationAtPosition(FILE, use)).toEqual(plain.getImplementationAtPosition(FILE, use));
    expect(service.getReferencesAtPosition(FILE, use)).toEqual(plain.getReferencesAtPosition(FILE, use));
    expect(service.getDefinitionAndBoundSpan(FILE, use)).toEqual(plain.getDefinitionAndBoundSpan(FILE, use));
    expect(service.getDocumentHighlights(FILE, use, [FILE])).toEqual(plain.getDocumentHighlights(FILE, use, [FILE]));
    expect(service.getSignatureHelpItems(FILE, source.indexOf("f(1)") + 2, undefined)).toEqual(
      plain.getSignatureHelpItems(FILE, source.indexOf("f(1)") + 2, undefined),
    );
    expect(service.getFormattingEditsForDocument(FILE, {})).toEqual(plain.getFormattingEditsForDocument(FILE, {}));
    expect(service.getFormattingEditsForRange(FILE, 0, 5, {})).toEqual(
      plain.getFormattingEditsForRange(FILE, 0, 5, {}),
    );
    expect(service.getFormattingEditsAfterKeystroke(FILE, 5, ";", {})).toEqual(
      plain.getFormattingEditsAfterKeystroke(FILE, 5, ";", {}),
    );
    expect(service.getCodeFixesAtPosition(FILE, 0, 5, [2304], {}, {})).toEqual(
      plain.getCodeFixesAtPosition(FILE, 0, 5, [2304], {}, {}),
    );
    expect(service.getApplicableRefactors(FILE, 5, {})).toEqual(plain.getApplicableRefactors(FILE, 5, {}));
    expect(service.getEncodedSemanticClassifications(FILE, { start: 0, length: source.length })).toEqual(
      plain.getEncodedSemanticClassifications(FILE, { start: 0, length: source.length }),
    );
  });

  test("and the rest of the edits are refused for a file that holds one", () => {
    const { service } = editor(CODE);

    expect(service.getFormattingEditsForRange(FILE, 0, 5, {})).toEqual([]);
    expect(service.getFormattingEditsAfterKeystroke(FILE, 5, ";", {})).toEqual([]);
    expect(service.getApplicableRefactors(FILE, 5, {})).toEqual([]);
  });
});

/**
 * A block written as a bare JSX attribute, in the editor.
 *
 * ## What this used to be
 *
 * It was `a block an editor cannot colour`, and it was a SUGGESTION on purpose. An editor stops
 * consulting syntax injections the moment it enters a tag's attribute list, so a bare
 * `css=@@( … )` was coloured only as the FIRST attribute on the tag name's own line — and the note
 * here said that stopping a build over a grammar nobody can see would be the wrong weight by a mile.
 *
 * That was right, and it stopped being true. The spelling is not compiled any more: a block is a
 * TypeScript value, and a bare attribute is the one spelling that is not one. So the weight is the
 * same question every other rule answers — will this build? — and a suggestion under something that
 * does not compile is the editor promising a page the build will not give.
 *
 * What survives from the old shape is the POSITION: the squiggle is on the attribute name, because
 * that is the part that has to change and it is where the braces go.
 */
describe("a block written as a bare JSX attribute", () => {
  const errors = (marked: string) =>
    editor(marked)
      .service.getSemanticDiagnostics(FILE)
      .filter((diagnostic) =>
        ts.flattenDiagnosticMessageText(diagnostic.messageText, " ").includes("block-as-a-jsx-attribute"),
      );

  test.each([
    ["the first attribute, which used to be the allowed one", `const a = <div css=@@( display: flex; )>y</div>;\n`],
    ["not the first attribute", `const a = <div className="lead" css=@@( display: flex; )>y</div>;\n`],
    ["on the line below the tag name", `const a = (\n  <div\n    css=@@( display: flex; )\n  >y</div>\n);\n`],
    ["under a name that is not `css`", `const a = <div sx=@@( display: flex; )>y</div>;\n`],
  ])("%s is refused, and pointed at the braced spelling", (_what, source) => {
    const [only, ...rest] = errors(source);

    expect(rest).toEqual([]);
    expect(only.category).toBe(ts.DiagnosticCategory.Error);
    expect(ts.flattenDiagnosticMessageText(only.messageText, " ")).toContain("={@@( … )}");
    // On the name, which is the part to change.
    const name = source.slice(only.start ?? 0, (only.start ?? 0) + (only.length ?? 0));
    expect(source).toContain(`${name}=@@(`);
  });

  test.each([
    ["a braced attribute", `const a = <div id="lead" className={@@( display: flex; )}>y</div>;\n`],
    ["a braced first attribute", `const a = <div className={@@( display: flex; )}>y</div>;\n`],
    ["a value outside JSX", `const panel = @@( display: flex; );\nexport default panel;\n`],
  ])("%s says nothing", (_what, source) => {
    expect(errors(source)).toEqual([]);
  });

  /** The message has to carry the fix, because the reader's next move is to rewrite the line. */
  test("the message says what a block IS, not only what to type", () => {
    const [only] = errors(`const a = <div css=@@( display: flex; )>y</div>;\n`);
    const text = ts.flattenDiagnosticMessageText(only.messageText, " ");

    expect(text).toContain("TypeScript value");
    expect(text).toContain("not a JSX attribute");
  });
});

/**
 * Completion inside a NAMED block, where the vocabulary is not the properties.
 *
 * The virtual file types each named body against its own surface, and completion comes from the same
 * types — so this asks whether that reaches the editor, not whether the type is right. What would be
 * wrong is subtle and unhelpful rather than broken: 551 property names offered where thirteen
 * descriptors belong, and `src` — the one descriptor a `@font-face` cannot do without — missing from
 * the list.
 */
describe("completion inside a named block", () => {
  test("a font face offers its descriptors", () => {
    const offered = names(`const brand = @@font-face(\n  fo${CARET}\n);\n`);

    expect(offered).toContain("src");
    expect(offered).toContain("font-family");
    expect(offered).toContain("font-display");
  });

  test("and not the properties, which are a different vocabulary", () => {
    const offered = names(`const brand = @@font-face(\n  fo${CARET}\n);\n`);

    expect(offered).not.toContain("display");
    expect(offered).not.toContain("padding");
  });

  /**
   * What an editor would actually WRITE, which is the name when there is no `insertText` beside it.
   *
   * A name that cannot be an identifier is a quoted key in the virtual file, and against a plain
   * interface TypeScript offers it with the quotes still on. Measured: accepting `"font-family"` put
   * those quotes into the author's CSS, where they are a parse error — and an ordinary block never
   * showed it, because its shape carries index signatures and TypeScript answers those bare.
   */
  test("and what it offers is spelled as CSS spells it, with no quotes to accept", () => {
    const { service, caret } = editor(`const brand = @@font-face(\n  fo${CARET}\n);\n`);
    const entries = service.getCompletionsAtPosition(FILE, caret, undefined)?.entries ?? [];
    const family = entries.find((entry) => entry.name.includes("font-family"));

    expect(family?.name).toBe("font-family");
    expect(family?.insertText ?? family?.name).toBe("font-family");
  });

  test("a registered property offers the three it takes", () => {
    const offered = names(`const angle = @@property(\n  ${CARET}\n);\n`);

    expect(offered).toEqual(expect.arrayContaining(["syntax", "inherits", "initial-value"]));
  });

  test("and a frame's contents are ordinary properties again", () => {
    const offered = names(`const slide = @@keyframes(\n  from { op${CARET} }\n);\n`);

    expect(offered).toContain("opacity");
  });
});

/**
 * Completion in a VALUE, for the properties TypeScript cannot help with.
 *
 * 123 properties have a closed grammar and get a real union, so TypeScript offers their values and
 * offers them better — with `!important` and `var()` beside them. **The other 428 are
 * `string | number`, and measured, we offered NOTHING there**: typing `transform: n` gave zero
 * entries, so the editor fell back to its own word list and suggested `nav`, `noframes`, `noscript`
 * — HTML tag names, in a CSS value.
 *
 * The list to offer already exists and is the one the CHECKER reads: `KEYWORDS` holds the bare words
 * each property's grammar reaches, for exactly the properties whose values the types do not cover.
 * So the same table that reports `display: flexx` is what suggests `flex` — one answer, asked twice,
 * which is the arrangement this package keeps having to repair when it is two.
 */
describe("completion in a value", () => {
  test("an open grammar offers the words its own property accepts", () => {
    const offered = names(`const a = <div className={@@( transform: n${CARET} )}>x</div>;\n`);

    expect(offered).toContain("none");
  });

  test("and a longer list is offered whole, not filtered by us", () => {
    const offered = names(`const a = <div className={@@( overflow: ${CARET} )}>x</div>;\n`);

    expect(offered).toEqual(expect.arrayContaining(["auto", "clip", "hidden", "scroll", "visible"]));
  });

  test("the CSS-wide keywords are there too, because every property takes them", () => {
    const offered = names(`const a = <div className={@@( transform: ${CARET} )}>x</div>;\n`);

    expect(offered).toEqual(expect.arrayContaining(["inherit", "initial", "unset", "revert", "revert-layer"]));
  });

  test("a property whose value is a property NAME offers those", () => {
    const offered = names(`const a = <div className={@@( transition: b${CARET} )}>x</div>;\n`);

    expect(offered).toContain("background");
  });

  /** A closed grammar is the types' to answer, and theirs is better — `var()` and `!important` too. */
  test("a closed grammar is left to TypeScript", () => {
    const offered = names(`const a = <div className={@@( position: st${CARET} )}>x</div>;\n`);

    expect(offered).toContain("static");
    expect(offered).toContain("static !important");
  });

  /**
   * A grammar that admits a free identifier still reaches keywords, and those are worth offering —
   * which is the difference between SUGGESTING and reporting. `KEYWORDS` holds only closed grammars
   * because an unknown word there cannot be called wrong; `VALUE_WORDS` holds every property that
   * reaches a word at all, because `cursor: pointer` is the answer either way.
   *
   * What nothing can suggest is the author's own name — and nothing does: `sl` for a keyframes name
   * gets `none` and the CSS-wide keywords, not a guess.
   */
  test("a grammar with a free identifier still offers the words it does have", () => {
    expect(names(`const a = <div className={@@( animation-name: n${CARET} )}>x</div>;\n`)).toContain("none");
    expect(names(`const a = <div className={@@( font-family: s${CARET} )}>x</div>;\n`)).toEqual(
      expect.arrayContaining(["serif", "sans-serif", "monospace"]),
    );
    expect(names(`const a = <div className={@@( cursor: p${CARET} )}>x</div>;\n`)).toContain("pointer");
  });

  test("a hole is TypeScript, and keeps being TypeScript", () => {
    const offered = names(`const accent = "red";\nconst a = <div className={@@( color: $(acc${CARET}); )}>x</div>;\n`);

    expect(offered).toContain("accent");
    expect(offered).not.toContain("inherit");
  });

  test("a property NAME still offers property names", () => {
    const offered = names(`const a = <div className={@@( disp${CARET} )}>x</div>;\n`);

    expect(offered).toContain("display");
  });

  test("a value inside a nested rule is a value too", () => {
    const offered = names(`const a = <div className={@@( &:hover { transform: n${CARET} } )}>x</div>;\n`);

    expect(offered).toContain("none");
  });
});

/**
 * The shapes a person actually typed, from a real editor.
 *
 * Reported with a screenshot: `align-items: c` offered `canvas`, `cap`, `caption`, `cc:ie`, `code`,
 * `col` — Emmet's HTML abbreviations, which is what fills the gap when a language service offers
 * nothing at all. These are the same carets, asserted.
 */
describe("what a person typed", () => {
  test.each([
    ["align-items: c", "center"],
    ["cursor: p", "pointer"],
    ["transform: n", "none"],
    ["display: fl", "flex"],
    ["overflow: h", "hidden"],
    ["text-transform: u", "uppercase"],
    ["justify-content: sp", "space-between"],
    ["border-left: so", "solid"],
    ["font-weight: b", "bold"],
    ["white-space: now", "nowrap"],
  ])("`%s` offers `%s`", (typed, wanted) => {
    expect(names(`const a = <div className={@@( ${typed}${CARET} )}>x</div>;\n`)).toContain(wanted);
  });

  test("and no HTML abbreviation reaches a CSS value", () => {
    const offered = names(`const a = <div className={@@( align-items: c${CARET} )}>x</div>;\n`);

    for (const junk of ["canvas", "caption", "cite", "code", "col", "cc:ie"]) {
      expect(offered, `${junk} is markup, not a CSS value`).not.toContain(junk);
    }
  });
});

/**
 * A value can be a FUNCTION, and for some properties that is the only useful answer.
 *
 * The checker's word scan drops function names on purpose — a call is not a bare word, so it can
 * never be reported as a wrong one. Completion is the other question again: `transform` reaches
 * exactly one keyword, `none`, while `translate`, `rotate` and `scale` are what an author is
 * reaching for. Measured, they were all missing.
 */
describe("a value that is a function", () => {
  test.each([
    ["transform: tr", "translate()"],
    ["transform: rot", "rotate()"],
    ["filter: bl", "blur()"],
    ["background-image: lin", "linear-gradient()"],
    ["grid-template-columns: rep", "repeat()"],
    ["color: rg", "rgb()"],
    ["width: cl", "clamp()"],
  ])("`%s` offers `%s`", (typed, wanted) => {
    expect(names(`const a = <div className={@@( ${typed}${CARET} )}>x</div>;\n`)).toContain(wanted);
  });

  test("it is inserted without the closing bracket, so the caret lands in the arguments", () => {
    const { service, caret } = editor(`const a = <div className={@@( transform: tr${CARET} )}>x</div>;\n`);
    const entry = service
      .getCompletionsAtPosition(FILE, caret, undefined)
      ?.entries.find((one) => one.name === "translate()");

    expect(entry?.insertText).toBe("translate(");
  });

  /**
   * Asserted as an ORDER rather than as a literal `sortText`, which is what the claim is.
   *
   * It read `"0"` and `"1"` until a vendor prefix earned a digit of its own — `&::` was offering
   * eight `-moz-` and `-ms-` pseudo-elements ahead of `before`. A test that names the encoding
   * fails when the encoding grows, and says nothing about whether the order is right.
   */
  test("and a keyword sorts above a function, because it is the shorter answer", () => {
    const { service, caret } = editor(`const a = <div className={@@( transform: ${CARET} )}>x</div>;\n`);
    const entries = service.getCompletionsAtPosition(FILE, caret, undefined)?.entries ?? [];
    const sortOf = (name: string) => entries.find((one) => one.name === name)?.sortText ?? "";

    expect(sortOf("none")).not.toBe("");
    expect(sortOf("none") < sortOf("rotate()")).toBe(true);
  });

  test("and a vendor-prefixed name sorts below both", () => {
    const { service, caret } = editor(`const a = <div className={@@(\n  &::${CARET}\n)}>x</div>;\n`);
    const entries = service.getCompletionsAtPosition(FILE, caret, undefined)?.entries ?? [];
    const sortOf = (name: string) => entries.find((one) => one.name === name)?.sortText ?? "";

    expect(sortOf("before") < sortOf("-moz-progress-bar")).toBe(true);
  });

  test("`var()` is offered everywhere, because every property takes it", () => {
    expect(names(`const a = <div className={@@( transform: v${CARET} )}>x</div>;\n`)).toContain("var()");
    expect(names(`const a = <div className={@@( cursor: v${CARET} )}>x</div>;\n`)).toContain("var()");
  });
});
