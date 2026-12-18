import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProject } from "../adapters/check";

/**
 * The check command's own half: a real tsconfig, real files on disk, a real `ts.Program`.
 *
 * **Without this the type safety is a claim about editors rather than about CI.** So the assertions
 * that matter are the two a build depends on: a project with a wrong block reports it at the
 * author's own line, and a project with a right one reports nothing at all.
 *
 * Every project below resolves `@ramonda/css/properties` through `paths`, which is what a real
 * project gets from `node_modules` — so the map under test is the one that ships.
 */
/*
 * What the `check*.test.ts` files share. One file once, split by subject so the suite's wall time is
 * not one file's.
 */

export const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const JSX_TYPES = `
declare namespace JSX {
  interface IntrinsicElements {
    div: { id?: string; className?: string; children?: unknown };
  }
  interface Element { readonly _brand: unique symbol }
}
`;

/** Every project made since the last {@link removeProjects}, removed after each test. */
export const projects: string[] = [];

export function removeProjects(): void {
  for (const each of projects.splice(0)) rmSync(each, { recursive: true, force: true });
}

/**
 * A project on disk, with the files given, and the tsconfig a real one would have.
 *
 * `shape` says where `@ramonda/css/properties` resolves to. The default is the map that ships;
 * pointing it at nothing is how a broken setup is measured.
 */
export function project(
  files: Record<string, string>,
  shape: string | null = join(PACKAGE, "src", "properties.ts"),
): string {
  const root = mkdtempSync(join(tmpdir(), "ramonda-css-"));
  projects.push(root);

  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "jsx.d.ts"), JSX_TYPES);
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, "src", name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        jsx: "preserve",
        types: [],
        skipLibCheck: true,
        // What `node_modules` gives a real project. Written out so the map under test is the
        // package's own rather than a fixture.
        ...(shape === null ? {} : { paths: { "@ramonda/css/properties": [shape] } }),
      },
      include: ["src"],
    }),
  );

  return join(root, "tsconfig.json");
}

export const check = (files: Record<string, string>) => checkProject(project(files));
