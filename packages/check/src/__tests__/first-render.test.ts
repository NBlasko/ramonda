import { describe, expect, test } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject } from "../analyze";

const here = dirname(fileURLToPath(import.meta.url));
const run = (fixture: string) => analyzeProject(join(here, "fixtures", fixture, "tsconfig.json")).findings;

/**
 * The fixture says beside each read whether it is one, and why: `REPORT` on every line that is. So the two
 * lists are the same list, and a read that goes quiet is as red as one that starts to be reported.
 */
describe("a read of the browser in the first render", () => {
  const found = run("first-render")["browser-read-in-the-first-render"];

  test("is reported on every line marked so, and on no other", () => {
    const folder = join(here, "fixtures", "first-render");
    const marked = readdirSync(folder)
      .filter((name) => /\.tsx?$/.test(name))
      .flatMap((name) =>
        readFileSync(join(folder, name), "utf8")
          .split("\n")
          .flatMap((line, at) => (line.includes("REPORT") ? [`${name}:${at + 1}`] : [])),
      );
    expect(marked).toHaveLength(84);
    expect(found.map((issue) => `${basename(issue.file)}:${issue.line}`).sort()).toEqual(marked.sort());
  });

  test("names the class that was built, and the way there from it", () => {
    const said = found.map((issue) => `${issue.component}: ${issue.read} via ${issue.through.join(" → ")}`);
    // The base's render calls the method the class that extends it writes.
    expect(said).toContain("Based: window.scrollY via render → kept");
    expect(said).toContain("Based: navigator.language via language");
    expect(said).toContain("Page: localStorage via shownSaved → savedLocale");
    expect(said).toContain("Page: window.innerWidth via render → wide");
  });

  /** `this.isClient ? <Chart /> : null` is what `/ssr/mismatches` tells a reader to write. */
  test("says nothing of a component only a branch shows, or one nothing builds", () => {
    const quiet = ["Chart", "Wide", "Unused", "Named", "Guarded"];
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
