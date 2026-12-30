import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { type Findings, analyzeProject } from "../analyze";
import { applyFixes } from "../fix";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const made: string[] = [];
afterEach(() => {
  for (const one of made.splice(0)) rmSync(one, { recursive: true, force: true });
});

/** A project of one file. */
function project(source: string): { file: string; config: string } {
  const folder = mkdtempSync(join(tmpdir(), "ramonda-one-answer-"));
  made.push(folder);
  const file = join(folder, "App.tsx");
  const config = join(folder, "tsconfig.json");
  writeFileSync(file, source);
  writeFileSync(
    config,
    JSON.stringify({
      extends: join(fixtures, "tsconfig.base.json"),
      compilerOptions: { paths: { "@ramonda/core": [join(fixtures, "framework.ts")] } },
      include: [".", join(fixtures, "framework.ts"), join(fixtures, "jsx-runtime.ts")],
    }),
  );
  return { file, config };
}

/** What `--fix` writes for this source, and how many reports there are before and after. */
function fixed(rule: keyof Findings, source: string): { text: string; before: number; after: number } {
  const { file, config } = project(source);
  const only = () => ({ [rule]: analyzeProject(config).findings[rule] }) as Findings;
  const first = only();
  applyFixes(first, true);
  return { text: readFileSync(file, "utf8"), before: first[rule].length, after: only()[rule].length };
}

/** A field, or fields, in a component. The text between the braces is what is compared. */
const members = (body: string) =>
  `import { Component, compute, memoized, persist, state } from "@ramonda/core";\n` +
  `import * as core from "@ramonda/core";\n` +
  `declare const mine: (value: unknown, context: unknown) => void;\n` +
  `export class Panel extends Component {${body}}\n`;
const bodyOf = (text: string) => text.slice(text.indexOf("Component {") + "Component {".length, text.lastIndexOf("}"));

describe("`@persist` beside `@state`", () => {
  test.each([
    ["on one line", " @state @persist n = 0; ", " @state n = 0; "],
    ["the other way round", " @persist @state n = 0; ", " @state n = 0; "],
    ["a line each", "\n  @persist\n  @state\n  n = 0;\n", "\n  @state\n  n = 0;\n"],
    ["last, a line each", "\n  @state\n  @persist\n  n = 0;\n", "\n  @state\n  n = 0;\n"],
    ["a comment beside it stays", "\n  @persist // kept\n  @state n = 0;\n", "\n  // kept\n  @state n = 0;\n"],
    ["no space between them", " @state@persist n = 0; ", " @state n = 0; "],
    ["through a namespace", " @core.persist @core.state n = 0; ", " @core.state n = 0; "],
    ["another decorator between them", " @state @mine @persist n = 0; ", " @state @mine n = 0; "],
  ])("%s", (_name, body, expected) => {
    const { text, before, after } = fixed("decorator-that-adds-nothing", members(body));
    expect(bodyOf(text)).toBe(expected);
    expect([before, after]).toEqual([1, 0]);
  });

  test("the report names `@persist` as the one that adds nothing, whichever comes first", () => {
    const { config } = project(members(" @persist @state a = 0; @state @persist b = 0; "));
    const found = analyzeProject(config).findings["decorator-that-adds-nothing"];
    expect(found.map((one) => `${one.member}: ${one.adds}/${one.already}`)).toEqual([
      "a: persist/state",
      "b: persist/state",
    ]);
  });
});

describe("the same decorator twice on one member", () => {
  test.each([
    ["a field", " @state @state n = 0; ", " @state n = 0; "],
    ["a line each", "\n  @compute\n  @compute\n  get n() { return 1; }\n", "\n  @compute\n  get n() { return 1; }\n"],
    ["a member whose name has a space", ' @state @state "a b" = 0; ', ' @state "a b" = 0; '],
  ])("%s", (_name, body, expected) => {
    const { text, before, after } = fixed("duplicate-decorators", members(body));
    expect(bodyOf(text)).toBe(expected);
    expect([before, after]).toEqual([1, 0]);
  });

  /** What sits between two wrappers runs between them, so taking one away can change what it sees. */
  test("is left to the reader when another decorator sits between them", () => {
    const body = " @memoized @mine @memoized pick(key: string) { return key; } ";
    const { text, before, after } = fixed("duplicate-decorators", members(body));
    expect(bodyOf(text)).toBe(body);
    expect([before, after]).toEqual([1, 1]);
  });

  test("`@catchError` twice is left alone: which handler was meant is not written down", () => {
    const source =
      `import { Component, catchError } from "@ramonda/core";\n` +
      `export class Panel extends Component { @catchError a() {} @catchError b() {} }\n`;
    expect(fixed("duplicate-decorators", source).text).toBe(source);
  });
});

const guarded = (line: string) =>
  `declare const __DEV__: boolean;\ndeclare let x: any;\ndeclare const f: (...a: unknown[]) => any, ready: boolean;\n${line}\nexport {};\n`;
const lineOf = (text: string) => text.split("\n").slice(3, -2).join("\n");

describe("a `__DEV__` guard written as an operator", () => {
  test.each([
    ["&&", "__DEV__ && f();", "if (__DEV__) f();"],
    ["a chain", "__DEV__ && ready && f();", "if (__DEV__ && ready) f();"],
    ["an `||` kept in its parentheses", "__DEV__ && (ready || x) && f();", "if (__DEV__ && (ready || x)) f();"],
    ["?: with nothing in the other arm", "__DEV__ ? f() : undefined;", "if (__DEV__) f();"],
    ["?: with `void 0`", "__DEV__ ? f() : void 0;", "if (__DEV__) f();"],
    ["the bundler's flag", "x.env && __DEV__ && f();", "if (x.env && __DEV__) f();"],
    ["over two lines", "__DEV__ &&\n  f(\n    1,\n  );", "if (__DEV__) f(\n    1,\n  );"],
    ["an assignment", "__DEV__ && (x = 1);", "if (__DEV__) (x = 1);"],
    ["in a block", "if (ready) { __DEV__ && f(); } else { f(1); }", "if (ready) { if (__DEV__) f(); } else { f(1); }"],
  ])("%s", (_name, line, expected) => {
    const { text, before, after } = fixed("dev-guard-as-an-expression", guarded(line));
    expect(lineOf(text)).toBe(expected);
    expect([before, after]).toEqual([1, 0]);
  });

  test.each([
    ["the `else` below would join the new `if`", "if (ready) __DEV__ && f(); else f(1);"],
    ["a comment would be lost", "__DEV__ && /* once */ f();"],
    ["a comment in the other arm would be lost", "__DEV__ ? f() : /* nothing */ undefined;"],
    ["the other arm does something", "__DEV__ ? f() : void f(1);"],
    ["a function would become a declaration", "__DEV__ && function () {}.call(x);"],
    ["an object would become a block", "__DEV__ && { a: f() }.a;"],
  ])("is left to the reader when %s", (_name, line) => {
    const { text, before } = fixed("dev-guard-as-an-expression", guarded(line));
    expect(lineOf(text)).toBe(line);
    expect(before).toBe(1);
  });
});
