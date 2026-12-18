import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { writeGenerated } from "../config/generate";

/**
 * What the `generated*.test.ts` files share: a project on disk with codegen run, and the real bin
 * run over it.
 *
 * One file once, split by subject so the suite's wall time is not one file's: every case here runs
 * `ramonda-css` in a process of its own, about a second each, and a single file of them was the
 * longest in the suite.
 */

export const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
/**
 * The REPOSITORY's `node_modules`, not the package's — a package does not contain itself, and this
 * probe has to resolve `@ramonda/css` the way a project installing it would. Measured with the
 * package's own: `TS2307: Cannot find module '@ramonda/css'`, twice, on a feature that works.
 */
export const REPO = resolve(PACKAGE, "..", "..");

/** Every project made since the last {@link removeProjects}, removed after each test. */
export const projects: string[] = [];

export function removeProjects(): void {
  for (const root of projects.splice(0)) rmSync(root, { recursive: true, force: true });
}

export function project(): string {
  const root = mkdtempSync(join(tmpdir(), "ramonda-generated-"));
  projects.push(root);
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "probe", type: "module", version: "0.0.0" }));
  writeFileSync(
    join(root, "ramonda.css.ts"),
    `import { kind } from "@ramonda/css/config";
export default {
  tokens: {
    // A range where the project means to set it at run time — a variable declared with one value
    // says it never changes, and \`toStyle\` holds it to that.
    $color: kind("color", { primary: { main: { value: "#3b82f6", range: "any" } } }),
    $size: kind("length", { control: { md: { value: "30px", range: ["24px", "30px"] } }, weight: kind("number", { bold: 700 }) }),
    $space: kind("length", { inline: { "2xl": "48px" } }),
  },
};
`,
  );
  writeGenerated(root, ts);
  return root;
}

/** A project with this config and this `Card.tsx`, checked by the real bin: what it printed. */
export function withBoth(config: string, card: string): string {
  const root = mkdtempSync(join(tmpdir(), "ramonda-range-"));
  projects.push(root);
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "probe", type: "module", version: "0.0.0" }));
  writeFileSync(join(root, "ramonda.css.ts"), config);
  writeGenerated(root, ts);
  writeFileSync(
    join(root, "src", "jsx.d.ts"),
    `declare namespace JSX {\n  interface IntrinsicElements { div: { id?: string; className?: string; children?: unknown } }\n  interface Element { readonly _brand: unique symbol }\n}\n`,
  );
  writeFileSync(join(root, "src", "Card.tsx"), card);
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        jsx: "preserve",
        types: [],
      },
      include: ["src", join("css-system", "index.ts")],
    }),
  );

  try {
    return execFileSync(process.execPath, [join(PACKAGE, "bin.mjs"), "tsconfig.json"], {
      cwd: root,
      encoding: "utf8",
    });
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    return `${failed.stdout ?? ""}${failed.stderr ?? ""}`;
  }
}
