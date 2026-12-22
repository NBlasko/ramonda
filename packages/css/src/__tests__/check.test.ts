import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { checkProject } from "../adapters/check";
import { check, project, projects, removeProjects } from "./checkFixture";

/** The check command over whole projects: what it reports, and where. See `checkFixture.ts`. */

afterEach(removeProjects);

describe("a file that only looked like it held a block", () => {
  /**
   * The cheap first pass is allowed to say maybe — a string or a comment can hold the syntax, and this
   * A file that turns out to hold no block needs no overlay and no mapping, and its diagnostics are
   * its own.
   */
  test("a decorator is not a block, and the file is checked as it is", () => {
    const report = check({
      "Dec.ts": `declare const dec: (x: unknown, c: unknown) => void;\nexport class C {\n  @(dec) m() {}\n}\nexport const n: number = "no";\n`,
    });

    expect(report.styled).toBe(0);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].line).toBe(5);
  });
});

describe("a project that is right", () => {
  test("reports nothing, and says how much of it carries a block", () => {
    const report = check({
      "Card.tsx": `const a = (\n  <div id="lead" className={@@(\n    display: flex;\n    gap: 8px;\n  )}>x</div>\n);\nexport default a;\n`,
      "Plain.tsx": `const b = <div>x</div>;\nexport default b;\n`,
    });

    expect(report.findings).toEqual([]);
    expect(report.refused).toBe(false);
    expect(report.styled).toBe(1);
    expect(report.files).toBe(3);
  });

  /**
   * The same class, with the value declared rather than injected — which is what replaced the hole.
   * The block reads the registered name and the element sets it, so nothing is built per render.
   */
  test("a registered property is read by a block and set on the element", () => {
    const report = check({
      "Card.tsx":
        `const accent = @@property(\n  syntax: "<color>";\n  inherits: false;\n  initial-value: #10b981;\n);\n` +
        `export const tint = (value: string) => ({ [accent]: value });\n` +
        `export class Card {\n  render() {\n` +
        `    return <div className={@@( border-left: 4px solid var($(accent)); )}>x</div>;\n` +
        `  }\n}\n`,
    });

    expect(report.findings).toEqual([]);
  });
});

describe("a project that is not", () => {
  test("a property typo is reported at the author's own line and column", () => {
    const report = check({
      "Card.tsx": `const a = (\n  <div className={@@(\n    dsiplay: flex;\n  )}>x</div>\n);\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    const [only] = report.findings;
    expect(only.file).toMatch(/Card\.tsx$/);
    expect(only.line).toBe(3);
    expect(only.column).toBe(5);
    expect(only.message).toContain("Did you mean `display`?");
  });

  /**
   * ONE finding for a hole, and it is ours.
   *
   * It used to be one for a hole whose TYPE the property could not take — `position: $(this.wide)`
   * with a boolean — and a long note weighing which of the compiler's two messages to keep. The
   * hole is refused outright now, so the weighing is gone with it: `hole-not-allowed` is the only
   * thing said, whether or not the expression would also have failed its type.
   *
   * Both halves are asserted, closed and open, because the pair used to differ between them: 127
   * properties have a closed keyword set and reported twice, and the other 424 reported once.
   */
  test.each([
    ["a closed property", "position"],
    ["an open one", "color"],
  ])("a hole in %s is reported once, by us, wherever its type would have landed", (_what, property) => {
    const report = check({
      "Card.tsx": `export class Card {\n  wide = true;\n  render() {\n    return <div className={@@( ${property}: $(this.wide); )}>x</div>;\n  }\n}\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("hole-not-allowed");
    expect(report.findings[0].line).toBe(4);
  });

  /**
   * A project using this syntax cannot run plain `tsc` — the compiler refuses the file at the parse
   * step — so this IS its `tsc`. A report that dropped ordinary type errors would look like a
   * passing check on a program nothing checked.
   */
  test("an ordinary type error in a file with a block is reported too", () => {
    const report = check({
      "Card.tsx": `const n: number = "no";\nconst a = <div className={@@( display: flex; )}>x</div>;\nexport default [n, a];\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].line).toBe(1);
    expect(report.findings[0].code).toBe(2322);
  });

  test("and one in a file with no block at all", () => {
    const report = check({
      "Card.tsx": `const a = <div className={@@( display: flex; )}>x</div>;\nexport default a;\n`,
      "Plain.ts": `export const n: number = "no";\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].file).toMatch(/Plain\.ts$/);
  });

  /**
   * TypeScript reports one failure per object literal and stops. Measured: a block written as ONE
   * literal with three faults reported one of them, and the author met the next on the next run. So
   * the virtual file writes one literal per declaration, gathered in an array, and every fault in a
   * block arrives at once — nested rules included.
   */
  test("every fault in one block is reported at once, each at its own line", () => {
    const report = check({
      "Card.tsx": `const a = (\n  <div className={@@(\n    dsiplay: flex;\n    position: statik;\n    &:hover {\n      colr: red;\n    }\n  )}>x</div>\n);\nexport default a;\n`,
    });

    expect(report.findings.map((f) => f.line)).toEqual([3, 4, 6]);
    expect(report.findings[0].message).toContain("Did you mean `display`?");
    // The rule's word now, and once: the build has no TypeScript to say it (2026-12-21).
    expect(report.findings[1].message).toContain("Did you mean `static`?");
    expect(report.findings[2].message).toContain("Did you mean `color`?");
  });

  /** The command keeps a type error after a block, on its line — see `blockSpans` (review, 2026-12-21). */
  test("a type error after a block on its line is kept beside the rule's", () => {
    const report = check({
      "Card.tsx": `declare const n: number;\nexport const a = <div className={@@( display: flx )} id={n}>x</div>;\n`,
    });
    expect(report.findings.map((one) => String(one.code)).sort()).toEqual(["2322", "unknown-value"]);
  });

  /**
   * A keyword the specification prints with capitals is taken in lower case too, by the TYPE as by
   * the rules — the union held only `optimizeLegibility`, so the formatter's and the rule's lower
   * case were a type error (review, 2026-12-21).
   */
  test.each([
    "text-rendering: optimizeLegibility;",
    "text-rendering: optimizelegibility;",
    "pointer-events: visibleFill;",
    "pointer-events: visiblefill;",
    "shape-rendering: crispedges;",
    "color-interpolation-filters: linearrgb;",
  ])("%s is clean in the command", (declaration) => {
    expect(check({ "Card.tsx": `export const a = @@( ${declaration} );\n` }).findings).toEqual([]);
  });

  test("and a third spelling is said once, with the printed spelling", () => {
    const [only, ...rest] = check({
      "Card.tsx": "export const a = @@( text-rendering: OptimizeLegibility; );\n",
    }).findings;
    expect(rest).toEqual([]);
    // The printed spelling, which the formatter writes (review round 5).
    expect(only.message).toContain("`OptimizeLegibility` is written `optimizeLegibility`");
  });

  /**
   * A value the ENGINES take and `mdn-data`'s grammar does not, on a property typed as a union:
   * `invalid-value` reads that grammar, so it must leave these to the union (review, 2026-12-21).
   */
  test.each([
    "overflow-x: overlay;",
    "writing-mode: tb;",
    "word-wrap: anywhere;",
    "text-align-last: match-parent;",
    "image-rendering: optimizeSpeed;",
  ])("%s, which the engines take, is clean", (declaration) => {
    expect(check({ "Card.tsx": `export const a = @@( ${declaration} );\n` }).findings).toEqual([]);
  });

  /** Every key-based filter, not only the last: a hole refused beside a type error after the block (review round 2). */
  test("a type error after a block with a refused hole is kept", () => {
    const report = check({
      "Card.tsx":
        "declare const n: number;\ndeclare const w: string;\n" +
        "export const a = <div className={@@( position: $(w) )} id={n}>x</div>;\n",
    });
    expect(report.findings.map((one) => String(one.code)).sort()).toEqual(["2322", "hole-not-allowed"]);
  });

  /** The flag is no part of the word: the compiler's literal carries it, ours names the word (review round 2). */
  test.each([
    ["position: statik !important;", "unknown-value"],
    ["position: Absolute !important;", "non-canonical-spelling"],
  ])("%s is said once", (declaration, rule) => {
    const report = check({ "Card.tsx": `export const a = @@( ${declaration} );\n` });
    expect(report.findings.map((one) => String(one.code))).toEqual([rule]);
  });

  /** Two one-line blocks on a line share no key: a typo in one hid a type error in the other (review round 5). */
  test("a type error in a second block on the line is kept beside a typo in the first", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { a?: string; tone?: CssBlock<{ color?: "blue" }> }) { return <div className={props.a}>x</div>; }\n` +
        `export const b = <Card a={@@( display: flx )} tone={@@( color: red )} />;\n`,
    });
    const codes = report.findings.filter((one) => one.line === 3).map((one) => String(one.code));
    expect(codes).toContain("unknown-value");
    expect(codes).toContain("2322");
  });

  /** A slot's word about the PROPERTY stays beside a rule's about the value (review round 7). */
  test("a property the slot does not take is reported beside a typo in its value", () => {
    const report = check({
      "Card.tsx":
        `import type { CssBlock } from "@ramonda/css/properties";\n` +
        `export function Card(props: { tone?: CssBlock<{ color?: "blue" }> }) { return <div>x</div>; }\n` +
        `export const b = <Card tone={@@( display: flx; )} />;\n`,
    });
    const codes = report.findings.filter((one) => one.line === 3).map((one) => String(one.code));
    expect(codes.sort()).toEqual(["2353", "unknown-value"]);
  });

  test("two files each report their own", () => {
    const report = check({
      "One.tsx": `const a = <div className={@@( dsiplay: flex; )}>x</div>;\nexport default a;\n`,
      "Two.tsx": `const b = <div className={@@( positon: absolute; )}>x</div>;\nexport default b;\n`,
    });

    expect(report.findings).toHaveLength(2);
    expect(report.findings.map((f) => f.file.replace(/.*\//, "")).sort()).toEqual(["One.tsx", "Two.tsx"]);
  });
});

describe("the CSS rules, beside the type errors", () => {
  /**
   * Two kinds of finding in one list on purpose: an author reads a FILE, not a tool, and a property
   * typo beside a type error is one list of things to fix.
   */
  test("a fault only the rules can see is reported", () => {
    const report = check({
      "Card.tsx": `const a = (\n  <div className={@@(\n    display: flexx;\n  )}>x</div>\n);\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("unknown-value");
    expect(report.findings[0].line).toBe(3);
    expect(report.findings[0].message).toContain("Did you mean `flex`?");
  });

  test("both kinds arrive in the order a person reads the file", () => {
    const report = check({
      "Card.tsx": `const n: number = "no";\nconst a = (\n  <div className={@@(\n    display: flexx;\n  )}>x</div>\n);\nexport default [n, a];\n`,
    });

    expect(report.findings.map((finding) => [finding.line, finding.code])).toEqual([
      [1, 2322],
      [4, "unknown-value"],
    ]);
  });

  /**
   * `TS2353` is *"does not exist in type"*, which is exactly what `unknown-property` says — and the
   * rule says it with the near miss the compiler cannot offer, because a quoted object key gets no
   * suggestion. Measured before this: `flex-dirction` came back twice, once usefully.
   */
  test("and the compiler's word is dropped where a rule of ours said it better", () => {
    const report = check({
      "Card.tsx": `const a = (\n  <div className={@@(\n    flex-dirction: row;\n  )}>x</div>\n);\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("unknown-property");
    expect(report.findings[0].message).toContain("flex-direction");
  });

  /**
   * **AND IT ONLY LOOKED AT ONE RULE**, so a `//` comment came back twice.
   *
   * The filter above asks whether an `unknown-property` finding sits at that character. Every other
   * rule that speaks where TypeScript also refuses the key left the author with two errors for one
   * mistake — and the compiler's is the worse one. Measured:
   *
   *     line-comment: CSS has no `//` comment — … Write a block comment instead.
   *     TS2353: … and '"// the palette is in flux\n  gap"' does not exist in type 'CssBlockShape'.
   *
   * The second quotes the comment and the NEXT property mashed together as a key, with the newline
   * spelt out. It is unactionable beside a message that says exactly what to do.
   *
   * The principle in the note above was already right — *"the same fault at the same character is
   * the same fault"* — and only the filter was narrow. Swept across twelve faults, this is the one
   * that doubled, which is why it is a widening of the same rule rather than a case for `//`.
   */
  test("a line comment is reported once, by the rule that explains it", () => {
    const report = check({
      "Card.tsx": `const a = @@(\n  color: red;\n  // the palette is in flux\n  gap: 8px;\n);\nexport default a;\n`,
    });

    expect(report.findings.map((finding) => finding.code)).toEqual(["line-comment"]);
  });

  /**
   * A descriptor that is not one — named ONCE, by us.
   *
   * It used to be the compiler's alone: `DESCRIPTORS` was a near-miss search, and `nope` is near
   * nothing, so no rule claimed it. Since review pass 6 `unknown-property` reports a name CSS does
   * not have whether or not it has a suggestion, because the BUILD runs no TypeScript and a typo
   * compiled — so the rule speaks and `inOrder` drops the compiler's `TS2353` on the line.
   *
   * What the count is protecting is unchanged: one fault, one report.
   */
  test("a descriptor that is not one is reported once, by the rule", () => {
    const report = check({
      "Face.tsx": `const f = @@font-face(\n  src: url(a.woff2);\n  nope: 1;\n);\nexport default f;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("unknown-property");
    expect(report.findings[0].message).toContain("font-face");
    expect(report.findings[0].line).toBe(3);
  });
});

describe("a block that cannot be read at all", () => {
  /**
   * A refusal is a syntax error, and a compiler does not type-check a program it could not parse.
   * Carrying on would mean serving `tsc` either the unreadable file — a cascade of parse errors
   * nobody wrote — or a stub, which turns one real fault into a screen of "has no exported member".
   */
  test("is reported alone, and nothing is type-checked", () => {
    const report = check({
      "Card.tsx": `const n: number = "no";\nconst a = <div className={@@(\n  $(name): 24px;\n)}>x</div>;\nexport default [n, a];\n`,
    });

    expect(report.refused).toBe(true);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe(0);
    expect(report.findings[0].line).toBe(3);
    expect(report.findings[0].message).toContain("a hole cannot be a whole declaration");
  });
});

describe("a setup that would otherwise pass silently", () => {
  /**
   * The preamble declares the helper against `CssBlockShape`. If that cannot be resolved — the
   * package not installed, `paths` not set, the export renamed — every block becomes `any` and
   * NOTHING is checked. Dropping the one diagnostic that says so, the way every other scaffolding
   * diagnostic is dropped, would turn a broken setup into a passing run.
   */
  test("a block shape that does not resolve is reported, not dropped", () => {
    // CORRECT css, so the only finding can be the setup fault. It used to hold `dsiplay`, which the
    // types alone reported; since pass 6 the RULE reports a plain property name too — so the block
    // would carry a fault of its own and the count would stop being about the setup.
    const report = checkProject(
      project({ "Card.tsx": `const a = <div className={@@( display: flex; )}>x</div>;\nexport default a;\n` }, null),
    );

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("@ramonda/css/properties");
    expect(report.findings[0].line).toBe(1);
  });

  test("an export that is not there is reported the same way", () => {
    const root = mkdtempSync(join(tmpdir(), "ramonda-css-"));
    projects.push(root);
    writeFileSync(join(root, "empty.ts"), "export const nothing = 1;\n");

    const report = checkProject(
      project(
        { "Card.tsx": `const a = <div className={@@( display: flex; )}>x</div>;\nexport default a;\n` },
        join(root, "empty.ts"),
      ),
    );

    // Six, because the virtual file names six things from that module — the block's shape, what a
    // block IS, composition's two, what a hole in a value must be, and `CssGlobal`, the keywords a
    // narrowed value also takes (§13). Each missing one is its own setup fault, and each is reported.
    //
    // It was six once before, and `$` was the sixth. The fallback is written inline now rather than
    // imported, so that no module has to export a `$` — an export is an auto-import suggestion, and
    // a user met `import { $ } from "@ramonda/css/properties"` offered beside their own generated one.
    expect(report.findings).toHaveLength(6);
    expect(report.findings.map((one) => one.message).join(" ")).toContain("CssBlockShape");
  });

  test("and it is reported once, whatever the project's size", () => {
    const files: Record<string, string> = {};
    for (let n = 0; n < 4; n++)
      files[`C${n}.tsx`] = `const a${n} = <div className={@@( display: flex; )}>x</div>;\nexport default a${n};\n`;

    const report = checkProject(project(files, null));

    expect(report.findings).toHaveLength(1);
  });
});

describe("the configuration itself", () => {
  test("a tsconfig that is not there is a finding, not a crash", () => {
    const report = checkProject(join(tmpdir(), "ramonda-css-nothing-here", "tsconfig.json"));

    expect(report.refused).toBe(true);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("Cannot read file");
  });

  test("a diagnostic with no file at all is still a reason to fail", () => {
    const root = mkdtempSync(join(tmpdir(), "ramonda-css-"));
    projects.push(root);
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { types: ["nothing-is-here"] }, include: ["src"] }),
    );

    const report = checkProject(join(root, "tsconfig.json"));

    expect(report.refused).toBe(false);
    expect(report.findings[0].message).toContain("nothing-is-here");
    expect(report.findings[0].file).toMatch(/tsconfig\.json$/);
  });

  test("a tsconfig that names an option that does not exist is reported", () => {
    const root = mkdtempSync(join(tmpdir(), "ramonda-css-"));
    projects.push(root);
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { target: "NOPE" }, include: ["src"] }),
    );

    const report = checkProject(join(root, "tsconfig.json"));

    expect(report.refused).toBe(true);
    // The compiler's own words, not ours — a configuration fault is still a reason to fail.
    expect(report.findings[0].message).toContain("--target");
  });
});

/**
 * A named site — `@@keyframes( … )`, `@@font-face( … )`, `@@property( … )` — through a real program.
 *
 * These are the blocks that are not a list of properties, and the whole reason they get their own
 * surfaces: `src` is not a property, `from` is not a selector, and typing either against the
 * property map would report correct CSS on every line. What is asserted here is that each body is
 * checked against its OWN vocabulary, and that a descriptor a rule cannot be written for — one that
 * is simply missing — is caught by the type instead.
 */
describe("a named site", () => {
  test("frames hold ordinary properties, and a typo in one is reported at its own line", () => {
    const report = check({
      "Slide.tsx": `export const slide = @@keyframes(\n  from { opacity: 0; }\n  to { opacty: 1; }\n);\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].line).toBe(3);
    expect(report.findings[0].message).toContain("opacity");
  });

  test("and a right one reports nothing", () => {
    const report = check({
      "Slide.tsx": `export const slide = @@keyframes(\n  from { opacity: 0; transform: translateY(4px); }\n  to { opacity: 1; }\n);\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("a font face is checked against its descriptors, not against the properties", () => {
    const report = check({
      "Face.tsx": `export const brand = @@font-face(\n  font-family: "Brand";\n  src: url("/brand.woff2") format("woff2");\n  font-display: swap;\n);\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /** The one a rule could not ask: nothing is wrong on any line, and the whole rule loads nothing. */
  test("a font face with no `src` is reported, because the descriptor is required", () => {
    const report = check({
      "Face.tsx": `export const brand = @@font-face(\n  font-family: "Brand";\n);\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("src");
  });

  test("a descriptor typo is reported like a property typo", () => {
    const report = check({
      "Face.tsx": `export const brand = @@font-face(\n  font-familly: "Brand";\n  src: url("/brand.woff2");\n);\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].line).toBe(2);
    expect(report.findings[0].message).toContain("font-family");
  });

  /** Measured in Chromium: without `inherits` the rule does not appear in `cssRules` at all. */
  test("a registered property with no `inherits` is reported, because the browser drops the rule", () => {
    const report = check({
      "Angle.tsx": `export const angle = @@property(\n  syntax: "<angle>";\n  initial-value: 45deg;\n);\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("inherits");
  });

  test("and a complete one reports nothing", () => {
    const report = check({
      "Angle.tsx": `export const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 45deg;\n);\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * What the BINDING is worth, which is the other half of registering a property.
   *
   * A registered property's name is generated, so it already works as a key; what it could not do
   * until now is carry the kind its own `syntax` declared. `never` — what every named site returned
   * — is assignable to everything, so a wrong setter passed and nothing said so. The assertion is a
   * FAULT rather than a silence, because a silence is also what a broken surface gives.
   */
  test("its binding carries the kind its syntax declared", () => {
    const report = check({
      "Angle.tsx":
        `import type { CssVar } from "@ramonda/css/properties";
` +
        `const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\n` +
        `export const ok: CssVar<"angle"> = angle;
`,
    });

    expect(report.findings).toEqual([]);
  });

  test("and a setter of another kind is refused on the line that wrote it", () => {
    const report = check({
      "Angle.tsx":
        `import type { CssVar } from "@ramonda/css/properties";
` +
        `const angle = @@property(
  syntax: "<angle>";
  inherits: false;
  initial-value: 0deg;
);
` +
        `export const bad: CssVar<"length"> = angle;
`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].line).toBe(7);
  });

  /** `"*"` declares no kind, so its name takes what CSS itself would — and refuses nothing. */
  test("a property whose syntax is `*` binds a name of no particular kind", () => {
    const report = check({
      "Any.tsx":
        `import type { CssVar } from "@ramonda/css/properties";
` +
        `const any = @@property(
  syntax: "*";
  inherits: false;
);
` +
        `export const ok: CssVar<"any"> = any;
`,
    });

    expect(report.findings).toEqual([]);
  });

  test("a property whose syntax is `*` needs no initial value", () => {
    const report = check({
      "Any.tsx": `export const any = @@property(\n  syntax: "*";\n  inherits: false;\n);\n`,
    });

    expect(report.findings).toEqual([]);
  });
});

/**
 * A reference to a named site, through the type checker.
 *
 * The transform writes these in at build time, and the check has to read the file the same way or it
 * reports a fault the build does not have — `$(angle): 45deg` is a hole in a property name, which
 * is refused everywhere except here.
 */
describe("a reference to a named site", () => {
  test("reading one in a value is not a fault", () => {
    const report = check({
      "Card.tsx": `const slide = @@keyframes(\n  from { opacity: 0; }\n);\nconst card = @@( animation: $(slide) 3s; );\nexport { card };\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("and setting a registered property by name is not either", () => {
    const report = check({
      "Card.tsx": `const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\nconst card = @@( $(angle): 45deg; );\nexport { card };\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("while a hole in a name that stands for nothing is still reported", () => {
    const report = check({
      "Card.tsx": `const card = @@( $(whatever): 45deg; );\nexport { card };\n`,
    });

    expect(report.findings.length).toBeGreaterThan(0);
  });

  /**
   * ONE DECLARED IN ANOTHER MODULE, which is the shape a shared theme has and the shape this refused.
   *
   * The reference reader is injected — `Imported.read` — and its own note says why: "a virtual file
   * that resolved less than the build would type-check an expression the build never emits, and
   * report a name the author was right to write." Both halves of this command are in that note, and
   * only one of them obeyed it. `checkedSource` was given the reader; `virtualFile` was not, so the
   * type half resolved less than the build.
   *
   * Measured through the real command, on a file that compiles: *1 block(s) could not be read, so
   * nothing was checked*, and a message that says the name must be "declared in this file" — which it
   * is, in the file next to it. A project with a shared token could not run the check at all.
   */
  const THEME = `export const accent = @@property(\n  syntax: "<color>";\n  inherits: false;\n  initial-value: #10b981;\n);\n`;

  test("one imported from another module reads in a value", () => {
    const report = check({
      "theme.ts": THEME,
      // The setter is here because a property read and set by nothing is its own finding now — see
      // `registered-never-set`. What this test is about is the READ resolving across the module.
      "Card.tsx":
        `import { accent } from "./theme";\nconst card = @@( color: var($(accent)); );\n` +
        `export const tint = (value: string) => ({ [accent]: value });\nexport { card };\n`,
    });

    expect(report.refused).toBe(false);
    expect(report.findings).toEqual([]);
  });

  test("and sets a registered property by name, which only resolving makes legal", () => {
    const report = check({
      "theme.ts": THEME,
      "Card.tsx": `import { accent } from "./theme";\nconst card = @@( $(accent): #f05; );\nexport { card };\n`,
    });

    expect(report.refused).toBe(false);
    expect(report.findings).toEqual([]);
  });

  /**
   * A property every block READS and nothing SETS, which with the hole gone is the mistake this
   * door makes possible — see `registeredNeverSet`.
   */
  test("one read by a block and set by nothing is reported on its own declaration", () => {
    const report = check({
      "Card.tsx":
        `const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\n` +
        `const card = @@( transform: rotate(var($(angle))); );\nexport { card };\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("registered-never-set");
    expect(report.findings[0].line).toBe(1);
    expect(report.findings[0].message).toContain("`angle`");
  });

  test("a block setting it is a set, so nothing is reported", () => {
    const report = check({
      "Card.tsx":
        `const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\n` +
        `const card = @@( $(angle): 45deg; transform: rotate(var($(angle))); );\nexport { card };\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * ANY reference in TypeScript is a set, and the bar is that low on purpose: the binding is a
   * string, so it reaches a setter through any expression a person can write, and a narrower test
   * would be a false report on working code.
   */
  test("a reference anywhere in the program is a set, wherever it was written", () => {
    const report = check({
      "theme.ts": `export const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\n`,
      "Card.tsx":
        `import { angle } from "./theme";\n` +
        `const card = @@( transform: rotate(var($(angle))); );\n` +
        `export const at = (deg: string) => ({ [angle]: deg });\nexport { card };\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("and one read across modules with no reference at all is still reported, on the module that declares it", () => {
    const report = check({
      "theme.ts": `export const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\n`,
      "Card.tsx": `import { angle } from "./theme";\nconst card = @@( transform: rotate(var($(angle))); );\nexport { card };\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("registered-never-set");
    expect(report.findings[0].file).toContain("theme.ts");
  });

  /**
   * **Both escapes, asserted rather than claimed.** This rule is an error like every other and is
   * wrong about one real shape — a library exporting a property for its consumers to set — so a
   * project that meets that shape needs a way out that works.
   */
  test("a directive on the line above the declaration silences it", () => {
    const report = check({
      "Card.tsx":
        `// ramonda-css-ignore a consumer of this package sets it\n` +
        `export const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\n` +
        `const card = @@( transform: rotate(var($(angle))); );\nexport { card };\n`,
    });

    expect(report.findings).toEqual([]);
    expect(report.exempted).toHaveLength(1);
  });

  test("and so does turning the rule off in the config", () => {
    const report = check({
      "Card.tsx":
        `export const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\n` +
        `const card = @@( transform: rotate(var($(angle))); );\nexport { card };\n`,
      "ramonda.css.ts": `export default { rules: { "registered-never-set": "off" } };\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * **ANY reference in TypeScript is a set, and the bar is that low on purpose.**
   *
   * The binding is a string, so it reaches a setter through any expression a person can write.
   * Narrowing to `style={{ [name]: … }}` or to `toStyle` would have to follow all of them, and the
   * one it missed would be a false report on working code — which is the failure a checker does not
   * survive. Swept here rather than argued: seven shapes, all quiet.
   */
  test.each([
    ["set through `style`", `export const at = (v: string) => ({ [angle]: v });\n`],
    [
      "handed to a helper",
      `declare function spin(n: string, d: number): void;\nexport const go = () => spin(angle, 45);\n`,
    ],
    ["kept in a class field", `export class C { name = angle; }\n`],
    ["put in an array", `export const all = [angle];\n`],
    ["put in a nested object", `export const m = { a: { b: angle } };\n`],
  ])("a property %s is not reported", (_what, extra) => {
    const report = check({
      "Card.tsx":
        `const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\n` +
        `const card = @@( transform: rotate(var($(angle))); );\nexport { card };\n` +
        extra,
    });

    expect(report.findings.map((one) => one.code)).not.toContain("registered-never-set");
  });

  /**
   * And a RE-EXPORT is the documented false report rather than a new one: naming a property on its
   * way out is how a library hands one to consumers this program cannot see, and it is the same
   * shape as a theme module that declares and exports one. Pinned so the answer is a decision rather
   * than an accident; both escapes are asserted above.
   */
  test("a re-export is still reported, which is the one shape this rule is wrong about", () => {
    const report = check({
      "theme.ts": `export const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\n`,
      "Card.tsx":
        `import { angle } from "./theme";\n` +
        `const card = @@( transform: rotate(var($(angle))); );\nexport { card, angle };\n`,
    });

    expect(report.findings.map((one) => one.code)).toContain("registered-never-set");
  });

  /** Read by nothing is not this rule's business — it says the value never ARRIVES, not that it is unused. */
  test("one nothing reads is not reported, because nothing is waiting for a value", () => {
    const report = check({
      "Card.tsx": `const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\nexport { angle };\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /** And a name no module exports is still a hole, so the fault it really is comes back. */
  test("a name the imported module does not export is still reported", () => {
    const report = check({
      "theme.ts": THEME,
      "Card.tsx": `import { missing } from "./theme";\nconst card = @@( $(missing): #f05; );\nexport { card };\n`,
    });

    expect(report.findings.length).toBeGreaterThan(0);
  });
});

/**
 * What has to stay at the TOP of the author's file, because TypeScript reads it there or not at all.
 *
 * The virtual file writes a `declare` in front of the author's text, and that used to go before
 * everything — including the leading comments, which is where two directives live and are the only
 * place they work:
 *
 * | written | what happened |
 * |---|---|
 * | `// @ts-nocheck` | ignored — every error in a file the author switched off came back |
 * | `/// <reference types="…" />` | **dropped**, so the types it pulls in were missing and the check reported code that is fine |
 *
 * Both are false reports, which is the one failure a checker does not survive. The leading trivia is
 * copied first now and the `declare` goes after it, at the start of the line the author's first
 * statement was already on — so the line numbers are the same and the directives are still first.
 */
describe("a file whose first lines are directives", () => {
  test("`@ts-nocheck` switches the file off, block and all", () => {
    const report = check({
      "Card.tsx": `// @ts-nocheck\nconst n: number = "no";\nconst a = <div className={@@( display: flex; )}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("and it does not switch off a file that never asked", () => {
    const report = check({
      "Card.tsx": `const n: number = "no";\nconst a = <div className={@@( display: flex; )}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
  });

  /**
   * OUTSIDE `include`, or the test proves nothing: a `.d.ts` beside the sources is in the program
   * anyway, and the first version of this passed with the reference already broken.
   */
  test("a triple-slash reference still pulls its types in", () => {
    const report = check({
      "../outside/globals.d.ts": `declare const PLANTED: string;\n`,
      "Card.tsx": `/// <reference path="../outside/globals.d.ts" />\nconst a = <div className={@@( display: flex; )}>{PLANTED}</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("a licence header above a block does not move anything", () => {
    const report = check({
      "Card.tsx": `/*\n * Copyright somebody.\n */\nconst a = <div className={@@(\n  dsiplay: flex;\n)}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].line).toBe(5);
  });
});

/**
 * Composition, through a real program — the two new places an author can be wrong.
 *
 * Both are caught by a TYPE rather than by a rule of ours, which means TypeScript's own message at
 * the author's own position and no diagnostic to write. And what the block already had must survive:
 * a typo inside `when` is the same `TS2561` it is outside one.
 */
describe("a conditional group", () => {
  test("an ordinary condition is not a fault", () => {
    const report = check({
      "Card.tsx": `class C {\n  off = false;\n  r() {\n    return <div className={@@( cursor: pointer; when $(this.off) { cursor: not-allowed; } )}>x</div>;\n  }\n}\nexport default C;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("and so is one that may be missing, which is the shape a prop has", () => {
    const report = check({
      "Card.tsx": `declare const maybe: { a: 1 } | undefined;\nconst a = <div className={@@( when $(maybe) { opacity: 0.5; } )}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /** A condition that can never be false is a group that can never be off. */
  test.each([
    [
      "a method that was not called",
      `class C { off() {} r() { return <div className={@@( when $(this.off) { opacity: 0.5; } )}>x</div>; } }`,
    ],
    ["an object", `declare const o: { a: 1 };\nconst a = <div className={@@( when $(o) { opacity: 0.5; } )}>x</div>;`],
    [
      "a promise",
      `declare const p: Promise<number>;\nconst a = <div className={@@( when $(p) { opacity: 0.5; } )}>x</div>;`,
    ],
    // **Measured and MISSED before this line existed.** The check asked whether the type was an
    // object, and a literal is not one — so every one of these passed while never being false.
    [
      "a string literal",
      `declare const s: "yes";\nconst a = <div className={@@( when $(s) { opacity: 0.5; } )}>x</div>;`,
    ],
    [
      "a union of them",
      `declare const s: "a" | "b";\nconst a = <div className={@@( when $(s) { opacity: 0.5; } )}>x</div>;`,
    ],
    [
      "a union of numbers",
      `declare const n: 1 | 2;\nconst a = <div className={@@( when $(n) { opacity: 0.5; } )}>x</div>;`,
    ],
    [
      "a template type that cannot be empty",
      `declare const t: \`x\${string}\`;\nconst a = <div className={@@( when $(t) { opacity: 0.5; } )}>x</div>;`,
    ],
    [
      "an array, which is an object wearing a length",
      `declare const xs: number[];\nconst a = <div className={@@( when $(xs) { opacity: 0.5; } )}>x</div>;`,
    ],
  ])("%s is reported, because it is always truthy", (_what, code) => {
    const report = check({ "Card.tsx": `${code}\nexport {};\n` });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toMatch(/always truthy/);
  });

  /**
   * What must stay allowed, because truthiness is the QUESTION rather than an accident.
   *
   * `when` is a `when`, and a condition that can be false is a condition. Requiring `boolean` would
   * refuse `items.length`, which is exactly the shape a person reaches for — so the type refuses
   * only what can never be off, and lets everything else through.
   */
  test.each([
    ["a boolean", "declare const b: boolean;", "b"],
    ["one that may be missing", "declare const b: boolean | undefined;", "b"],
    ["a number, because 0 is false", "declare const n: number;", "n"],
    ["a length, which is the usual reason", "declare const xs: number[];", "xs.length"],
    ["a string, because empty is false", "declare const s: string;", "s"],
    ["an object that may be missing", "declare const o: { a: 1 } | undefined;", "o"],
    ["a comparison", "declare const n: number;", "n > 2"],
  ])("%s is allowed", (_what, declare, expression) => {
    const report = check({
      "Card.tsx": `${declare}\nconst a = <div className={@@( when $(${expression}) { opacity: 0.5; } )}>x</div>;\nexport {};\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("a typo inside a group is the same fault it is outside one", () => {
    const report = check({
      "Card.tsx": `declare const c: boolean;\nconst a = <div className={@@(\n  when $(c) {\n    dsiplay: flex;\n  }\n)}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].line).toBe(4);
    expect(report.findings[0].message).toContain("display");
  });

  /**
   * **The condition is its own element, not an argument wrapping the group**, and this is the test
   * that decided it: measured, writing the group as `__when(condition, [ … ])` meant a wrong
   * condition HID every fault under it — the failed inference degrades the whole call.
   */
  test("a wrong condition does not hide the faults under it", () => {
    const report = check({
      "Card.tsx": `declare const o: { a: 1 };\nconst a = <div className={@@(\n  when $(o) {\n    dsiplay: flex;\n    colr: red;\n  }\n)}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(3);
    expect(report.findings.map((one) => one.line)).toEqual([3, 4, 5]);
  });
});

describe("a spread", () => {
  test("of a block is not a fault", () => {
    const report = check({
      "Card.tsx": `const base = @@( display: flex; );\nconst a = <div className={@@( ...$(base); opacity: 0.5; )}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("of something that is not a block is reported", () => {
    const report = check({
      "Card.tsx": `declare const plain: { color: string };\nconst a = <div className={@@( ...$(plain); )}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toMatch(/style block/);
  });

  test("and the fault lands on the expression the author wrote", () => {
    const report = check({
      "Card.tsx": `declare const plain: string;\nconst a = <div className={@@(\n  display: flex;\n  ...$(plain);\n)}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings[0].line).toBe(4);
  });
});

/**
 * What a block's own binding LOOKS like when you hover it.
 *
 * The virtual file's helper returned `never`, which is assignable everywhere and so never got in the
 * way — and read, in an editor, as *this is nothing*. A binding holding a block is the one thing an
 * author points at to ask what a block IS, so the answer has to be the value the `css` prop takes.
 *
 * Branded, and that is not decoration: a hand-written object with the same three fields is not a
 * compiled block. It has no map behind it, so spreading one would compose nothing — quietly, which
 * is the failure this package keeps finding.
 */
/**
 * WHAT A HOLE MAY EVALUATE TO, asked of the hole rather than of the property it sits in.
 *
 * `types.ts` excludes `undefined` on purpose and says why: measured against a real server render, a
 * hole that is `undefined` on the server and a value on the client is repaired silently, and the
 * other direction is reported as a divergence and **not** repaired. Two paths let it back in.
 *
 * - `CssBlockShape` is a `Partial`, and optionality puts `| undefined` back on every property. So
 *   `color: $(maybe)` passed — for the 424 properties whose type is `CssValue`. The 127 closed ones
 *   caught it by accident, because they refuse a bare `string` too.
 * - A value that is TEXT AND HOLES is written as a template literal, which accepts anything at all.
 *   Nothing here was checked: not `undefined`, not `null`, not an object, not a function's `void`.
 *
 * The user asked for this in as many words: a hole may not be nullable, so a fallback has to be
 * written. `exactOptionalPropertyTypes` was measured first and refused — it also reports the
 * author's own ordinary code, which would be a false report under their own settings.
 */
/**
 * A RUNTIME VALUE IN A DECLARATION, WHICH NOTHING TAKES ANY MORE.
 *
 * This used to be a long section about what a hole may evaluate to — `undefined` refused, a number
 * accepted, a colour the author typed as one accepted. All of it went with the hole. What is left
 * is the one answer, given once wherever the hole is written, with both replacements named.
 *
 * **The compiler's own word about the expression is dropped**, which is the half that had to be
 * built: `__val` still constrains a hole to `CssValue`, so a bad one produced `TS2345` beside the
 * rule. An author who acted on that message would have typed the expression correctly and still
 * had the finding. See `inOrder`.
 */
describe("a runtime value in a declaration", () => {
  const held = (declaration: string, head = "") =>
    check({ "Card.tsx": `${head}const a = <div className={@@(\n  ${declaration}\n)}>x</div>;\nexport default a;\n` });

  test.each([
    ["a whole value", "  color: $(brand);", "declare const brand: string;\n"],
    ["part of one", "  border-left: $(w) solid red;", "declare const w: string;\n"],
    ["a custom property's value", "  --brand: $(brand);", "declare const brand: string;\n"],
    ["one inside a nested rule", "  &:hover { color: $(brand); }", "declare const brand: string;\n"],
  ])("%s is reported, once, on the hole the author wrote", (_what, declaration, head) => {
    const report = held(declaration, head);

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("hole-not-allowed");
    expect(report.findings[0].line).toBe(3);
  });

  /**
   * **One finding, not two.** Both of these are also a type error — `undefined` and an object are
   * not `CssValue` — and the compiler reports each on the same expression. The rule speaks and the
   * type is dropped, because the fix is to delete the hole either way.
   */
  test.each([
    ["undefined", "  color: $(maybe);", "declare const maybe: string | undefined;\n"],
    ["an object", "  color: $(obj);", "declare const obj: { a: number };\n"],
  ])("%s is one finding, ours, and not the compiler's as well", (_what, declaration, head) => {
    const report = held(declaration, head);

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("hole-not-allowed");
  });

  /** The message sends a person to both doors, because which one applies is theirs to know. */
  test("the message names `match` and `@@property`", () => {
    const [only] = held("  color: $(brand);", "declare const brand: string;\n").findings;

    expect(only.message).toContain("match");
    expect(only.message).toContain("@@property");
  });

  /**
   * What is NOT a runtime value, though it has braces. Each of these chooses between whole rules or
   * names something the compiler resolves to text, and none puts a value on an element.
   */
  test("a hole in a condition is still any expression at all", () => {
    expect(held("  when $(on) { color: red; }", "declare const on: boolean;\n").findings).toEqual([]);
  });

  test("a match chooses between classes, so it is not one", () => {
    const report = held(
      "  color: match $(tone) {\n    hot => red;\n    _ => blue;\n  };",
      'declare const tone: "hot" | "cold";\n',
    );

    expect(report.findings).toEqual([]);
  });

  test("and a registered property, read and set by name", () => {
    const report = check({
      "Card.tsx":
        `const angle = @@property(\n  syntax: "<angle>";\n  inherits: false;\n  initial-value: 0deg;\n);\n` +
        `const a = <div className={@@( $(angle): 45deg; transform: rotate(var($(angle))); )}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });
});

/**
 * WHAT THE EDITOR AND THE BUILD MUST AGREE ABOUT.
 *
 * Three shapes were green here and refused by `transform`, which is the worst arrangement of the
 * two: the check a person runs says yes and the build that runs later says no.
 *
 * Two were refusals the transform made on its own, where `checkBlock` is the seam both paths read —
 * the same gap, one rule earlier, that let a `@property` inside a block reach a real Vite build. The
 * third was the reverse: `div { … }` is legal CSS the build compiles, and the editor called it a
 * `TS2353`, because the virtual file wrote the author's prelude as the object key while `flatten`
 * had already decided a prelude naming no parent means `& div`.
 */
describe("the editor and the build, on the same file", () => {
  test.each([
    [
      "a spread inside a selector",
      "const base = @@( color: red; );\nconst a = <div className={@@(\n  &:hover { ...$(base); }\n)}>x</div>;\nexport default a;\n",
      "spread-out-of-place",
    ],
    [
      "a spread inside a `@media`",
      "const base = @@( color: red; );\nconst a = <div className={@@(\n  @media print { ...$(base); }\n)}>x</div>;\nexport default a;\n",
      "spread-out-of-place",
    ],
    [
      "a hole inside `@@keyframes`",
      "declare const w: number;\nconst k = @@keyframes(\n  from { opacity: $(w); }\n);\nexport default k;\n",
      "hole-in-a-named-block",
    ],
  ])("%s is reported here too, not only at build", (_what, source, rule) => {
    const report = check({ "Card.tsx": source });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe(rule);
  });

  test.each([
    ["a bare element selector", "  div { color: red; }"],
    ["a class selector", "  .title { color: red; }"],
    ["a descendant of a pseudo", "  &:hover div { color: red; }"],
    ["a spread at the top level", "  ...$(base);"],
    ["a spread inside `if`, which changes no key", "  when $(on) { ...$(base); }"],
  ])("%s is accepted here, as the build accepts it", (_what, body) => {
    const report = check({
      "Card.tsx":
        `const base = @@( color: red; );\ndeclare const on: boolean;\ndeclare const w: number;\n` +
        `const a = <div className={@@(\n${body}\n)}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /**
   * A `@@name( … )` whose name is not one this compiles, and a named block holding composition.
   *
   * Both were refused by the build and by nothing else, and both came back as SOMETHING ELSE. A
   * misspelt name had no surface, so the ordinary block check took over and reported `from { … }` as
   * a nested rule; and `when` inside `@@keyframes` was reported as *`if ( 0 )` is not a keyframe*.
   * A wrong message is worse than none — it sends a person to the wrong line.
   */
  test.each([
    [
      "a misspelt at-name",
      "const k = @@keyfrmes(\n  from { opacity: 0; }\n);\nexport default k;\n",
      "unknown-named-block",
      "Did you mean `@@keyframes( … )`?",
    ],
    [
      "`if` inside a named block",
      "declare const on: boolean;\nconst k = @@keyframes(\n  when $(on) { from { opacity: 0; } }\n);\nexport default k;\n",
      "composition-in-a-named-block",
      "cannot hold `when`",
    ],
    [
      "a spread inside a named block",
      'declare const base: never;\nconst f = @@font-face(\n  font-family: "Brand";\n  src: url("/b.woff2");\n  ...$(base);\n);\nexport default f;\n',
      "composition-in-a-named-block",
      "cannot hold a spread",
    ],
  ])("%s is reported once, and about itself", (_what, source, rule, says) => {
    const report = check({ "Card.tsx": source });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe(rule);
    expect(report.findings[0].message).toContain(says);
  });

  /** And a typo inside a bare selector is still the typo it was — the key changed, not the check. */
  test("a property typo inside a bare selector is still caught", () => {
    const report = check({
      "Card.tsx": `const a = <div className={@@(\n  div { colr: red; }\n)}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("color");
  });
});

/**
 * A `var()` reading a name nothing in the PROJECT sets, which only this command and a build can see.
 *
 * `variable-read-by-another-name` guesses at it from inside one block: it speaks when a read is a
 * few edits from a name the SAME block sets. That made it blind to a name set three components away
 * and loud whenever a project's global name resembled a local one — the report this came from.
 *
 * Reported as a finding at the name's own position, not as a refusal: a refusal means the parser
 * could not read a block, and saying that about a name that reads perfectly well sends a person
 * looking at the wrong thing.
 */
describe("a variable nothing in the project sets", () => {
  test("is reported, at the name and with every way to fix it", () => {
    const report = check({
      "Card.tsx": `const a = <div className={@@(\n  color: var(--brand);\n)}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].code).toBe("custom-property-not-set");
    expect(report.findings[0].line).toBe(2);
    expect(report.findings[0].column).toBe(14);
    expect(report.findings[0].message).toContain("nothing in this build sets `--brand`");
    expect(report.findings[0].message).toContain("fallback");
  });

  test("a name ANOTHER file sets is fine, which is why this is asked here at all", () => {
    const report = check({
      "Theme.tsx": `const t = <div className={@@(\n  --brand: #10b981;\n)}>x</div>;\nexport default t;\n`,
      "Card.tsx": `const a = <div className={@@(\n  color: var(--brand);\n)}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test.each([
    ["the same block sets it", "  --brand: #10b981;\n  color: var(--brand);"],
    ["a fallback says it may be absent", "  color: var(--brand, #10b981);"],
    ["a `@@property` registers it", ""],
  ])("%s", (_what, body) => {
    const report = check({
      "Card.tsx":
        body === ""
          ? `const brand = @@property(\n  syntax: "<color>";\n  inherits: true;\n  initial-value: #10b981;\n);\n` +
            `const a = <div className={@@(\n  color: var($(brand));\n)}>x</div>;\nexport default [brand, a];\n`
          : `const a = <div className={@@(\n${body}\n)}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  /** The suggestion comes from every name in the project now, not from the one block's own. */
  test("a near miss in another file is offered", () => {
    const report = check({
      "Theme.tsx": `const t = <div className={@@(\n  --accent: #10b981;\n)}>x</div>;\nexport default t;\n`,
      "Card.tsx": `const a = <div className={@@(\n  color: var(--ackcent);\n)}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("Did you mean `--accent`?");
  });
});

/**
 * A `@container` naming a container nothing in the project names. Measured in Chromium, Firefox and
 * WebKit: `@container cardx (min-width: 20rem)` is kept and never matches when no ancestor is named
 * `cardx` — found silent by `check-engine-sweep.mjs`. The same shape as a `var()` nothing sets, and
 * asked where that is, because only the whole project knows every name.
 */
describe("a container name nothing in the project names", () => {
  const query = (name: string) =>
    `const a = <div className={@@(\n  @container ${name} (min-width: 20rem) { color: red; }\n)}>x</div>;\nexport default a;\n`;

  test("is reported, at the name and with every way to fix it", () => {
    const report = check({ "Card.tsx": query("cardx") });

    expect(report.findings.map((one) => one.code)).toEqual(["container-name-not-set"]);
    expect(report.findings[0].line).toBe(2);
    expect(report.findings[0].column).toBe(14);
    expect(report.findings[0].message).toContain("nothing in this build names a container `cardx`");
    // The advice gives the type too: a name alone never answers a size condition, in any engine.
    expect(report.findings[0].message).toContain("container: cardx / inline-size");
    expect(report.findings[0].message).toContain("externalContainerNames");
  });

  test.each([
    ["by `container-name`", "  container-name: card;\n  container-type: inline-size;"],
    ["among several", "  container-name: sidebar card;\n  container-type: inline-size;"],
    ["by the `container` shorthand", "  container: card / inline-size;"],
  ])("a name another file gives %s is fine", (_what, body) => {
    const report = check({
      "Layout.tsx": `const l = <div className={@@(\n${body}\n)}>x</div>;\nexport default l;\n`,
      "Card.tsx": query("card"),
    });

    expect(report.findings).toEqual([]);
  });

  test("a near miss in another file is offered", () => {
    const report = check({
      "Layout.tsx": `const l = <div className={@@(\n  container: sidebar / inline-size;\n)}>x</div>;\nexport default l;\n`,
      "Card.tsx": query("sidebr"),
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("Did you mean `sidebar`?");
  });

  test("a name the config says comes from elsewhere is fine", () => {
    const report = check({
      "ramonda.css.ts": `export default { externalContainerNames: ["card"] };\n`,
      "Card.tsx": query("card"),
    });

    expect(report.findings).toEqual([]);
  });

  test.each([
    ["no name at all", "  @container (min-width: 20rem) { color: red; }"],
    ["a style query", "  @container style(--theme: dark) { color: red; }"],
    ["not in front", "  @container not (width > 30em) { color: red; }"],
  ])("%s is silent", (_what, body) => {
    const report = check({ "Card.tsx": `const a = <div className={@@(\n${body}\n)}>x</div>;\nexport default a;\n` });

    expect(report.findings).toEqual([]);
  });
});

describe("the type a block has", () => {
  test("a binding holding a block is a block, not `never`", () => {
    const report = check({
      "Card.tsx":
        `const panel = @@( display: flex; );\n` +
        `const named: import("@ramonda/css/properties").CssBlock = panel;\n` +
        `export { named };\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("and it still goes where a compiled value goes", () => {
    const report = check({
      "Card.tsx": `const panel = @@( display: flex; );\nconst a = <div className={panel}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toEqual([]);
  });

  test("a hand-written object with the same fields is not one", () => {
    const report = check({
      "Card.tsx":
        `const forged = { className: "r-x", properties: [], values: [] };\n` +
        `const a = <div className={@@( ...$(forged); )}>x</div>;\nexport default a;\n`,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toMatch(/style block/);
  });
});

/**
 * WHICH config a file is checked against, which was one answer for a whole tsconfig.
 *
 * Reading it from beside the tsconfig was already better than reading it from the shell's
 * directory, and it is still the wrong unit: one tsconfig in a monorepo names files in several
 * packages, and a package's own `ramonda.css.ts` is the file the EDITOR reads for those files. Two
 * tools, one source file, two sets of units — with the author told the build agrees. Anchored on
 * the file, they cannot disagree. See `configReader`.
 */
describe("which config a file is checked against", () => {
  const SOURCE = `const a = <div className={@@(\n  padding: 1em;\n)}>x</div>;\nexport default a;\n`;

  test("each package's own, inside one project", () => {
    const report = check({
      "web/ramonda.css.ts": `export default { units: { length: ["px"] } };\n`,
      "web/Card.tsx": SOURCE,
      "admin/ramonda.css.ts": `export default { units: { length: ["px", "em"] } };\n`,
      "admin/Card.tsx": SOURCE,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].file).toMatch(/web[/\\]Card\.tsx$/);
    expect(report.findings[0].message).toContain("px");
  });

  /** And the shared one above them still governs a package that has none of its own. */
  test("the root's config, for a package that does not have one", () => {
    const report = check({
      "ramonda.css.ts": `export default { units: { length: ["px"] } };\n`,
      "web/Card.tsx": SOURCE,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].message).toContain("px");
  });
});

/**
 * A block the parser gave up on, and a file that read perfectly beside it.
 *
 * The refusal stops the TYPE check — there is no virtual file for the module it failed in, so the
 * compiler's word about anything is the confusion of a file it could not read. That reason does not
 * reach a DIFFERENT file whose block parsed: the CSS rules ran over it and what they found is as
 * true as it ever was.
 *
 * Measured before this was fixed: one unreadable block hid every other file's findings, so a typo
 * anywhere meant fixing a repository one error per run.
 */
describe("a refusal, and the files that read anyway", () => {
  const files = {
    "Card.tsx": "export const first = @@(\n  content: url(;\n);\n",
    "Other.tsx": "export const third = @@(\n  colour: red;\n);\n",
  };

  test("the refusal is reported on its own line", () => {
    const report = check(files);

    expect(report.refused).toBe(true);
    expect(report.refusals).toHaveLength(1);
    expect(report.refusals[0].file).toContain("Card.tsx");
  });

  test("and the other file's fault is reported too", () => {
    const said = check(files).findings.filter((one) => one.file.includes("Other.tsx"));

    expect(said).toHaveLength(1);
    expect(said[0].code).toBe("unknown-property");
  });

  /** The compiler's own word about the REFUSED file stays out, which is what the refusal is about. */
  test("while no TypeScript diagnostic is reported about the file that was refused", () => {
    const typed = check(files).findings.filter((one) => typeof one.code === "number" && one.code !== 0);
    expect(typed.filter((one) => one.file.includes("Card.tsx"))).toEqual([]);
  });

  /**
   * A fault only the TYPES see, in a file that read perfectly. Measured 2026-10-12: the whole type
   * check was skipped on any refusal, so `position: absolutex` beside one broken block anywhere
   * compiled clean — the docstring above promised the opposite, and its own example is a fault a
   * RULE reports, so it never showed. Found by `check-engine-sweep.mjs`.
   */
  test("and a fault only the types see, in another file, is reported", () => {
    const said = check({
      ...files,
      // A fault outside any block: `position: absolutex` is a rule's to report now (2026-12-21).
      "Typed.tsx": 'export const fourth = @@(\n  color: red;\n);\nexport const n: number = "x";\n',
    }).findings.filter((one) => one.file.includes("Typed.tsx"));
    expect(said.map((one) => one.code)).toEqual([2322]);
  });

  /** A file that IMPORTS from the refused one is not blamed for what the refusal left behind. */
  test("and a file importing from the refused one is not blamed for it", () => {
    const said = check({
      ...files,
      "Uses.tsx": 'import { first } from "./Card";\nexport const both = [first, @@( position: absolute; )];\n',
    }).findings.filter((one) => one.file.includes("Uses.tsx"));
    expect(said).toEqual([]);
  });
});

/**
 * A block a PROP can constrain — the `css` shape.
 *
 * The allow-list is an ordinary block shape used as a TYPE, so a slot is written in the vocabulary
 * a block is written in and nothing new has to be learnt. What is asserted here is not that the
 * types are clever but that the fault lands where the author can act on it: on the value, on the
 * property name, or inside the state — never on the call.
 *
 * **The last test is the one that guards everybody else.** A block in no slot at all must keep
 * taking every property there is; a slot that narrowed ordinary blocks would be a regression
 * affecting every file in every project.
 */
/**
 * **A block in a `${ … }`, which produces no site — so nothing downstream of one can see it.**
 *
 * `transform` learned this and says so where it refuses: *asked before the early return, since a
 * file whose only block is in a template finds no site at all*. `checkProject` asks AFTER — the
 * whole CSS pass sits behind `if (virtual !== undefined)` — so the rule never ran and the file went
 * to `tsc` as written. Measured, what a person got from `ramonda-css`:
 *
 *     TS1005: ')' expected.
 *     TS1003: Identifier expected.
 *     TS2322: Type '{ className: string; red: true; }' is not assignable …
 *
 * Six of them, naming neither the block nor the line — which is the sentence `block-in-a-template`
 * exists to replace, quoted from its own docstring.
 */
describe("a block inside a template literal, through the project checker", () => {
  const IN_A_TEMPLATE = "const a = <div className={`x ${@@( color: red; )}`}>y</div>;\nexport default a;\n";

  test("is reported by its own rule", () => {
    const report = check({ "Card.tsx": IN_A_TEMPLATE });

    expect(report.findings.map((one) => String(one.code))).toContain("block-in-a-template");
  });

  /**
   * And the compiler's word about the same file goes with it. The file cannot be parsed until the
   * block moves, so every syntax error in it is about the one fault already named — the same trade
   * `inOrder` makes everywhere else.
   */
  test("and the compiler's syntax errors about that file are not piled on top", () => {
    const report = check({ "Card.tsx": IN_A_TEMPLATE });
    const numbers = report.findings.filter((one) => typeof one.code === "number").map((one) => one.code);

    expect(numbers).toEqual([]);
  });
});
