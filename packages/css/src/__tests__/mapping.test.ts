import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { checkProject } from "../adapters/check";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const JSX = `declare namespace JSX {\n  interface IntrinsicElements { div: { id?: string; className?: string; css?: unknown; children?: unknown } }\n  interface Element { readonly _brand: unique symbol }\n}\n`;

const check = (card: string) => {
  const root = mkdtempSync(join(tmpdir(), "p5-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "jsx.d.ts"), JSX);
  writeFileSync(join(root, "src", "Card.tsx"), card);
  // The rule is off, so the compiler's TS2820 is the only report — see the note on `SHAPES`.
  writeFileSync(join(root, "ramonda.css.ts"), `export default { rules: { "unknown-value": "off" } };\n`);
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
        paths: { "@ramonda/css/properties": [join(PACKAGE, "src", "properties.ts")] },
      },
      include: ["src"],
    }),
  );
  return checkProject(join(root, "tsconfig.json")).findings;
};

/**
 * The fault is marked `@@@`, and it is one only TYPESCRIPT catches — which is the whole point.
 *
 * `position` is union-typed, so `statik` is `TS2820` — and since 2026-12-21 `unknown-value` too, because
 * the build runs no TypeScript and must say it itself. The rule is switched off here, which leaves
 * the compiler's word as the only one, so the mapping is what is tested. A rule works on
 * the author's offsets directly and exercises no mapping at all: the first version of this used
 * `dsiplay`, and breaking `homeOf` on purpose left all twelve green. A test that cannot fail for the
 * reason it names is worth nothing, and this repository has been caught by that before.
 */
const SHAPES: [string, string][] = [
  ["first declaration", `const a = <div className={@@(\n  @@@position: statik;\n)}>x</div>;\nexport default a;\n`],
  [
    "second declaration",
    `const a = <div className={@@(\n  color: red;\n  @@@position: statik;\n)}>x</div>;\nexport default a;\n`,
  ],
  [
    // An EXPRESSION kept verbatim is what moves every offset below it, and a condition is the brace
    // that carries one now — a runtime value in a declaration is refused. Same mechanism, same test.
    "after a condition",
    `declare const t: string;\nconst a = <div className={@@(\n  when $(t) { color: red; }\n  @@@position: statik;\n)}>x</div>;\nexport default a;\n`,
  ],
  [
    "after a match, whose subject and arms both move things",
    `declare const t: "a" | "b";\nconst a = <div className={@@(\n  color: match $(t) { a => red; b => blue; };\n  @@@position: statik;\n)}>x</div>;\nexport default a;\n`,
  ],
  [
    "inside a nested rule",
    `const a = <div className={@@(\n  &:hover {\n    @@@position: statik;\n  }\n)}>x</div>;\nexport default a;\n`,
  ],
  [
    "two levels deep",
    `const a = <div className={@@(\n  &:hover { & .t {\n    @@@position: statik;\n  } }\n)}>x</div>;\nexport default a;\n`,
  ],
  [
    "inside a media query",
    `const a = <div className={@@(\n  @media (min-width: 40rem) {\n    @@@position: statik;\n  }\n)}>x</div>;\nexport default a;\n`,
  ],
  [
    "after a comment",
    `const a = <div className={@@(\n  /* why */\n  @@@position: statik;\n)}>x</div>;\nexport default a;\n`,
  ],
  [
    "after a string",
    `const a = <div className={@@(\n  content: "a;b";\n  @@@position: statik;\n)}>x</div>;\nexport default a;\n`,
  ],
  [
    "in the second block",
    `const a = @@( color: red; );\nconst b = @@(\n  @@@position: statik;\n);\nexport default [a, b];\n`,
  ],
  [
    "after a custom property",
    `const a = <div className={@@(\n  --row: 2rem;\n  @@@position: statik;\n)}>x</div>;\nexport default a;\n`,
  ],
  [
    "CRLF",
    `const a = <div className={@@(\r\n  color: red;\r\n  @@@position: statik;\r\n)}>x</div>;\r\nexport default a;\r\n`,
  ],
];

/**
 * A report lands exactly on the fault, across every shape that moves an offset.
 *
 * Review pass 5. A mapping is the one thing where being nearly right is indistinguishable from being
 * right until somebody is looking at the wrong line, so it is asserted exhaustively rather than on
 * the case that happened to be written first: a hole before the fault, two holes, two levels of
 * nesting, a media query, a comment, a string holding a `;`, a second block, a custom property,
 * and CRLF — each of which shifts author offsets against virtual ones in its own way.
 *
 * **Seen to fail.** `homeOf` returning `0` moves every one of these to `1:1`. Worth writing down
 * because the first break tried was `offset + 1` and left all twelve green — correctly: inside a
 * REWRITTEN run, a quoted key or a folded value, `homeOf` answers with the run's start, so one
 * character either way is the same author offset. A break has to leave the run to be visible.
 *
 * **The round trip is NOT the property to test here**, which is the thing this pass established.
 * `virtualOf` is deliberately not the inverse of `homeOf`: its own note says a rewritten run — a
 * quoted key, a folded value — has no offset-for-offset correspondence, so a caret is placed
 * proportionally inside the emitted token and clamped to stay there, because being INSIDE the token
 * is what makes completion work. Sweeping every offset through and back reports most of a block as
 * "wrong" and none of it is. What a diagnostic owes is this: the position it names is the position
 * of the fault.
 */
test.each(SHAPES)("%s: the report lands on the fault", (_label, marked) => {
  const card = marked.replace("@@@", "");
  const at = marked.indexOf("@@@");
  const before = card.slice(0, at);
  const line = before.split(/\r?\n/).length;
  const column = at - (before.lastIndexOf("\n") + 1) + 1;

  const [found] = check(card);

  expect(found).toBeDefined();
  expect({ line: found.line, column: found.column }).toEqual({ line, column });
});
