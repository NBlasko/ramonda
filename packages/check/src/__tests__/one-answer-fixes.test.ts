import { AUTOFILL_FIELDS } from "../rules/autofill";
import { ONE_FIELD } from "../rules/autocomplete-that-fills-nothing";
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

/** A project of one file, and of a second one where a test names it. */
function project(source: string, wide?: string): { file: string; config: string } {
  const folder = mkdtempSync(join(tmpdir(), "ramonda-one-answer-"));
  made.push(folder);
  const file = join(folder, "App.tsx");
  const config = join(folder, "tsconfig.json");
  writeFileSync(file, source);
  if (wide !== undefined) writeFileSync(join(folder, "Wide.tsx"), wide);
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
function fixed(rule: keyof Findings, source: string, wide?: string): { text: string; before: number; after: number } {
  const { file, config } = project(source, wide);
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
    ["three times", " @state @state @state n = 0; ", " @state n = 0; "],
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

/** `Panel` with these members, and what it needs around it. */
const panel = (body: string, base = "Component") =>
  `import { Component, state } from "@ramonda/core";\n` +
  `declare class Held extends Component { onPick: (id: string) => void; render(): null }\n` +
  `export class Panel extends ${base} {${body}\n  n = 0;\n  render() { return null; }\n}\n`;

describe("a function that reads `this`, written in a field", () => {
  test.each([
    ["one expression", "onPick = (id: string) => this.n + id;", "onPick(id: string) { return this.n + id; }"],
    ["a body", "onPick = () => {\n    this.n = 1;\n  };", "onPick() {\n    this.n = 1;\n  }"],
    ["an object", "onPick = () => ({ n: this.n });", "onPick() { return ({ n: this.n }); }"],
    ["async", "private readonly save = async () => { await this.n; };", "private async save() { await this.n; }"],
    ["a return type", "get2 = (): number => this.n;", "get2(): number { return this.n; }"],
    ["a type parameter", "of = <T,>(x: T) => [x, this.n];", "of<T,>(x: T) { return [x, this.n]; }"],
    ["no semicolon", "onPick = () => this.n", "onPick() { return this.n; }"],
    [
      "a comment above it and in the body",
      "/** Kept. */\n  a = () => { /* kept */ this.n; };",
      "/** Kept. */\n  a() { /* kept */ this.n; }",
    ],
  ])("%s", (_name, body, expected) => {
    const { text, before, after } = fixed("arrow-fields", panel(`\n  ${body}`));
    expect(text).toBe(panel(`\n  ${expected}`));
    expect([before, after]).toEqual([1, 0]);
  });

  test.each([
    ["it does not read `this`, so it leaves the class", "format = (x: number) => x + 1;"],
    ["core binds no `#private` method", "#pick = () => this.n;"],
    ["its parameters take their types from the field's", "onPick: (id: string) => void = (id) => { this.n; id; };"],
    ["a decorator is on it", "@state onPick = () => this.n;"],
    ["it is written over", "onPick = () => this.n; swap() { this.onPick = () => 2; }"],
    ["a comment would be lost", "onPick = /* why */ () => this.n;"],
    ["it is a `function`, whose `this` is the caller's", "onPick = function (this: { n: number }) { return this.n; };"],
    ["it may be missing", "onPick? = () => this.n;"],
  ])("is left to the reader when %s", (_name, body) => {
    const source = panel(`\n  ${body}`);
    const { text, before } = fixed("arrow-fields", source);
    expect(text).toBe(source);
    expect(before).toBeGreaterThan(0);
  });

  test.each([
    [
      "its last word is a `throw`, which a method's type does not say",
      "fail = (m: string) => { this.n = 1; throw new Error(m); };",
      "",
    ],
    [
      "an interface beside the class has the member",
      "onPick = () => this.n;",
      "export interface Panel { onPick: () => number }\n",
    ],
  ])("is left to the reader when %s", (_name, body, beside) => {
    const source = panel(`\n  ${body}`) + beside;
    const { text, before } = fixed("arrow-fields", source);
    expect(text).toBe(source);
    expect(before).toBe(1);
  });

  test.each([
    [
      "every path throws",
      "fail = () => { if (this.n) { throw new Error(); } else { throw new TypeError(); } };",
      "",
      "",
    ],
    [
      "the merged interface is in a namespace with it",
      "onPick = () => this.n;",
      "namespace ui { export interface Panel { onPick: () => number }\n",
      "}\n",
    ],
  ])("is left to the reader when %s", (_name, body, before, after) => {
    const [first, ...rest] = panel(`\n  ${body}`).split("\n");
    const source = `${first}\n${before}${rest.join("\n")}${after}`;
    expect(fixed("arrow-fields", source).text).toBe(source);
  });

  test("is left to the reader when a class in another file extends this one and writes over it", () => {
    const wide = (body: string) => `import { Panel } from "./App";\nexport class Wide extends Panel { ${body} }\n`;
    const source = panel("\n  onPick = () => this.n;");
    expect(fixed("arrow-fields", source, wide("swap() { this.onPick = () => 2; }")).text).toBe(source);
    expect(fixed("arrow-fields", source, wide("swap() { this.onPick(); }")).text).not.toBe(source);
  });

  test("is left to the reader when another file adds the member to the class's type", () => {
    const source = panel("\n  onPick = () => this.n;");
    const adds = `export {};\ndeclare module "./App" { interface Panel { onPick: () => number } }\n`;
    expect(fixed("arrow-fields", source, adds).text).toBe(source);
  });

  test("a `throw` on one path only does not stop it", () => {
    const { text } = fixed("arrow-fields", panel("\n  a = () => { if (!this.n) throw new Error(); this.n = 2; };"));
    expect(text).toBe(panel("\n  a() { if (!this.n) throw new Error(); this.n = 2; }"));
  });

  /** A method over an inherited field is TS2425. */
  test("is left to the reader in a class with a base of the app's own", () => {
    const source = panel("\n  onPick = (id: string) => void (this.n + id);", "Held");
    expect(fixed("arrow-fields", source).text).toBe(source);
  });
});

const kept = (code: string) => `import { Component, StableProps } from "@ramonda/core";\n${code}\n`;

/** The edit stops at the word `class`, so a `;` after the body stays, for the app's formatter. */
describe("a component held in a `const`", () => {
  const body = "extends Component { render() { return null; } }";
  test.each([
    ["exported", `export const Card = class ${body};`, `export class Card ${body};`],
    ["not exported", `const Card = class ${body};`, `class Card ${body};`],
    ["named the same inside", `const Card = class Card ${body}`, `class Card ${body}`],
    [
      "read with `typeof`",
      `const Card = class ${body};\nexport let one: typeof Card;`,
      `class Card ${body};\nexport let one: typeof Card;`,
    ],
    ["with a type parameter", `const Card = class<T> ${body};`, `class Card<T> ${body};`],
    [
      "in a function",
      `function made() { const Card = class ${body}; return Card; }`,
      `function made() { class Card ${body}; return Card; }`,
    ],
    [
      "with a style block",
      "const Card = class extends Component { render() { return <p className={@@( color: red; )} />; } };",
      "class Card extends Component { render() { return <p className={@@( color: red; )} />; } };",
    ],
  ])("%s", (_name, code, expected) => {
    const { text, before, after } = fixed("component-without-a-name", kept(code));
    expect(text).toBe(kept(expected));
    expect([before, after]).toEqual([1, 0]);
  });

  test.each([
    ["it goes by another name inside", `const Card = class Inner ${body};`],
    ["a type of that name would meet the class", `const Card = class ${body};\ntype Card = InstanceType<typeof Card>;`],
    ["a type of that name is imported", `import type { Card } from "./types";\nexport const Card = class ${body};`],
    [
      "one is imported under that name",
      `import { type Other as Card } from "./types";\nexport const Card = class ${body};`,
    ],
    ["one is passed on under that name", `export type { Card } from "./types";\nconst Card = class ${body};`],
    ["the name is read as a type, the browser's", `const Event = class ${body};\nexport const on = (e: Event) => e;`],
    ["the name is read as a type, in part", `const Card = class ${body};\nexport let one: Card.Part;`],
    ["a type parameter has the name", `function f<Card>(of: Card) { const Card = class ${body}; return [of, Card]; }`],
    ["an alias has the name", `import Card = Types.Card;\nconst Card = class ${body};`],
    ["it can be given another class", `let Card = class ${body};`],
    ["the `const` has a type", `const Card: typeof Component = class ${body};`],
    ["the `const` holds two things", `const one = 1, Card = class ${body};`],
    ["a decorator is on it", `const Card = @StableProps("a") class ${body};`],
    ["a comment would be lost", `const Card = /* why */ class ${body};`],
    ["it has no name to take", `export default class ${body}`],
    ["a call takes it", `declare const wrap: <T>(of: T) => T; const Card = wrap(class ${body});`],
  ])("is left to the reader when %s", (_name, code) => {
    const { text, before } = fixed("component-without-a-name", kept(code));
    expect(text).toBe(kept(code));
    expect(before).toBe(1);
  });
});

const markup = (jsx: string) =>
  `import { Component } from "@ramonda/core";\ndeclare const rest: object;\n` +
  `export class Panel extends Component { render() { return ${jsx}; } }\n`;

describe("an `aria-*` that says the opposite of the element", () => {
  test.each([
    ["last", '<input required aria-required="false" />', "<input required />"],
    ["last, with nothing after it", '<input required aria-required="false"/>', "<input required/>"],
    [
      "first",
      '<button aria-disabled={false} disabled type="button">x</button>',
      '<button disabled type="button">x</button>',
    ],
    [
      "on a line of its own",
      '<input\n  required\n  aria-required="false"\n  name="a"\n/>',
      '<input\n  required\n  name="a"\n/>',
    ],
    [
      "with a style block beside it",
      '<p hidden aria-hidden="false" className={@@( color: red; )} />',
      "<p hidden className={@@( color: red; )} />",
    ],
  ])("%s", (_name, jsx, expected) => {
    const { text, before, after } = fixed("aria-that-contradicts-the-tag", markup(jsx));
    expect(text).toBe(markup(expected));
    expect([before, after]).toEqual([1, 0]);
  });

  test.each([
    [
      "the next attribute touches it",
      '<input required aria-required="false"name="a" />',
      '<input required name="a" />',
    ],
    ["a box", '<input type="checkbox" checked aria-checked="false" />', '<input type="checkbox" checked />'],
    ["a details", '<details open aria-expanded="false">x</details>', "<details open>x</details>"],
  ])("and when %s", (_name, jsx, expected) => {
    expect(fixed("aria-that-contradicts-the-tag", markup(jsx)).text).toBe(markup(expected));
  });

  test("two on one element both go", () => {
    const jsx = '<input required aria-required="false" disabled aria-disabled="false" />';
    const { text, before, after } = fixed("aria-that-contradicts-the-tag", markup(jsx));
    expect(text).toBe(markup("<input required disabled />"));
    expect([before, after]).toEqual([2, 0]);
  });

  test.each([
    [
      "`checked` does nothing on the tag, and `aria-checked` is its state",
      '<div role="checkbox" tabIndex={0} checked aria-checked="false" />',
    ],
    ["the input may be no box", '<input type="text" checked aria-checked="false" />'],
    ["`open` does nothing on the tag", '<button type="button" open aria-expanded="false">x</button>'],
    ["it is written twice", '<input required aria-required="true" aria-required="false" />'],
    ["a spread before it may hold the same name", '<input {...rest} required aria-required="false" />'],
    ["a comment sits before it", '<input required /* why */ aria-required="false" />'],
    ["a comment sits inside it", '<input required aria-required={/* why */ "false"} />'],
    ["a comment follows it on its line", '<input\n  required\n  aria-required="false" // why\n/>'],
    ["it is written twice, in another case", '<input required ARIA-REQUIRED="true" aria-required="false" />'],
  ])("is left to the reader when %s", (_name, jsx) => {
    const { text, before } = fixed("aria-that-contradicts-the-tag", markup(jsx));
    expect(text).toBe(markup(jsx));
    expect(before).toBe(1);
  });
});

describe("an `autocomplete` that names no field", () => {
  test.each([
    ["a postal code", '<input autocomplete="zip" />', '<input autocomplete="postal-code" />'],
    ["in braces, in the author's quotes", "<input autocomplete={'phone'} />", "<input autocomplete={'tel'} />"],
    ["in capitals", '<input autocomplete="FullName" />', '<input autocomplete="name" />'],
    [
      "of one address of two",
      '<input autocomplete="shipping city" />',
      '<input autocomplete="shipping address-level2" />',
    ],
    [
      "after a spread, which it wins over",
      '<input {...rest} autocomplete="zip" />',
      '<input {...rest} autocomplete="postal-code" />',
    ],
  ])("%s", (_name, jsx, expected) => {
    const { text, before, after } = fixed("autocomplete-that-fills-nothing", markup(jsx));
    expect(text).toBe(markup(expected));
    expect([before, after]).toEqual([1, 0]);
  });

  test.each([
    ["two fields may be meant", '<input autocomplete="password" />'],
    ["a select of a phone may be its country code", '<select autocomplete="phone"><option>+1</option></select>'],
    ["only a group is named", '<input autocomplete="billing" />'],
    ["the word before it does not go with the field", '<input autocomplete="home zip" />'],
    ["it is not written there", "<input autocomplete={ZIP} />", 'const ZIP = "zip";\n'],
    ["it is written twice", '<input autocomplete="off" autocomplete="zip" />'],
  ])("is left to the reader when %s", (_name, jsx, beside = "") => {
    const source = markup(jsx) + beside;
    expect(fixed("autocomplete-that-fills-nothing", source).text).toBe(source);
  });

  test("every name it writes is one a browser knows", () => {
    for (const field of ONE_FIELD.values()) expect(AUTOFILL_FIELDS.has(field)).toBe(true);
    for (const written of ONE_FIELD.keys()) expect(AUTOFILL_FIELDS.has(written)).toBe(false);
  });
});

/** `Page.render()` is a helper of the app's own: the framework calls the instance's. */
test("a static `render` is not the one a component renders with", () => {
  const source =
    `import { Component } from "@ramonda/core";\nexport class Page extends Component {\n` +
    `  static async render() { return <p>x</p>; }\n  static async = 1;\n  render() { return <p>y</p>; }\n}\n`;
  expect(fixed("async-render", source).before).toBe(0);
});

describe("an `async render()` that awaits nothing", () => {
  const view = (render: string) =>
    `import { Component } from "@ramonda/core";\nexport class Page extends Component {\n  n = 1;\n  ${render}\n}\n`;

  test.each([
    ["a method", "async render() { return <p>x</p>; }", "render() { return <p>x</p>; }"],
    ["a public one", "public async render() { return (<p>x</p>); }", "public render() { return (<p>x</p>); }"],
    ["a field", "render = async () => <p>x</p>;", "render = () => <p>x</p>;"],
    [
      "with every way out markup or nothing",
      "async render() { if (this.n) return null; return this.n ? <p>x</p> : <></>; }",
      "render() { if (this.n) return null; return this.n ? <p>x</p> : <></>; }",
    ],
    [
      "with an `await` in a function of its own",
      "async render() { const go = async () => { await 1; return 2; }; return <p onclick={go}>x</p>; }",
      "render() { const go = async () => { await 1; return 2; }; return <p onclick={go}>x</p>; }",
    ],
  ])("%s", (_name, render, expected) => {
    const { text, before, after } = fixed("async-render", view(render));
    expect(text).toBe(view(expected));
    expect([before, after]).toEqual([1, 0]);
  });

  test.each([
    ["it awaits", "async render() { await 1; return <p>x</p>; }"],
    ["it awaits in a loop", "async render() { for await (const a of []) this.n = a; return <p>x</p>; }"],
    ["it awaits what it is done with", "async render() { await using r = open(); return <p>x</p>; }"],
    ["the field's type says a promise", "render: () => Promise<unknown> = async () => <p>x</p>;"],
    [
      "the type check looks away below a decorator",
      "@kept\n  // @ts-expect-error on purpose\n  async render() { return <p>x</p>; }",
    ],
    ["what it returns may be a promise", "async render() { return this.load(); }\n  async load() { return 1; }"],
    ["its type says a promise", "async render(): Promise<unknown> { return <p>x</p>; }"],
    ["a comment sits after the word", "async /* why */ render() { return <p>x</p>; }"],
    [
      "the type check was told to look away",
      "// @ts-expect-error async on purpose\n  async render() { return <p>x</p>; }",
    ],
  ])("is left to the reader when %s", (_name, render) => {
    const { text, before } = fixed("async-render", view(render));
    expect(text).toBe(view(render));
    expect(before).toBe(1);
  });
});

/**
 * A file with a style block is checked as a rewritten copy, so an edit's place in it is not its place in
 * the file on disk: kilobytes of declarations go in front, and every block becomes a call.
 */
describe("in a file with a style block", () => {
  const styled = (field: string, render: string) =>
    `import { Component, persist, state } from "@ramonda/core";\n` +
    `declare const __DEV__: boolean;\ndeclare const show: (what: unknown) => void;\n` +
    `export class Panel extends Component {\n  ${field}\n  render() {\n    ${render}\n` +
    `    return <div className={@@( color: red; )} />;\n  }\n}\n`;

  test("the edit lands where the author wrote the fault", () => {
    const { text, after } = fixed("decorator-that-adds-nothing", styled("@state @persist n = 0;", ""));
    expect(text).toBe(styled("@state n = 0;", ""));
    expect(after).toBe(0);
  });

  test("below a block too", () => {
    const below = (field: string) => `${styled("m = 1;", "")}export class B extends Component { ${field} }\n`;
    expect(fixed("decorator-that-adds-nothing", below("@state @persist n = 0;")).text).toBe(below("@state n = 0;"));
  });

  test("one of the older fixes as well", () => {
    const source = styled("n = 0;", 'if (this.n) return <p class="a">x</p>;');
    expect(fixed("class-instead-of-classname", source).text).toBe(source.replace("<p class=", "<p className="));
  });

  test("a guard is rewritten beside a block, and left alone around one", () => {
    const beside = styled("n = 0;", "__DEV__ && show(1);");
    expect(fixed("dev-guard-as-an-expression", beside).text).toBe(styled("n = 0;", "if (__DEV__) show(1);"));

    const around = styled("n = 0;", "__DEV__ && show(<p className={@@( color: red; )} />);");
    const { text, before } = fixed("dev-guard-as-an-expression", around);
    expect(text).toBe(around);
    expect(before).toBe(1);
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
