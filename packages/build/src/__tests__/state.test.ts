import { describe, expect, test } from "vitest";
import { transformSync } from "esbuild";
import { compileJsx } from "../compile";

/**
 * `@state` written by the compile (see `state.ts`): a field the decorator alone marks, in a class declaration,
 * becomes its signal in a slot and a getter and setter on the class; the class's names are written after it.
 * Every other shape keeps the decorator, which does the same thing, slower.
 */
const header = `import { Component, Hook, state, compute } from "@ramonda/core";\n`;
const written = (source: string, id = "/app/Widget.tsx") => compileJsx(header + source, id)?.code;

describe("the compile writes a @state field", () => {
  test("as a signal where the field was, a getter and setter on the class, and the class's names after it", () => {
    const code = written(
      `export class Counter extends Component {\n  @state count = 0;\n  render() { return null; }\n}`,
    );
    expect(code).toContain(`[__ramondaS0] = __ramondaState(this, "count", 0);`);
    expect(code).toContain(`get count() { return this[__ramondaS0]?.get(); }`);
    expect(code).toContain(`set count(value) { __ramondaWrite(this, "count", this[__ramondaS0], value); }`);
    expect(code).toContain(`const __ramondaS0 = Symbol("count");`);
    expect(code).toMatch(/\}\n__ramondaStateNames\(Counter, \["count"\]\);/);
    expect(code).toContain(`__stateNames as __ramondaStateNames } from "@ramonda/core/jsx-runtime"`);
    expect(code).not.toContain("@state");
  });

  test("keeps the initializer as written, and writes undefined for a field without one", () => {
    const code = written(
      `class Form extends Component {\n  @state private rows: string[] = [this.props.first]\n  @state picked!: number;\n  render() { return null; }\n}`,
    );
    expect(code).toContain(`__ramondaState(this, "rows", [this.props.first]);`);
    expect(code).toContain(`__ramondaState(this, "picked", undefined);`);
  });

  test("in a .ts module, a hook's fields too", () => {
    const code = written(`export class Open extends Hook {\n  @state open = false;\n}`, "/app/open.ts");
    expect(code).toContain(`__ramondaState(this, "open", false)`);
    expect(code).toContain(`__ramondaStateNames(Open, ["open"]);`);
  });

  test("under the name `state` is imported as", () => {
    const code = compileJsx(
      `import { state as reactive } from "@ramonda/core";\nclass A {\n  @reactive n = 1;\n}`,
      "/app/a.ts",
    )?.code;
    expect(code).toContain(`__ramondaState(this, "n", 1)`);
  });
});

describe("the compile leaves the decorator on", () => {
  const untouched = (source: string) => {
    const code = written(source);
    // Nothing to write: the module is compiled for its JSX alone, or not at all.
    expect(code ?? "").not.toContain("__ramondaState");
  };
  test("a static field", () => untouched(`class A {\n  @state static n = 1;\n}`));
  test("a #private field", () => untouched(`class A {\n  @state #n = 1;\n}`));
  test("a computed name", () => untouched(`class A {\n  @state ["n"] = 1;\n}`));
  test("an accessor", () => untouched(`class A {\n  @state accessor n = 1;\n}`));
  test("a field with another decorator beside it", () => untouched(`class A {\n  @state @compute n = 1;\n}`));
  test("a class expression, which has no name to write its names by", () =>
    untouched(`const A = class {\n  @state n = 1;\n};`));
  test("a `state` from somewhere else", () => {
    const code = compileJsx(`import { state } from "./mine";\nclass A {\n  @state n = 1;\n}`, "/app/a.ts")?.code;
    expect(code ?? "").not.toContain("__ramondaState");
  });
});

describe("what the compile writes", () => {
  /**
   * A class that also has other decorators keeps its name: esbuild renames a class whose static block or static
   * field reads `this` once it lowers its decorators (`_Widget`), which is why the names are written after it.
   */
  test("keeps the class's name through esbuild's decorator lowering", () => {
    const code = written(
      `export class Widget extends Component {\n  @state n = 0;\n  @compute get double() { return this.n * 2; }\n  render() { return null; }\n}`,
    ) as string;
    const lowered = transformSync(code, { loader: "tsx", target: "es2022", jsx: "automatic" }).code;
    expect(lowered).not.toMatch(/class _Widget/);
  });
});
