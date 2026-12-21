import { expect, test, vi } from "vitest";
import * as parser from "oxc-parser";
import { compileJsx } from "../compile";

/**
 * With esbuild the compile reads every `.ts` and `.js` module for its `@state` fields. One with no `@` has no
 * decorator, and no JSX to compile in that language: it is not parsed, whatever `<` it holds.
 */
vi.mock("oxc-parser", async (importOriginal) => {
  const real = await importOriginal<typeof import("oxc-parser")>();
  return { ...real, parseSync: vi.fn(real.parseSync) };
});

test("a .ts or .js module with no `@` is not parsed; one with a decorator, or a .tsx, is", () => {
  const parsed = vi.mocked(parser.parseSync);
  const read = (code: string, id: string) => {
    parsed.mockClear();
    const compiled = compileJsx(code, id);
    return { parsed: parsed.mock.calls.length, compiled: compiled !== undefined };
  };
  const generic = "export const first = <T>(list: T[]): T | undefined => (list.length < 1 ? undefined : list[0]);\n";
  const stated = `import { Hook, state } from "@ramonda/core";\nexport class Store extends Hook {\n  @state n = 1;\n}\n`;
  expect([
    read(generic, "/app/list.ts"),
    read("export const less = (a, b) => a < b;\n", "/app/less.mjs"),
    read(stated, "/app/store.ts"),
    read("export const view = <p>1</p>;\n", "/app/view.tsx"),
  ]).toEqual([
    { parsed: 0, compiled: false },
    { parsed: 0, compiled: false },
    { parsed: 1, compiled: true },
    { parsed: 1, compiled: true },
  ]);
});
