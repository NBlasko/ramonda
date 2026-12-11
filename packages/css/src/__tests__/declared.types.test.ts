import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, expectTypeOf } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
import { describe, test } from "vitest";
import type { Config } from "../config/config";
import { defineConfig } from "../config/entry";
import { type TokenDeclaration, type ValueByKind, kind } from "../config/declared";

/**
 * The TYPE half of `kind( … )`, which is the half a runtime test cannot reach.
 *
 * Three claims, and each is the reason a part of the design exists:
 *
 *   1. the kind declared on a group reaches every leaf under it, and a nested group keeps its own;
 *   2. a leaf's own VALUE survives, which is what lets a narrowed property refuse one by naming the
 *      value rather than the variable;
 *   3. the fallback is narrowed AS IT IS TYPED, so the defaults are written against a real type.
 *
 * The third is asserted with `@ts-expect-error`, which fails the build if the line ever STOPS being
 * an error — so the narrowing cannot quietly go away.
 */
describe("what kind() produces, as a type", () => {
  test("the kind reaches every leaf, and a nested group keeps its own", () => {
    const variables = kind("length", {
      control: { md: "30px" },
      weight: kind("number", { bold: 700 }),
    });

    expectTypeOf(variables.control.md).toEqualTypeOf<TokenDeclaration<"length", "30px">>();
    expectTypeOf(variables.weight.bold).toEqualTypeOf<TokenDeclaration<"number", 700>>();
  });

  test("a colour keeps its literal, which is what a narrowed slot reads", () => {
    const variables = kind("color", { primary: { main: "#3b82f6" } });

    expectTypeOf(variables.primary.main).toEqualTypeOf<TokenDeclaration<"color", "#3b82f6">>();
  });

  test("the fallback is narrowed by the kind", () => {
    // @ts-expect-error — a length where a colour was declared
    kind("color", { primary: { main: "30px" } });

    // @ts-expect-error — a colour where a length was declared
    kind("length", { control: { md: "#3b82f6" } });

    // @ts-expect-error — a unit this is not; `30ms` is a time
    kind("length", { control: { md: "30ms" } });

    // and the ones that are right stay right
    kind("color", { primary: { main: "currentcolor" } });
    kind("color", { primary: { main: "ButtonText".toLowerCase() as "buttontext" } });
    kind("length", { control: { md: "clamp(1rem, 2vw, 3rem)" } });
    kind("time", { fast: "120ms" });
  });
});

/**
 * A package's needs: a list of names, each a token of the group's kind that may be ANY such value —
 * the app that uses the package sets it, so no value can be promised here.
 */
describe("what kind() with a list produces, as a type", () => {
  test("each name, nested by its path, of the group's kind", () => {
    const needed = kind("color", ["surface", "primary.main", "primary.alt"]);

    expectTypeOf(needed.surface).toEqualTypeOf<
      TokenDeclaration<"color", ValueByKind["color"]> & { readonly needed: true }
    >();
    expectTypeOf(needed.primary.main).toEqualTypeOf<
      TokenDeclaration<"color", ValueByKind["color"]> & { readonly needed: true }
    >();
    expectTypeOf(needed.primary.alt).toEqualTypeOf<
      TokenDeclaration<"color", ValueByKind["color"]> & { readonly needed: true }
    >();
    // @ts-expect-error — a name the list does not hold is not there.
    void needed.brand;
  });

  /** On the argument, where the runtime's refusal is — not as `unknown` somewhere else (round 6). */
  test("an empty list is refused in the editor", () => {
    // @ts-expect-error — an empty list names no token.
    expect(() => kind("color", [])).toThrow("names no token");
  });

  /** The editor says which is which, not only the config load (review rounds 2–4). */
  test("a list goes under `needs`, and values under `tokens`", () => {
    const right: Config[] = [
      defineConfig({ tokens: { $color: kind("color", { surface: "#fff" }) } }),
      defineConfig({ needs: { $space: kind("length", ["gap"]) } }),
    ];
    // A config built on a shared base still type-checks: both keys are refused at load (review round 10).
    const base: Config = { properties: {} };
    right.push(defineConfig({ ...base, needs: { $space: kind("length", ["gap"]) } }));
    // A list nested in an object group is still a need, in the editor as at load (review round 10).
    right.push(defineConfig({ needs: { $color: kind("color", { brand: kind("color", ["main"]) }) } }));
    // @ts-expect-error — and is still not an app's token.
    defineConfig({ tokens: { $color: kind("color", { brand: kind("color", ["main"]) }) } });
    // @ts-expect-error — a list of names is a package's need, never an app's token.
    const listed: Config = { tokens: { $color: kind("color", ["surface"]) } };
    // @ts-expect-error — a need has no value.
    const valued: Config = { needs: { $color: kind("color", { surface: "#fff" }) } };
    void [right, listed, valued];
  });
});

/**
 * The list overload came first once, and an app's bad value was reported as TS2769, "No overload
 * matches this call", led by the LIST overload's complaint — about the wrong signature entirely.
 */
describe("an app's bad value, with the list overload beside it", () => {
  test("is reported against the value", () => {
    const file = join(tmpdir(), `ramonda-kind-${process.pid}.ts`);
    writeFileSync(
      file,
      `import { kind } from ${JSON.stringify(join(here, "..", "config", "declared.ts"))};\n` +
        `export const c = kind("color", { main: 42 });\n`,
    );
    try {
      const program = ts.createProgram([file], {
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        allowImportingTsExtensions: true,
      });
      // Exactly one error, on the value — as before a list was allowed. An unresolved import would be
      // another code, so this cannot pass by the file failing to load.
      const found = ts
        .getPreEmitDiagnostics(program)
        .filter((one) => one.file?.fileName === file)
        .map((one) => `${one.code}: ${ts.flattenDiagnosticMessageText(one.messageText, "\n")}`);
      expect(found).toEqual(["2322: Type 'number' is not assignable to type 'never'."]);
    } finally {
      rmSync(file, { force: true });
    }
  });
});
