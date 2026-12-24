// @vitest-environment node
// The highlighter is a build script, run by Node; the suite's jsdom is not where it runs. Under jsdom,
// shiki 4.8 cannot load its engine: `Blob` is jsdom's, which has no `.stream()` (measured, jsdom 31).
import { describe, expect, test } from "vitest";
import { highlighter } from "../../scripts/highlighter.mjs";

/**
 * A line is never cut short by a time limit (bug list #33).
 *
 * shiki stops tokenising a line after 500 ms by default and colours the rest as it stands, so a cold
 * highlighter on a loaded machine shipped `display` in a block as `#6F42C1` rather than the CSS
 * fence's `#005CC5` — silently, in the page as much as in `highlight.test.ts`, where it was first
 * seen. Reproduced on purpose: a limit of 1 ms on the first call gives exactly that colour, every
 * time. The highlighter takes no limit, whatever a caller passes, and this asks it with one.
 *
 * One call to a file, and that call the FIRST the file's highlighter makes: warm, a line is fast
 * enough that even 1 ms is not reached, and the test passes whatever the highlighter does. Measured,
 * a second call in one file did exactly that, and so did a second `import` after `vi.resetModules()`,
 * which does not load shiki again. `highlight-limit.test.ts` asks `codeToHtml`, which builds the pages.
 */
const FENCE = "const a = (\n  <div css=@@(\n    display: flex;\n  )>x</div>\n);\n";
const options = {
  lang: "tsx",
  themes: { light: "github-light", dark: "github-dark" },
  defaultColor: false,
  tokenizeTimeLimit: 1,
} as const;

describe("the site's highlighter", () => {
  test("tokenises a whole line however long it takes", () => {
    const display = highlighter
      .codeToTokens(FENCE, options)
      .tokens.flat()
      .find((token) => token.content.trim() === "display");
    expect(display?.htmlStyle?.["--shiki-light"]).toBe("#005CC5");
  });
});
