import { describe, expect, test } from "vitest";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const run = (fixture: string) => analyzeProject(join(here, "fixtures", fixture, "tsconfig.json")).findings;

/** The fixture marks every line the rule must report, and says beside the others why it must not. */
describe("a read of the browser in the first render", () => {
  const found = run("first-render")["browser-read-in-the-first-render"];
  const said = found.map(
    (issue) => `${basename(issue.file)} ${issue.component}: ${issue.read} via ${issue.through.join(" → ")}`,
  );

  test("is reported from a render, on no branch, and from what the render calls", () => {
    expect(said.filter((_, at) => found[at]?.half === "render").sort()).toEqual([
      "app.tsx Early: document.cookie via render",
      "app.tsx Inner: navigator.language via render",
      "app.tsx Page: screen via render → row",
      "app.tsx Page: self.innerHeight via render",
      "app.tsx Page: window.innerWidth via render",
      "app.tsx Page: window.innerWidth via render → wide",
      'app.tsx Page: window["devicePixelRatio"] via render',
      "app.tsx Page: { innerHeight } = window via render",
    ]);
  });

  test("is reported from a field, a helper it calls, a base's field and a hook's props callback", () => {
    expect(said.filter((_, at) => found[at]?.half === "field").sort()).toEqual([
      "app.tsx Page: localStorage via held",
      "app.tsx Page: matchMedia via many",
      "app.tsx Page: window.innerWidth via width",
      "app.tsx Page: window.outerWidth via listening",
      "app.tsx Page: window.scrollX via byName",
      "base.tsx Shared: navigator.language via language",
      "helpers.ts Page: localStorage via locale → readLocale",
      "hooks.ts Sized: window.innerWidth via width",
    ]);
  });

  /** `this.isClient ? <Chart /> : null` is what `/ssr/mismatches` tells a reader to write. */
  test("says nothing of a component only a branch shows, or one nothing builds", () => {
    const quiet = ["Chart", "Wide", "Unused", "Named", "Guarded", "Based"];
    expect(found.filter((issue) => quiet.includes(issue.component))).toEqual([]);
  });
});

/** The parser puts a `<tbody>` around the row, and only a page that was sent as HTML meets a parser. */
describe("a row straight in a table", () => {
  test("is reported where a server renders the page, and nowhere else", () => {
    const server = run("row-in-a-table")["tag-needs-its-parent"];
    expect(server.map((issue) => [issue.tag, issue.found, issue.wants])).toEqual([
      ["tr", "table", ["tbody", "thead", "tfoot"]],
    ]);
    expect(run("row-in-a-table-browser")["tag-needs-its-parent"]).toEqual([]);
  });
});
