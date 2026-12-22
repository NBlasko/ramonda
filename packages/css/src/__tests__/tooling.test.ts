import { describe, expect, test } from "vitest";
import { cpuTime } from "./cpuTime";
import { checkSource } from "../compiler/source";
import { placehold, relaidInside } from "../compiler/tooling";
import { formatText } from "../adapters/tooling";
import prettier from "prettier";
import { transform } from "../compiler/transform";
import prettierPlugin from "../adapters/prettier";

/**
 * What a formatter can be given, and what comes back.
 *
 * ## Why a placeholder rather than a map
 *
 * The linter gets the virtual file and its diagnostics are mapped home, exactly as `tsc`'s are. A
 * formatter cannot work that way: it **rewrites text** rather than reporting positions in it, so
 * there is nothing to map. The block is replaced by something that parses, the file is formatted
 * normally, and the block is put back where the placeholder was.
 *
 * ## And a suppression comment cannot substitute for either
 *
 * `biome-ignore` and `oxlint-disable` are read BY the parser, which has already failed. Measured:
 * biome answers *"Code formatting aborted due to parsing errors"* with the comments in place. That
 * is also what makes the comparison with a CSS-in-a-backtick library misleading — a tagged template
 * is already valid TypeScript, so the tool parses the file, sees a string and looks no further.
 * Here there is no region to ignore, because there is no region at all.
 */

const SOURCE = `export const Card = (props: { id: string }) => {
  const accent = "#10b981";
  return (
    <div className={@@(
      display: flex;
      border-left: $(accent);
    )}>
      <span>{props.id}</span>
    </div>
  );
};
`;

describe("what the formatter is given", () => {
  test("parses, which is the whole requirement", () => {
    const held = placehold(SOURCE);

    expect(held?.text).not.toContain("@(");
    expect(held?.text).toContain("className={");
  });

  test("a file with no block is left entirely alone", () => {
    expect(placehold(`const a = <div>x</div>;\n`)).toBeUndefined();
  });

  test("a decorator is not a block, so that file is left alone too", () => {
    expect(placehold(`class C {\n  @(dec) m() {}\n}\n`)).toBeUndefined();
  });

  test("everything outside the block is untouched, byte for byte", () => {
    const held = placehold(SOURCE);
    const [before] = SOURCE.split("<div className={@@(");

    expect(held?.text.startsWith(before)).toBe(true);
    expect(held?.text.endsWith("</div>\n  );\n};\n")).toBe(true);
  });
});

describe("what comes back", () => {
  /** A formatter that does something visible, so "unchanged" cannot pass by accident. */
  const reindent = (text: string) => text.replace(/^ {2}/gm, "    ");

  test("the block is put back, and its own text is unchanged", () => {
    const held = placehold(SOURCE);
    const out = held?.restore(reindent(held.text));

    expect(out).toContain("display: flex;");
    expect(out).toContain("border-left: $(accent);");
  });

  test("and the formatter's own work outside the block survives", () => {
    const held = placehold(SOURCE);
    const out = held?.restore(reindent(held.text)) ?? "";

    expect(out).toContain(`    const accent = "#10b981";`);
  });

  /**
   * **The formatter's own indentation is copied, never counted.** A formatter may have chosen tabs,
   * and a block re-laid with spaces inside a tabbed file is a file the formatter will disagree with
   * on the next run — an edit that never settles.
   */
  test("the block takes the indentation the formatter chose, tabs included", () => {
    const held = placehold(SOURCE);
    const tabbed = (held?.text ?? "").replace(/^ +/gm, (spaces) => "\t".repeat(spaces.length / 2));
    const out = held?.restore(tabbed) ?? "";

    const block = out.slice(out.indexOf("<div className={@@("));
    expect(block).toContain("\t\t\tdisplay: flex;");
    expect(block).not.toContain("  display: flex;");
  });

  test("two blocks each go back to their own place", () => {
    const source = `const a = <div className={@@( display: flex; )}>x</div>;\nconst b = <p className={@@( color: red; )}>y</p>;\n`;
    const held = placehold(source);

    expect(held?.restore(held.text)).toBe(source);
  });

  test("a formatter that changed nothing gives the file back exactly", () => {
    const held = placehold(SOURCE);

    expect(held?.restore(held.text)).toBe(SOURCE);
  });

  /**
   * A block that is half written is placeheld too. A formatter is the tool most likely to be run on
   * a file mid-edit — save on keystroke — and refusing there would be refusing whenever it matters.
   */
  test("a block that is not closed yet is still placeheld", () => {
    const held = placehold(`const a = <div css=@@( display: flex;\n`);

    expect(held?.text).not.toContain("@(");
    expect(held?.restore(held.text)).toBe(`const a = <div css=@@( display: flex;\n`);
  });
});

describe("what it steps over", () => {
  test("a block found inside another is not placeheld twice", () => {
    const held = placehold(
      `const a = <div className={@@( color: $( <b className={@@( color: red; )}/> ); )}>x</div>;\n`,
    );

    expect(held?.text.match(/\/\*@ramonda-css:/g)).toHaveLength(1);
  });

  test("a file that already contains the marker gets a different one", () => {
    // It goes into the text the FORMATTER sees, so an author who happened to write it would get
    // somebody else's block back where theirs was.
    const source = `const m = "@ramonda-css:0";\nconst a = <div className={@@( display: flex; )}>x</div>;\n`;
    const held = placehold(source);

    expect(held?.text).toContain(`"@ramonda-css:0"`);
    expect(held?.restore(held.text)).toBe(source);
  });
});

describe("the placeholder itself", () => {
  test("cannot collide with anything the author wrote", () => {
    // It goes into the file the FORMATTER sees, so an author who happened to write the same text
    // would get somebody else's block back. The name is built from what the file does not contain.
    const source = `const marker = "__ramondaCss0";\nconst a = <div className={@@( display: flex; )}>x</div>;\n`;
    const held = placehold(source);

    expect(held?.restore(held.text)).toBe(source);
  });

  test("and is a valid expression, so no rule reports the file for holding it", () => {
    const held = placehold(SOURCE);
    const inside = (held?.text ?? "").match(/className=\{([^}]*)\}/)?.[1] ?? "";

    // A number, not an identifier: an identifier would be an unresolved name and the linter would
    // report the file for something this put there.
    expect(inside).toMatch(/\d/);
  });
});

/**
 * The two spellings that are a value, through the placeholder.
 *
 * The placeholder has to own exactly what the transform owns, and this is where getting it wrong is
 * loudest: a placeholder that swallowed the author's own `}` in `css={@@( … )}` left an extra one
 * behind, and biome refused the file for the very parse error the placeholder exists to avoid —
 * *"Code formatting aborted due to parsing errors"*, on a file that was correct.
 */
describe("a block written as a value", () => {
  test("the braced form leaves the author's braces where they are", () => {
    const held = placehold(`const a = <div id="x" className={@@( display: flex; )}>y</div>;\n`);

    expect(held?.text).toContain(`className={/*`);
    expect(held?.text).toContain(`}>y</div>`);
    expect(held?.text).not.toContain("}}");
  });

  test("and a block outside JSX keeps its own assignment", () => {
    const held = placehold(`const panel = @@( display: flex; );\n`);

    expect(held?.text).toMatch(/^const panel = \/\*@ramonda-css:0\*\/ 0;\n$/);
  });

  test.each([
    ["braced", `const a = <div id="x" className={@@( display: flex; )}>y</div>;\n`],
    ["outside JSX", `const panel = @@(\n  display: flex;\n);\n`],
    ["a bare attribute", `const a = <div className={@@( display: flex; )}>y</div>;\n`],
  ])("%s comes back exactly as it went in", (_what, source) => {
    const held = placehold(source);

    expect(held?.restore(held.text)).toBe(source);
  });
});

/**
 * The CSS inside a block, laid out.
 *
 * ## What changed and why
 *
 * For a long time the answer was "the block's inside is the author's and is not re-laid at all",
 * which was defensible while nothing could parse it. It stopped being defensible once a formatter
 * ran on save: `&:hover { color: red; gap: 8px; }` stayed on one line however long it grew, and a
 * blank line came back with the block's indentation on it — trailing whitespace, which is the one
 * thing every formatter removes.
 *
 * ## The two rules
 *
 * **A one-line block stays one line.** `css={@@( display: flex; )}` is a deliberate shape and breaking
 * it would be the formatter having an opinion about the markup.
 *
 * **A block already written across lines is laid out fully:** one declaration per line, a nested
 * rule's body one step in, and its `}` back out.
 *
 * ## What it must not touch
 *
 * A comment, because the PARSER drops them — measured, a block comment is not in the AST at all — so a
 * layout built from the parse would delete the author's own notes. This works on the text.
 *
 * And anything inside a hole, a string, `url( … )` or a function: a `;` or a `{` in one of those is
 * not structure, and treating it as structure is how a formatter breaks working code.
 */
describe("the CSS inside a block", () => {
  const laid = (source: string) => {
    const held = placehold(source);
    // The formatter is not run: what is asserted is the LAYOUT, which is `restore`'s half.
    return held?.restore(held.text);
  };

  test("a nested rule's body goes to its own line, one step in", () => {
    const out = laid(
      `const a = <div className={@@(\n  color: red;\n  &:hover { color: blue; gap: 8px; }\n)}>x</div>;\n`,
    );

    expect(out).toBe(
      `const a = <div className={@@(\n  color: red;\n  &:hover {\n    color: blue;\n    gap: 8px;\n  }\n)}>x</div>;\n`,
    );
  });

  /**
   * A `match`, which is a THIRD shape beside a declaration and a nested rule — and was laid out as
   * neither. Reported by the user from the playground, where what came back was:
   *
   *     color: match $(this.tone) {quiet => $color.accent.quiet;
   *       loud  => $color.text.primary;};
   *
   * `opensAHole` asks whether the text in front of a `{` is a declaration's head, and `color:` is —
   * so the brace that opens a match body was read as a hole and every arm was swallowed as one run
   * of text nothing was allowed to touch.
   */
  describe("a match", () => {
    test("puts every arm on its own line, lined up on the `=>`", () => {
      const out = laid(
        `const a = <div className={@@(\n  color: match $(this.tone) {quiet => red;\n    loud  => blue;};\n)}>x</div>;\n`,
      );

      expect(out).toBe(
        `const a = <div className={@@(\n  color: match $(this.tone) {\n    quiet => red;\n    loud  => blue;\n  };\n)}>x</div>;\n`,
      );
    });

    test("the `;` that ends the declaration rides the closing brace", () => {
      const out = laid(
        `const a = <div className={@@(\n  color: match $(t) { a => red; };\n  padding: 8px;\n)}>x</div>;\n`,
      );

      expect(out).toContain("\n  };\n  padding: 8px;");
    });

    test("and a match with no `;` after it keeps a bare brace", () => {
      const out = laid(`const a = <div className={@@(\n  color: match $(t) { a => red; }\n)}>x</div>;\n`);

      expect(out).toContain("\n  }\n");
      expect(out).not.toContain("};");
    });

    /** The arms line up on the LONGEST key, which is what makes a lookup table read as one. */
    test("the padding is the longest key's, not a fixed width", () => {
      const out = laid(
        `const a = <div className={@@(\n  color: match $(t) { a => red; secondary => blue; _ => inherit; };\n)}>x</div>;\n`,
      );

      expect(out).toContain("    a         => red;");
      expect(out).toContain("    secondary => blue;");
      expect(out).toContain("    _         => inherit;");
    });

    /** A value holding a `;` inside parens is not the end of an arm. */
    test("a `;` inside a call does not end an arm", () => {
      const out = laid(
        `const a = <div className={@@(\n  background: match $(t) { a => url("a;b.png"); _ => none; };\n)}>x</div>;\n`,
      );

      expect(out).toContain(`    a => url("a;b.png");`);
      expect(out).toContain("    _ => none;");
    });

    /** Laying out what is already laid out changes nothing, or a formatter fights every save. */
    test("running it twice says the same thing", () => {
      const source = `const a = <div className={@@(\n  color: match $(this.tone) {quiet => red;\n    loud  => blue;};\n)}>x</div>;\n`;
      const once = laid(source);

      expect(laid(String(once))).toBe(once);
    });

    /** A one-line block is a deliberate shape, and that is decided above this. */
    test("a match on one line stays on one line", () => {
      const source = `const a = <div className={@@( color: match $(t) { a => red; }; )}>x</div>;\n`;

      expect(laid(source)).toBe(source);
    });
  });

  test("and a rule inside a rule goes two steps in", () => {
    const out = laid(`const a = <div className={@@(\n  &:hover { & .title { color: red; } }\n)}>x</div>;\n`);

    expect(out).toBe(
      `const a = <div className={@@(\n  &:hover {\n    & .title {\n      color: red;\n    }\n  }\n)}>x</div>;\n`,
    );
  });

  test("a blank line is kept and carries no whitespace", () => {
    const out = laid(`const a = <div className={@@(\n  color: red;\n\n\n  gap: 8px;\n)}>x</div>;\n`);

    expect(out).toBe(`const a = <div className={@@(\n  color: red;\n\n  gap: 8px;\n)}>x</div>;\n`);
  });

  test("a one-line block is left alone", () => {
    const source = `const a = <div className={@@( display: flex; )}>x</div>;\n`;

    expect(laid(source)).toBe(source);
  });

  test.each([
    ["a hole", `  color: $(a ? "red" : "blue");`],
    ["a hole holding braces", `  color: $({a: 1}.a);`],
    ["a url with a semicolon", `  background: url("a;b.png");`],
    ["a quoted brace", `  content: "}";`],
    ["a function", `  width: calc(100% - 8px);`],
    // An escaped quote does not end the string, so the `;` and the `}` after it are still text.
    ["an escaped quote holding a semicolon", `  content: "a\\";}b";`],
    ["a backslash before the close", `  content: "a\\\\";`],
    // A quote that is never closed takes the rest of the block, so the layout stops opining and
    // hands back what the author wrote. The compiler is the one that reports it.
    ["an unclosed string", `  content: "a;\n  color: red;`],
  ])("%s is not structure", (_what, declaration) => {
    const out = laid(`const a = <div className={@@(\n${declaration}\n)}>x</div>;\n`);

    expect(out).toBe(`const a = <div className={@@(\n${declaration}\n)}>x</div>;\n`);
  });

  /**
   * Whitespace inside a value, which is the other half of laying one out. `4px     0   ;` is one
   * declaration written loosely, and a formatter that fixed the indentation and left that alone
   * would be doing half the job.
   *
   * Runs are COLLAPSED, never added: removing whitespace is safe and adding it is an opinion —
   * `rgb(1,2,3)` is the author's spacing to keep, not this one's to improve.
   */
  test.each([
    ["a run between values", `  padding: 4px     0;`, `  padding: 4px 0;`],
    ["a run before the semicolon", `  padding: 4px 0   ;`, `  padding: 4px 0;`],
    ["a tab", `  padding:\t4px\t0;`, `  padding: 4px 0;`],
    [
      "a value wrapped over two lines",
      `  transition: color 150ms,\n    background 150ms;`,
      `  transition: color 150ms, background 150ms;`,
    ],
  ])("%s is collapsed", (_what, written, expected) => {
    expect(laid(`const a = <div className={@@(\n${written}\n)}>x</div>;\n`)).toBe(
      `const a = <div className={@@(\n${expected}\n)}>x</div>;\n`,
    );
  });

  test.each([
    ["a string", `  grid-template-areas: "a   a" "b   b";`],
    ["a hole holding an object", `  color: $({a: {b: 1}}.a.b);`],
    ["a hole whose expression ends in a brace", `  color: $({ x[")"] });`],
    ["a comment", `  /* two  spaces */`],
  ])("%s keeps its own spacing", (_what, written) => {
    expect(laid(`const a = <div className={@@(\n${written}\n)}>x</div>;\n`)).toBe(
      `const a = <div className={@@(\n${written}\n)}>x</div>;\n`,
    );
  });

  /**
   * With NO formatter, a hole's own spacing is its expression's and stays.
   *
   * The whitespace between `$(` and `a` is a delimiter's and is closed up, as a call's parens are. What is inside is TypeScript,
   * and nothing here has an opinion about TypeScript — see the block below for who does.
   */
  test("a hole keeps the spacing inside its expression, and loses it at the parens", () => {
    expect(laid(`const a = <div className={@@(\n  color: $( a  ?  "red"  :  "blue" );\n)}>x</div>;\n`)).toBe(
      `const a = <div className={@@(\n  color: $(a  ?  "red"  :  "blue");\n)}>x</div>;\n`,
    );
  });

  /**
   * A hole's expression goes through the PROJECT's formatter, which is the only thing entitled to
   * lay out TypeScript.
   *
   * **Reported by a user**: *"formating unutar rupe ne radi"*, on
   * `color: $(this.toggle ? $color.accent.quiet    : $color.accent.main)`. They were right, and it
   * was the one part of the file that is ordinary TypeScript escaping the formatter entirely —
   * `ramonda-css format` exists precisely so a file carrying blocks is laid out by the project's own
   * tools.
   *
   * The expression is handed over ALONE rather than the file being formatted twice: what reaches
   * biome is `(\n<expression>\n);` and what comes back is the statement, unwrapped. The hole is
   * still stepped over as one unit by the layout above; only its contents are replaced.
   */
  describe("a hole's expression, through the project's formatter", () => {
    /** Stands in for biome: collapses runs of spaces, which is what the user's example needed. */
    const squeeze = (text: string) => text.replace(/ {2,}/g, " ");

    const through = (source: string) => {
      const held = placehold(source, { expression: squeeze });
      return held?.restore(held.text);
    };

    test("the user's own example", () => {
      expect(through(`const a = <div className={@@(\n  color: $(t ? $a.b    : $a.c);\n)}>x</div>;\n`)).toBe(
        `const a = <div className={@@(\n  color: $(t ? $a.b : $a.c);\n)}>x</div>;\n`,
      );
    });

    test("and the parens are still closed up, which was already right", () => {
      expect(through(`const a = <div className={@@(\n  color: $(  t ? $a.b    : $a.c  );\n)}>x</div>;\n`)).toBe(
        `const a = <div className={@@(\n  color: $(t ? $a.b : $a.c);\n)}>x</div>;\n`,
      );
    });

    test("a hole beside text keeps the text exactly", () => {
      expect(through(`const a = <div className={@@(\n  padding-left: $(this.gap   +   2)px;\n)}>x</div>;\n`)).toBe(
        `const a = <div className={@@(\n  padding-left: $(this.gap + 2)px;\n)}>x</div>;\n`,
      );
    });

    /**
     * A formatter that would BREAK THE LINE is declined, and the author's own text is kept.
     *
     * The layout above puts one declaration on a line and steps over a hole whole; a hole holding a
     * newline would be spliced into the middle of a line and the result would not be the author's
     * code. So a multi-line answer means this expression is not one this can lay out.
     */
    test("a result that spans lines is declined, and the author's text stays", () => {
      const across = () => "a\n  ? b\n  : c";
      const source = `const a = <div className={@@(\n  color: $(t ?   b :   c);\n)}>x</div>;\n`;

      expect(placehold(source, { expression: across })?.restore(placehold(source, { expression: across })!.text)).toBe(
        source,
      );
    });

    /** A formatter that throws is a broken setup, not a reason to lose the author's expression. */
    test("a formatter that throws leaves the hole alone", () => {
      const throws = () => {
        throw new Error("no");
      };
      const source = `const a = <div className={@@(\n  color: $(t ?   b :   c);\n)}>x</div>;\n`;

      expect(placehold(source, { expression: throws })?.restore(placehold(source, { expression: throws })!.text)).toBe(
        source,
      );
    });

    test("an expression that begins or ends with a brace keeps its spaces, as it did", () => {
      const source = `const a = <div className={@@(\n  color: $({ x[")"] });\n)}>x</div>;\n`;

      expect(through(source)).toBe(source);
    });
  });

  /**
   * A comment survives — the parser drops them, so a layout built from the parse would delete the
   * author's notes — and it survives WHERE IT WAS. Measured before this was fixed: a block comment on
   * its own line came back glued to the declaration below it, which is the one thing a note above a
   * declaration must not become.
   */
  test.each([
    [
      "on its own line, stays on its own line",
      `const a = <div className={@@(\n  /* why */\n  color: red;\n)}>x</div>;\n`,
      `const a = <div className={@@(\n  /* why */\n  color: red;\n)}>x</div>;\n`,
    ],
    [
      "at the end of a declaration, stays there",
      `const a = <div className={@@(\n  color: red; /* the brand */\n)}>x</div>;\n`,
      `const a = <div className={@@(\n  color: red; /* the brand */\n)}>x</div>;\n`,
    ],
    [
      "above a nested rule, stays above it",
      `const a = <div className={@@(\n  /* why */\n  &:hover { color: red; }\n)}>x</div>;\n`,
      `const a = <div className={@@(\n  /* why */\n  &:hover {\n    color: red;\n  }\n)}>x</div>;\n`,
    ],
    [
      "inside a nested rule, one step in",
      `const a = <div className={@@(\n  &:hover {\n    /* why */\n    color: red;\n  }\n)}>x</div>;\n`,
      `const a = <div className={@@(\n  &:hover {\n    /* why */\n    color: red;\n  }\n)}>x</div>;\n`,
    ],
  ])("a comment %s", (_what, written, expected) => {
    expect(laid(written)).toBe(expected);
  });

  /** The property nobody notices until it is missing: running it twice changes nothing. */
  test("laying out what is already laid out changes nothing", () => {
    const once = laid(`const a = <div className={@@(\n  &:hover { color: red; }\n)}>x</div>;\n`) as string;

    expect(laid(once)).toBe(once);
  });
});

/**
 * A named site — `@@keyframes( … )` and its two siblings — through the same machinery.
 *
 * The opening is longer than `@@(` and that is the whole of what could go wrong here: everything
 * downstream is told where the block's TEXT starts, and an opening measured as a fixed width lands
 * in the middle of the at-rule's name. Measured before this was written: it did.
 */
describe("a named site", () => {
  const NAMED = `const slide = @@keyframes(\n  from { opacity: 0; }\n  to { opacity: 1; }\n);\n`;

  test("the block handed to the formatter starts at the opening, name and all", () => {
    const held = placehold(NAMED);

    expect(held?.blocks).toHaveLength(1);
    expect(held?.blocks[0].startsWith("@@keyframes(")).toBe(true);
    expect(held?.blocks[0]).toContain("from { opacity: 0; }");
  });

  /**
   * Restoring LAYS OUT — that is the whole job — so a frame written on one line comes back opened
   * up, exactly as a nested rule does. What has to hold is that the second pass changes nothing:
   * a formatter that keeps moving text on every save is one nobody leaves switched on.
   */
  test("and what it stands in for comes back laid out, and stays put on the next pass", () => {
    const once = placehold(NAMED)!;
    const formatted = once.restore(once.text);

    expect(formatted).toContain("@@keyframes(");
    expect(formatted).toContain("opacity: 0;");

    const twice = placehold(formatted)!;
    expect(twice.restore(twice.text)).toBe(formatted);
  });

  test("a named site and an ordinary one in the same file each keep their own opening", () => {
    const both = `const slide = @@keyframes( from { opacity: 0; } );\nconst panel = @@( display: flex; );\n`;
    const held = placehold(both);

    expect(held?.blocks[0].startsWith("@@keyframes(")).toBe(true);
    expect(held?.blocks[1].startsWith("@@(")).toBe(true);

    const formatted = held!.restore(held!.text);
    expect(formatted).toContain("const slide = @@keyframes(");
    expect(formatted).toContain("const panel = @@(");
  });
});

/**
 * A file whose lines end `\r\n`, which is what a Windows checkout gives every tool that opens it.
 *
 * Restoring LAYS OUT, and laying out means splitting a block into lines and putting them back. The
 * first version split on `\n` and joined on `\n`, so every line of every block body lost its `\r` —
 * measured with an identity formatter, which is the way to see this at all: whatever biome does to
 * the rest of the file, a block coming back with different line endings than it went in with is
 * ours. The file then has mixed endings inside each block, which is a diff on every line and a lint
 * failure in most setups.
 */
describe("line endings the author's checkout uses", () => {
  /** The formatter that changes nothing, so anything that changed is this package's doing. */
  const identity = (text: string) => text;

  test("a block in a CRLF file comes back CRLF", () => {
    const source = "const a = 1;\r\nconst p = @@(\r\n  display: flex;\r\n  gap: 8px;\r\n);\r\n";

    expect(formatText(source, "X.tsx", identity)).toBe(source);
  });

  test("and a block in an LF file is left alone too", () => {
    const source = "const a = 1;\nconst p = @@(\n  display: flex;\n  gap: 8px;\n);\n";

    expect(formatText(source, "X.tsx", identity)).toBe(source);
  });

  test("a CRLF block that needs laying out keeps the endings it had", () => {
    const source = "const p = @@(\r\n      display:flex;\r\n  gap:8px;\r\n);\r\n";
    const formatted = formatText(source, "X.tsx", identity);

    expect(formatted).not.toBe(source);
    // Every newline is still a CRLF, and the over-indented line was brought back into line.
    expect(formatted).not.toMatch(/[^\r]\n/);
    expect(formatted).toContain("\r\n  display:flex;\r\n");
  });
});

/**
 * A hole's braces sit against its expression, whatever was typed.
 *
 * **Reported by a user**: the formatter left `when $( this.roomy)` exactly as written, so the same
 * condition appeared four ways in one file. Measured, all four survived a format unchanged.
 *
 * ## Why against, and not `{ … }`
 *
 * A hole is the escape JSX already uses in the same place — `css={@@( … )}`, `{this.tone}` — and
 * JSX writes it against the braces. An object literal's spacing is a different convention for a
 * different thing; this is a delimiter, not a literal.
 *
 * The whitespace immediately inside the braces is not part of the expression, so trimming it changes
 * nothing about what runs. **Except in one shape, which is why the rule has a condition**: an
 * expression that itself begins with `{` — `{ {a: 1}.a }` — would become `{{a: 1}.a}`, and a reader
 * meeting `{{` in a language that spelled holes `$( )` until this morning deserves better. The
 * space stays there.
 */
describe("the space inside an escape's parens", () => {
  /** The block's own lines, without the `const s = @@(` around them. */
  const formatted = (block: string) => {
    const out = formatText(`const s = @@(\n${block}\n);\n`, "C.tsx", (text) => text);
    const lines = out.split("\n");
    return lines.slice(1, lines.indexOf(");")).join("\n");
  };

  test.each([
    ["a condition", "  when $( this.roomy ) {\n    color: red;\n  }", "  when $(this.roomy) {\n    color: red;\n  }"],
    [
      "one space, on the left only",
      "  when $( this.roomy) {\n    color: red;\n  }",
      "  when $(this.roomy) {\n    color: red;\n  }",
    ],
    ["a value", "  color: $( this.accent );", "  color: $(this.accent);"],
    ["a spread", "  ...$( base );", "  ...$(base);"],
    ["a property name", "  $( accent ): red;", "  $(accent): red;"],
    ["already tight, left alone", "  color: $(this.accent);", "  color: $(this.accent);"],
  ])("%s", (_what, written, expected) => {
    expect(formatted(written)).toBe(expected);
  });

  /**
   * An expression that starts or ends with a brace is closed up too. With `{ }` as the escape it kept
   * its space, because closing it up wrote `{{`; `$({` cannot be misread, so the exception went.
   */
  test("an expression that starts with a brace is closed up like any other", () => {
    expect(formatted("  color: $( {a: 1}.a );")).toBe("  color: $({a: 1}.a);");
    expect(formatted("  color: $( pick({a: 1}) );")).toBe("  color: $(pick({a: 1}));");
  });

  test("and a template literal inside is untouched", () => {
    expect(formatted("  padding: $( `${n}px` );")).toBe("  padding: $(`${n}px`);");
  });

  /** Formatting is idempotent, which is the property a formatter is only ever trusted for once. */
  test("running it twice changes nothing more", () => {
    const once = formatted("  when $( this.roomy ) {\n    color: red;\n  }");
    const twice = formatted(once);

    expect(twice).toBe(once);
  });
});

/**
 * How far one level in is, which was a constant two spaces whatever the file did.
 *
 * The config had a `format: { indent }` for this and NOBODY READ IT — accepted, validated,
 * documented in its own type, and wired to nothing. A review found it. Removing it is the fix
 * rather than wiring it up, because this page's promise is that a block comes back "at the
 * indentation the tool chose": the project already tells biome or prettier how wide a level is, and
 * a second place to say it can only ever disagree with the first.
 *
 * So the step is read off the formatter's own output — the narrowest indentation in the file it
 * just laid out — instead of being either guessed at or asked for twice.
 */
describe("how wide a level inside a block is", () => {
  const identity = (text: string) => text;

  test("four, in a file the formatter indents by four", () => {
    const source =
      "function a() {\n    const p = @@(\n    display: flex;\n    &:hover {\n    color: red;\n    }\n    );\n}\n";

    expect(formatText(source, "X.tsx", identity)).toBe(
      "function a() {\n    const p = @@(\n        display: flex;\n        &:hover {\n            color: red;\n        }\n    );\n}\n",
    );
  });

  test("two, in a file it indents by two", () => {
    const source = "function a() {\n  const p = @@(\n  display: flex;\n  &:hover {\n  color: red;\n  }\n  );\n}\n";

    expect(formatText(source, "X.tsx", identity)).toBe(
      "function a() {\n  const p = @@(\n    display: flex;\n    &:hover {\n      color: red;\n    }\n  );\n}\n",
    );
  });

  /** A tabbed file keeps tabs — a block re-laid with spaces inside one is an edit that never settles. */
  test("a tab, in a tabbed file", () => {
    const source = "function a() {\n\tconst p = @@(\n\tdisplay: flex;\n\t);\n}\n";

    expect(formatText(source, "X.tsx", identity)).toBe(
      "function a() {\n\tconst p = @@(\n\t\tdisplay: flex;\n\t);\n}\n",
    );
  });

  /** Nothing to read it off — a block at the left margin in a file with no indentation at all. */
  test("two, when the file says nothing either way", () => {
    const source = "const p = @@(\ndisplay: flex;\n);\n";

    expect(formatText(source, "X.tsx", identity)).toBe("const p = @@(\n  display: flex;\n);\n");
  });

  /**
   * A LINE THAT IS NOT CODE does not decide it, and one used to decide it alone.
   *
   * The width was read as the narrowest indentation anywhere in the file, so a single two-space line
   * inside a template literal or a wrapped comment dropped every block in a four-space file to a
   * two-space step — permanently, and idempotently, since the file then said two. Mine, and a review
   * found it. What one level IS is a DIFFERENCE, and the commonest one wins, so a stray line is one
   * vote rather than the answer.
   */
  test.each([
    ["a two-space line inside a template literal", "const q = `\n  select 1\n`;\n"],
    ["a two-space line in a block comment", "/**\n  * a wrapped sentence\n  */\n"],
    ["a long two-space query, which outnumbers the code", "const q = `\n  a\n    b\n  c\n    d\n  e\n    f\n`;\n"],
  ])("%s does not decide it", (_what, before) => {
    const source = `${before}function a() {\n    const p = @@(\n    display: flex;\n    );\n}\n`;

    expect(formatText(source, "X.tsx", identity)).toBe(
      `${before}function a() {\n    const p = @@(\n        display: flex;\n    );\n}\n`,
    );
  });

  /** And a file whose only levels are deep still reads its own step, not half of it. */
  test("a deeply nested file reads one level, not the depth", () => {
    const source =
      "a(\n    b(\n        c(\n            const p = @@(\n            display: flex;\n            );\n        ),\n    ),\n);\n";

    expect(formatText(source, "X.tsx", identity)).toContain("                display: flex;");
  });
});

/**
 * ONE SPELLING, written by the formatter — the other half of `non-canonical-spelling`.
 *
 * The rule reports a prelude that is the same CSS as its canonical form and a different class; this
 * writes that form. **Both ask the same two functions**, so the rule reports exactly what the
 * formatter fixes: a rule reporting a spelling nothing would fix is an error with no fix, and a
 * formatter rewriting something no rule asked for is a diff nobody wanted.
 */
describe("the one spelling a prelude may have", () => {
  const formatted = (block: string) => {
    const out = formatText(`const s = @@(\n${block}\n);\n`, "C.tsx", (text) => text);
    const lines = out.split("\n");
    return lines.slice(1, lines.indexOf(");")).join("\n");
  };

  test.each([
    ["a pseudo-class in capitals", "  &:HOVER {\n    color: red;\n  }", "  &:hover {\n    color: red;\n  }"],
    ["a legacy pseudo-element", "  &:before {\n    color: red;\n  }", "  &::before {\n    color: red;\n  }"],
    ["an at-rule in capitals", "  @MEDIA print {\n    color: red;\n  }", "  @media print {\n    color: red;\n  }"],
    [
      "a feature name and its colon",
      "  @media (MIN-WIDTH:40rem) {\n    color: red;\n  }",
      "  @media (min-width: 40rem) {\n    color: red;\n  }",
    ],
    ["a media type", "  @media PRINT {\n    color: red;\n  }", "  @media print {\n    color: red;\n  }"],
    [
      "a supports declaration",
      "  @supports (display:grid) {\n    color: red;\n  }",
      "  @supports (display: grid) {\n    color: red;\n  }",
    ],
  ])("%s", (_what, written, expected) => {
    expect(formatted(written)).toBe(expected);
  });

  test.each([
    ["a class the author capitalised", "  &.Open {\n    color: red;\n  }"],
    ["a layer name", "  @layer Base {\n    color: red;\n  }"],
    ["an attribute value", '  &[data-x="Y"] {\n    color: red;\n  }'],
    ["a url holding a colon", "  @supports (background: url(http://x)) {\n    color: red;\n  }"],
  ])("%s is left exactly as written", (_what, written) => {
    expect(formatted(written)).toBe(written);
  });

  /** And the two that used to be left alone, now that the canonicaliser reaches them. */
  test.each([
    ["an `An+B`", "  &:nth-child(2n + 1) {\n    color: red;\n  }", "  &:nth-child(2n+1) {\n    color: red;\n  }"],
    [
      "a redundant pair of parens",
      "  @supports ((display: grid)) {\n    color: red;\n  }",
      "  @supports (display: grid) {\n    color: red;\n  }",
    ],
  ])("%s is written tight", (_what, written, expected) => {
    expect(formatted(written)).toBe(expected);
  });

  /** Formatting twice changes nothing the second time, which is what makes it a canonical form. */
  test("and it settles after one pass", () => {
    const once = formatted("  @MEDIA (MIN-WIDTH:40rem) {\n    color: red;\n  }");

    expect(formatted(once)).toBe(once);
  });
});

/**
 * **THE PROMISE ITSELF: everything `non-canonical-spelling` reports, the formatter fixes.**
 *
 * The rule's message ends *"`ramonda-css format` fixes it"*. That is a promise, and it is the one
 * thing that can rot here without either half looking wrong on its own — `rules.ts` and
 * `tooling.ts` each asked their own `startsWith("@") ? condition : selector`, two copies of one
 * pairing, and `tooling.ts`'s own note says what a drift would cost: a rule naming a fix the
 * formatter declines to make is an error with no fix.
 *
 * It had already rotted once. The keyword VALUE case — `color: RED`, which is the same declaration
 * CSS reads `color: red` as — came back from the checker as `unknown-value`, a message that was
 * simply false, and the formatter left the line exactly as written. Measured over the generated
 * table: 897 valid declarations refused that way.
 *
 * So this asserts the promise rather than either half of it: format the file, and the rule must have
 * nothing left to say.
 */
describe("what the rule reports, the formatter writes", () => {
  const FILE = "/Card.tsx";
  const asIs = (text: string) => text;

  /** One block per case, so the finding and the fix are about one line. */
  const spellings = [
    "&:HOVER { gap: 8px; }",
    '&::BEFORE { content: ""; }',
    "&:NTH-CHILD(2N + 1) { gap: 8px; }",
    "@MEDIA (min-width: 40rem) { gap: 8px; }",
    "@media (MIN-WIDTH: 40rem) { gap: 8px; }",
    "@media PRINT { gap: 8px; }",
    "@SUPPORTS (display: grid) { gap: 8px; }",
    "color: RED;",
    "display: FLEX;",
    "overflow: Hidden;",
    "flex-flow: ROW WRAP;",
    "background-image: NONE;",
    "text-transform: UPPERCASE;",
  ];
  /**
   * The keyword VALUES, which are reported again since 2026-12-21: the types refuse `Absolute` on the
   * properties typed as a union, and one spelling everywhere is what makes the build agree. A
   * selector's or an at-rule's case stays the formatter's alone — no type spells those.
   */
  const keywordValues = spellings.filter((one) => !one.startsWith("&") && !one.startsWith("@"));

  /**
   * Every one of them formats to something the checker is silent about. That claim is unchanged.
   */
  test.each(spellings)("%s formats to something nothing reports", (written) => {
    const formatted = formatText(`const a = @@(\n  ${written}\n);\n`, FILE, asIs);

    expect(checkSource(formatted, FILE)).toEqual([]);
  });

  /**
   * What is REPORTED: a difference of more than case — see `onlyCase`, pass 3 — and a keyword value
   * in another case.
   *
   * `2N + 1` is not spelled `2n+1`, which is a real difference and stays a finding. A selector or an
   * at-rule that differs only in case is the formatter's alone.
   */
  test.each(["&:NTH-CHILD(2N + 1) { gap: 8px; }", ...keywordValues])(
    "%s is reported, and formatting settles it",
    (written) => {
      const source = `const a = @@(\n  ${written}\n);\n`;

      const before = checkSource(source, FILE).filter((one) => one.rule === "non-canonical-spelling");
      expect(before.length, `nothing reported ${written}`).toBeGreaterThan(0);
      expect(checkSource(formatText(source, FILE, asIs), FILE)).toEqual([]);
    },
  );

  /**
   * **And the case-only ones are rewritten WITHOUT being reported**, which is the user's own
   * condition for the report going: *"neka formater obavezno to resava."*
   *
   * This is the pairing that matters now — a rule going quiet while the formatter also went quiet
   * would leave nothing anywhere — so it is asserted in both directions: nothing is said, and the
   * text still changes.
   */
  /** A filter that matched nothing would register no cases at all — see `test.each([])`. */
  const caseOnly = spellings.filter((one) => !one.includes("2N") && !keywordValues.includes(one));
  test("the filter leaves something to rewrite", () => {
    expect(keywordValues.length).toBeGreaterThan(0);
    expect(caseOnly.length).toBeGreaterThan(0);
  });

  test.each(caseOnly)("%s is rewritten and never reported", (written) => {
    const source = `const a = @@(\n  ${written}\n);\n`;

    expect(checkSource(source, FILE).filter((one) => one.rule === "non-canonical-spelling")).toEqual([]);
    expect(formatText(source, FILE, asIs)).not.toContain(written);
  });

  /**
   * The formatter lowers a keyword in a third spelling, and lower case is taken on the properties
   * typed as a union too — measured before the fix, it was formatted into a type error (review,
   * 2026-12-21). The type is asked in `check.test.ts`; here, that lower case is what it writes.
   */
  test.each([
    // A THIRD spelling goes to the printed one (review rounds 4 and 5).
    ["text-rendering: OptimizeLegibility;", "optimizeLegibility"],
    ["pointer-events: VisibleFill;", "visibleFill"],
    ["display: FLEX;", "flex"],
  ])("%s is folded", (written, lowered) => {
    expect(formatText(`const a = @@(\n  ${written}\n);\n`, FILE, asIs)).toContain(lowered);
  });

  /**
   * A block's OPENING line is fixed too — a one-line block, and the first line of one that goes on.
   * `layout` saw only the lines between, so the report's "`ramonda-css format` fixes it" was false
   * there (review round 2). The JSX around the block is not touched.
   */
  test.each([
    [
      "const a = <div className={@@( display: Flex )}>x</div>;\n",
      "const a = <div className={@@( display: flex )}>x</div>;\n",
    ],
    ["const a = @@( &:hover { display: Flex } );\n", "const a = @@( &:hover { display: flex } );\n"],
    [
      "const a = <div className={@@( color: RED; )} style={{a: 1}}>x</div>;\n",
      "const a = <div className={@@( color: red; )} style={{a: 1}}>x</div>;\n",
    ],
    ["const a = @@( display: Flex;\n  gap: 1px;\n);\n", "const a = @@( display: flex;\n  gap: 1px;\n);\n"],
  ])("%s is fixed where it stands", (written, fixed) => {
    const once = formatText(written, FILE, asIs);
    expect(once).toBe(fixed);
    // Only the spelling: a block's last `;` missing is `missing-semicolon`, a fault of its own.
    expect(checkSource(once, FILE).filter((one) => one.rule === "non-canonical-spelling")).toEqual([]);
  });

  /**
   * Every place the rule reports a keyword's case, the formatter fixes it — and touches nothing else
   * (review round 3): a `$` in the author's string, a comment's words and its `;` and apostrophe, a
   * CSS-wide keyword, a choice's branches, a value match's arms and a block match's declarations.
   */
  test.each([
    ['const a = @@( content: "$$" );\n', 'const a = @@( content: "$$" );\n'],
    ['const a = @@( content: "a$&b"; display: Flex );\n', 'const a = @@( content: "a$&b"; display: flex );\n'],
    ["const a = @@(\n  position: Inherit;\n);\n", "const a = @@(\n  position: inherit;\n);\n"],
    ["const a = @@( display: Flex /* it's */ );\n", "const a = @@( display: flex /* it's */ );\n"],
    ["const a = @@( display: flex; /* a; color: Red */ );\n", "const a = @@( display: flex; /* a; color: Red */ );\n"],
    [
      "const a = @@(\n  color: red;\n  display: block /* Grid Later */\n);\n",
      "const a = @@(\n  color: red;\n  display: block /* Grid Later */\n);\n",
    ],
    ["const a = @@(\n  display: $(c) ? Flex : Grid;\n);\n", "const a = @@(\n  display: $(c) ? flex : grid;\n);\n"],
    ["const a = @@( display: $(c) ? Flex : Grid; );\n", "const a = @@( display: $(c) ? flex : grid; );\n"],
    [
      "const a = @@(\n  display: match $(v) {\n    a => Flex;\n    b => Grid;\n  };\n);\n",
      "const a = @@(\n  display: match $(v) {\n    a => flex;\n    b => grid;\n  };\n);\n",
    ],
    [
      "const a = @@(\n  match $(v) {\n    a => ( display: Flex; &:hover { color: RED; } );\n  }\n);\n",
      "const a = @@(\n  match $(v) {\n    a => ( display: flex; &:hover { color: red; } );\n  }\n);\n",
    ],
  ])("%s is fixed, and nothing else is touched", (written, fixed) => {
    const once = formatText(written, FILE, asIs);
    expect(once).toBe(fixed);
    expect(checkSource(once, FILE).filter((one) => one.rule === "non-canonical-spelling")).toEqual([]);
  });

  /**
   * The spec's printed spellings stay as written: the rules take them, and a closed list or a
   * slot's type may hold only them — lowered, the formatter wrote a fault (review round 4). A third
   * spelling still goes to lower case. A one-line value match and a comment's `:` are fixed too.
   */
  test.each([
    [
      "const a = @@(\n  text-rendering: optimizeLegibility;\n  color: currentColor;\n  background-color: Canvas;\n  position: Absolute;\n);\n",
      "const a = @@(\n  text-rendering: optimizeLegibility;\n  color: currentColor;\n  background-color: Canvas;\n  position: absolute;\n);\n",
    ],
    [
      "const a = @@( display: match $(v) { a => Flex; b => grid; } );\n",
      "const a = @@( display: match $(v) { a => flex; b => grid; } );\n",
    ],
    ["const a = @@( /* a: b */ display: Flex );\n", "const a = @@( /* a: b */ display: flex );\n"],
  ])("%s keeps what is taken and fixes the rest", (written, fixed) => {
    expect(formatText(written, FILE, asIs)).toBe(fixed);
  });

  /**
   * A keyword with a digit is one word, as the rule reads it; and a third spelling of one the
   * specification prints goes to the PRINTED spelling, so a list holding it is where it lands
   * (review round 5).
   */
  test("a third spelling lands where the rules and a list holding the printed one agree", () => {
    const once = formatText(
      "const a = @@(\n  transform-style: Preserve-3D;\n  text-rendering: OPTIMIZELEGIBILITY;\n  border-color: CANVAS;\n);\n",
      FILE,
      asIs,
    );
    expect(once).toBe(
      "const a = @@(\n  transform-style: preserve-3d;\n  text-rendering: optimizeLegibility;\n  border-color: Canvas;\n);\n",
    );
    expect(checkSource(once, FILE)).toEqual([]);
  });

  /** Both taken spellings are left as written — the formatter folds only a third (review round 6). */
  test.each([
    "const a = @@(\n  color: currentcolor;\n  background-color: canvas;\n  text-rendering: optimizelegibility;\n);\n",
    "const a = @@(\n  color: currentColor;\n  background-color: Canvas;\n  text-rendering: optimizeLegibility;\n);\n",
  ])("%s is left as written", (written) => {
    expect(formatText(written, FILE, asIs)).toBe(written);
  });

  /** A declaration on a block's CLOSING line, and a match whose head starts with a comment (review round 7). */
  test.each([
    ["const a = @@(\n  color: red;\n  position: Absolute )\n", "position: absolute )"],
    ["const a = @@( /* tone */ display: match $(v) { a => Flex; } );\n", "a => flex;"],
  ])("%s is fixed", (written, fixed) => {
    expect(formatText(written, FILE, asIs)).toContain(fixed);
  });

  /**
   * A token path is a name, and is left (review round 8); a two-line block's opening line is whole;
   * and a closing line that continues the value above is not read as a declaration of its own.
   */
  test.each([
    ["const a = @@( color: $brand.White );\n", "const a = @@( color: $brand.White );\n"],
    ["const a = @@( display: Flex\n);\n", "const a = @@( display: flex\n);\n"],
  ])("%s is formatted to the one it means", (written, fixed) => {
    expect(formatText(written, FILE, asIs)).toBe(fixed);
  });

  test("a closing line that continues a value keeps its words and its colon", () => {
    expect(formatText("const a = @@(\n  display: $(c)\n    ? Flex : Block );\n", FILE, asIs)).toContain(
      "? Flex : Block );",
    );
  });

  /** The Prettier plugin's path, `relaidInside`, fixes a block's opening line as `relaid` does (review round 4). */
  test.each([
    ["@@( display: Flex )", "@@( display: flex )"],
    ["@@( display: Flex;\n  gap: 1px;\n)", "@@( display: flex;\n  gap: 1px;\n)"],
  ])("%s is fixed by the Prettier path too", (written, fixed) => {
    expect(relaidInside(written, "  ")).toBe(fixed);
  });

  /** And formatting twice is formatting once, which is what makes it safe to run on save. */
  test.each(spellings)("%s formats to a fixed point", (written) => {
    const once = formatText(`const a = @@(\n  ${written}\n);\n`, FILE, asIs);

    expect(formatText(once, FILE, asIs)).toBe(once);
  });

  /**
   * **And what the formatter may NOT rewrite.** A url is a filename, a string is the author's bytes,
   * and a hole is JavaScript — `color: $(RED)` names a binding, and folding it would rewrite the
   * author's identifier into one that does not exist.
   */
  test.each([
    'background-image: url("A.PNG");',
    'content: "RED";',
    "--Accent: RED;",
    "display: -webkit-BOX;",
    'grid-template-areas: "A B";',
  ])("%s comes back byte for byte", (written) => {
    const formatted = formatText(`const a = @@(\n  ${written}\n);\n`, FILE, asIs);

    expect(formatted).toContain(written);
  });

  test("a hole's own identifier is left alone", () => {
    const source = "const RED = 1;\nconst a = @@(\n  color: $(RED);\n);\n";

    expect(formatText(source, FILE, asIs)).toContain("color: $(RED)");
  });
});

/**
 * A token through the formatter, which is the one consumer that had nothing to do.
 *
 * `$` reaches the grammar, the checker, the compiler and the virtual file, and each had to learn it.
 * The formatter did not — a block's innards are never reformatted, only put back at the indentation
 * the project's own tool chose. That is worth ASSERTING rather than leaving as a thing that happens
 * to be true: it is the kind of claim that stops being true quietly, and a path rewritten by a
 * formatter would be a compile of `var()` into the wrong name.
 */
describe("a token is not a formatter's business", () => {
  const reindent = (text: string) => text.replace(/^ {2}/gm, "    ");
  const identity = (text: string) => text;

  test("the path survives byte for byte", () => {
    const source = `const a = <div className={@@(\n  color: $color.primary.main;\n)}>x</div>;\n`;

    expect(formatText(source, "X.tsx", identity)).toBe(source);
  });

  test("even written loosely, because the innards are not reformatted at all", () => {
    // No space after the colon, and a segment starting with a digit. A formatter that touched the
    // block would tidy the first and could break the second.
    const source = `const b = <div className={@@(\n  padding:$space.inline.2xl;\n)}>x</div>;\n`;

    expect(formatText(source, "X.tsx", identity)).toBe(source);
  });

  test("and it moves with the block when the formatter re-indents around it", () => {
    const source = `function C() {\n  return <div className={@@(\n  width: calc($size.control.md * 2);\n)}>x</div>;\n}\n`;
    const out = formatText(source, "X.tsx", reindent);

    expect(out).toContain("calc($size.control.md * 2)");
  });
});

/**
 * A formatter that DUPLICATED a placeholder — which left ours in the author's file.
 *
 * Found by probing what `restore` does when the text it gets back is not the text it handed over.
 * The missing case was already refused, and refused for the right reason: *a formatter that eats a
 * block is unrecoverable work, and it was doing it silently.* The duplicate case is the same fault
 * from the other side and was not:
 *
 *     const a = <div className={@@( color: red; )}>x</div>;
 *     const a = <div className={/*@ramonda-css:0*\/ 0}>x</div>;
 *
 * The first got its block, the second kept the marker — this package's own internal text, written
 * to disk in somebody's component. `exec` finds the first match and nothing looked for a second.
 *
 * No formatter measured here duplicates code. That is exactly the argument the missing case did not
 * accept, and the reason is the same: there is no correct output to fall back to, so there is no
 * output.
 */
describe("a placeholder that comes back more than once", () => {
  const source = `const a = <div className={@@( color: red; )}>x</div>;\n`;

  test("is refused, rather than leaving our marker in the file", () => {
    const held = placehold(source);

    expect(() => held?.restore(`${held.text}${held.text}`)).toThrow(/placeholder/);
  });

  test("and the message says nothing was written, the same as a missing one", () => {
    const held = placehold(source);

    expect(() => held?.restore(`${held.text}${held.text}`)).toThrow(/nothing was written/);
  });

  /** One is still one, which is the whole of the ordinary path. */
  test("exactly one is put back as it always was", () => {
    const held = placehold(source);

    expect(held?.restore(held.text)).toBe(source);
  });
});

/** The block's own lines, without the `const s = @@(` around them. */
const laidOut = (block: string): string => {
  const out = formatText(`const s = @@(\n${block}\n);\n`, "C.tsx", (text) => text);
  const lines = out.split("\n");
  return lines.slice(1, lines.indexOf(");")).join("\n");
};

/** The user's choice: `} else {`, on one line, as JavaScript writes it. */
describe("the branches of a condition", () => {
  test.each([
    [
      "a bare `else` on its own line",
      "  when $(a) {\n    color: red;\n  }\n  else {\n    color: blue;\n  }",
      "  when $(a) {\n    color: red;\n  } else {\n    color: blue;\n  }",
    ],
    [
      "an `else when` and an `else`, all on one line",
      "  when $(a) { color: red; } else when $(b) { color: green; } else { color: blue; }",
      "  when $(a) {\n    color: red;\n  } else when $(b) {\n    color: green;\n  } else {\n    color: blue;\n  }",
    ],
    [
      "already laid out, left alone",
      "  when $(a) {\n    color: red;\n  } else {\n    color: blue;\n  }",
      "  when $(a) {\n    color: red;\n  } else {\n    color: blue;\n  }",
    ],
    [
      "nested one step in",
      "  &:hover {\n    when $(a) { color: red; }\n    else { color: blue; }\n  }",
      "  &:hover {\n    when $(a) {\n      color: red;\n    } else {\n      color: blue;\n    }\n  }",
    ],
  ])("%s", (_what, written, expected) => {
    expect(laidOut(written)).toBe(expected);
    expect(laidOut(expected)).toBe(expected);
  });

  /** A note between the branches is the author's, and moving it next to the brace would lose its place. */
  test("a comment between them keeps its own line", () => {
    const written = "  when $(a) {\n    color: red;\n  }\n  /* otherwise */\n  else {\n    color: blue;\n  }";

    expect(laidOut(written)).toBe(written);
  });

  test("a selector named `elsewhere` is not a branch", () => {
    const written = "  when $(a) {\n    color: red;\n  }\n  & elsewhere {\n    color: blue;\n  }";

    expect(laidOut(written)).toBe(written);
  });
});

describe("a block match", () => {
  test("one arm to a line, lined up on the arrow, its declarations inside one pair of parens", () => {
    const written =
      "  match $( this.tone ) {\n  hot =>(color:red;   padding: 4px;);\n      _ => (  color: gray;  );\n  }";

    expect(laidOut(written)).toBe(
      "  match $(this.tone) {\n    hot => ( color: red; padding: 4px; );\n    _   => ( color: gray; );\n  }",
    );
  });

  test("an empty arm is a pair of parens with a space", () => {
    expect(laidOut("  match $(t) {\n    hot => ();\n    _ => ( color: gray; );\n  }")).toBe(
      "  match $(t) {\n    hot => ( );\n    _   => ( color: gray; );\n  }",
    );
  });

  test("an arm holding a nested rule keeps it, with its spaces collapsed", () => {
    expect(laidOut("  match $(t) {\n    hot => ( color: red;   &:hover {  color: blue; } );\n  }")).toBe(
      "  match $(t) {\n    hot => ( color: red; &:hover { color: blue; } );\n  }",
    );
  });

  test("it settles", () => {
    const once = laidOut("  match $(t) {\n    hot => ( color: red; );\n    _ => ( color: gray; );\n  }");

    expect(laidOut(once)).toBe(once);
  });
});

describe("a choice", () => {
  test("one condition stays on one line", () => {
    expect(laidOut("  border:   $( on )  ?  2px solid red   :  1px solid #ccc;")).toBe(
      "  border: $(on) ? 2px solid red : 1px solid #ccc;",
    );
  });

  /** The user's rule: parens around a branch are not the canonical spelling, and the formatter takes them off. */
  test("parens around a branch come off", () => {
    expect(laidOut("  border: $(on) ? (2px solid red) : (1px solid #ccc);")).toBe(
      "  border: $(on) ? 2px solid red : 1px solid #ccc;",
    );
  });

  test("a function is not a branch in parens, and keeps its own", () => {
    expect(laidOut("  color: $(on) ? rgb(1 2 3) : (blue);")).toBe("  color: $(on) ? rgb(1 2 3) : blue;");
    expect(laidOut("  width: $(on) ? (1px) + (2px) : 0;")).toBe("  width: $(on) ? (1px) + (2px) : 0;");
  });

  /**
   * A chain is a table: every new line starts with `:` under the declaration's colon, the `?`s line
   * up, the values make a column, and the last value sits in it too.
   */
  test("a chain is one condition to a line, aligned as a table", () => {
    expect(laidOut("  color: $(this.error) ? red : $(warn) ? orange : $(this.ok) ? green : gray;")).toBe(
      [
        "  color: $(this.error) ? red",
        "       : $(warn)       ? orange",
        "       : $(this.ok)    ? green",
        "       :                 gray;",
      ].join("\n"),
    );
  });

  test("a chain already laid out settles", () => {
    const once = laidOut("  color: $(a) ? red : $(bb) ? (orange) : gray;");

    expect(once).toBe(["  color: $(a)  ? red", "       : $(bb) ? orange", "       :         gray;"].join("\n"));
    expect(laidOut(once)).toBe(once);
  });

  test("inside a nested rule, at its depth", () => {
    expect(laidOut("  &:hover {\n    color: $(a) ? red : $(b) ? blue : gray;\n  }")).toBe(
      ["  &:hover {", "    color: $(a) ? red", "         : $(b) ? blue", "         :        gray;", "  }"].join("\n"),
    );
  });
});

/**
 * Odd but legal text, through both formatters: the CSS it compiles to must not change, and a second
 * pass must change nothing. Each shape is one round 8 found doing one or the other.
 */
describe("odd text keeps its meaning and settles", () => {
  const HEAD =
    'declare const on: boolean;\ndeclare const off: boolean;\ndeclare const t: "a" | "b";\nexport const x = (k: number) => @@(\n';
  const TAIL = "\n);\n";
  const meaning = (text: string) => {
    const result = transform(text, { filename: "A.tsx" });
    return JSON.stringify([result?.blocks.map((one) => one.css).sort(), result?.code.replace(/\s+/g, "")]);
  };

  test.each([
    ["a comment after the brace before `else`", "  when $(on) { color: red; } /* x */ else { color: blue; }"],
    [
      "a condition over several lines",
      "  when $(\n    on &&\n    off\n  ) {\n    color: red;\n  } else {\n    color: blue;\n  }",
    ],
    ["a comment before a choice's `?`", "  color: $(on) /* why */ ? red : blue;"],
    [
      "comments around a match's arms",
      "  match $(t) {\n    /* first */ a => ( color: red; );\n    _ => ( color: blue; ); /* last */\n  }",
    ],
    ["a url in a value match's arm", "  background: match $(t) { a => url(http://x/y.png); _ => none; };"],
    [
      "a url in a block match's arm",
      "  match $(t) {\n    a => ( background: url(http://x/y.png); );\n    _ => ( background: none; );\n  }",
    ],
    [
      "a comment holding `;` in an arm",
      "  match $(t) {\n    a => ( color: red; /* a;b */ );\n    _ => ( color: blue; );\n  }",
    ],
    [
      "a string with two spaces in an arm",
      '  match $(t) {\n    a => ( content: "a  b"; );\n    _ => ( content: "c"; );\n  }',
    ],
  ])("%s, with either line ending", async (_what, body) => {
    for (const source of [`${HEAD}${body}${TAIL}`, `${HEAD}${body}${TAIL}`.replace(/\n/g, "\r\n")])
      await settles(source);
  });

  const settles = async (source: string) => {
    const before = meaning(source);

    const once = formatText(source, "A.tsx", (text) => text);
    expect(meaning(once)).toBe(before);
    expect(formatText(once, "A.tsx", (text) => text)).toBe(once);

    const pretty = await prettier.format(source, { parser: "typescript", plugins: [prettierPlugin] });
    expect(meaning(pretty)).toBe(before);
    expect(await prettier.format(pretty, { parser: "typescript", plugins: [prettierPlugin] })).toBe(pretty);
  };
});

/**
 * Many comments in a row before an arm, which the comment test once took exponential time over.
 *
 * Found by CodeQL on the PR: `/^(\s*\/\*[\s\S]*?\*\/)+\s*$/` can split a run of `/**\/` many ways
 * and tries them all when the piece does not end where it should — measured, four times longer for
 * every two more comments. A formatter that hangs on a file is a formatter nobody can save with.
 */
test("a run of comments before an arm is read in linear time", () => {
  const source = (round: number) =>
    `declare const t: "a" | "b";\nexport const x = (k: number) => @@(\n  match $(t) {\n    a => ( color: red; );\n    ${"/**/".repeat(40 + round)} b => ( color: blue; );\n  }\n);\n`;
  expect(cpuTime(source, (text) => formatText(text, "A.tsx", (out) => out))).toBeLessThan(1000);
});
