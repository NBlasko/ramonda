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
    expect(code).toContain(`;[__ramondaS0 ??= Symbol("count")] = __ramondaState(this, "count", 0);`);
    expect(code).toContain(`get count() { return this[__ramondaS0]?.get(); }`);
    expect(code).toContain(`set count(value) { __ramondaWrite(this, "count", this[__ramondaS0], value); }`);
    expect(code).toContain(`var __ramondaS0;`);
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

  test("in a folder whose name holds `#` or `?`: the path is a file's, read as it is given", () => {
    const field = `class A extends Component {\n  @state n = 1;\n  render() { return <b />; }\n}`;
    expect(written(field, "/home/u/C#/shop/src/A.tsx")).toContain(`__ramondaState(this, "n", 1)`);
    expect(written(field, "/home/u/what?/A.tsx")).toContain(`__ramondaState(this, "n", 1)`);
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
  test.each([
    ["a parameter", `function make(state: any) {\n  class A {\n    @state n = 1;\n  }\n  return A;\n}`],
    [
      "a destructured parameter",
      `const make = ({ state }: any) => {\n  class A {\n    @state n = 1;\n  }\n  return A;\n};`,
    ],
    ["a variable", `{\n  const state = (_: unknown, __: unknown) => {};\n  class A {\n    @state n = 1;\n  }\n}`],
    ["a catch parameter", `try {} catch (state) {\n  class A {\n    @state n = 1;\n  }\n}`],
    ["a function", `function outer() {\n  function state() {}\n  class A {\n    @state n = 1;\n  }\n}`],
    ["an `import … =`", `namespace N {\n  import state = Other.track;\n  class A {\n    @state n = 1;\n  }\n}`],
    [
      "an exported `import … =`",
      `namespace N {\n  export import state = Other.track;\n  class A {\n    @state n = 1;\n  }\n}`,
    ],
    [
      "a `declare function`",
      `namespace N {\n  declare function state(a: unknown, b: unknown): void;\n  class A {\n    @state n = 1;\n  }\n}`,
    ],
    ["an enum", `enum state {\n  On,\n}\nclass A {\n  @state n = 1;\n}`],
    ["a namespace", `namespace state {\n  export const x = 1;\n}\nclass A {\n  @state n = 1;\n}`],
    ["a dotted namespace", `namespace state.inner {\n  export const x = 1;\n}\nclass A {\n  @state n = 1;\n}`],
    [
      "an import inside a `declare module`",
      `declare module "m" {\n  import { state } from "other";\n}\nclass A {\n  @state n = 1;\n}`,
    ],
  ])("a `state` the module binds again, in %s: only scope tells which one a decorator names", (_where, source) =>
    untouched(source),
  );
  test("a name of its own beside it, `stated`, leaves the import's fields written", () => {
    const code = written(
      `const stated = 1;\nclass A extends Component {\n  @state n = stated;\n  render() { return null; }\n}`,
    );
    expect(code).toContain(`__ramondaState(this, "n", stated)`);
  });
  test("a `state` from somewhere else", () => {
    const code = compileJsx(`import { state } from "./mine";\nclass A {\n  @state n = 1;\n}`, "/app/a.ts")?.code;
    expect(code ?? "").not.toContain("__ramondaState");
  });
  test("a `state` from a module whose name only ends like a listed one", () => {
    const from = (specifier: string) =>
      compileJsx(`import { state } from "${specifier}";\nclass A {\n  @state n = 1;\n}`, "/app/a.ts", {
        stateModules: ["store", "index"],
      })?.code ?? "";
    expect(from("./datastore")).not.toContain("__ramondaState");
    expect(from("../reindex")).not.toContain("__ramondaState");
    // The listed one itself, and one that ends in it after a `/`, are read.
    expect(from("store")).toContain("__ramondaState");
    expect(from("../lib/store")).toContain("__ramondaState");
    expect(from("../index")).toContain("__ramondaState");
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

describe("what the compile writes stays one member, and needs nothing the module has not run yet", () => {
  /**
   * Written without semicolons, a field above ends its line with its value, and a line starting with `[` continues
   * it: the written member starts with `;` — an empty class element — so it stands alone.
   */
  test("after a field written without a semicolon, as a member of its own", () => {
    const code = written(
      `class Card extends Component {\n  label = "x"\n  @state count = 0\n  render() { return null; }\n}`,
    ) as string;
    const lowered = transformSync(code, { loader: "tsx", target: "es2022", jsx: "automatic" }).code;
    expect(lowered).toMatch(/label = "x";/);
    expect(lowered).toMatch(
      /\[__ramondaS0 \?\?= (\/\* @__PURE__ \*\/ )?Symbol\("count"\)\] = __ramondaState\(this, "count", 0\)/,
    );
  });

  /**
   * A class a hoisted function declares may be evaluated before the module's body runs — in a circular import — so
   * its slot is a `var`, made by the class the first time it is evaluated, not a `const` that does not exist yet.
   */
  test("its slot, made where the class is first evaluated, in a hoisted var", () => {
    const code = written(
      `export const made = make();\nfunction make() {\n  class Store extends Hook {\n    @state n = 1;\n  }\n  return Store;\n}`,
      "/app/store.ts",
    ) as string;
    expect(code).not.toMatch(/const __ramondaS0/);
    expect(code).toContain(`var __ramondaS0;`);
    expect(code).toContain(`[__ramondaS0 ??= Symbol("n")]`);
  });
});
