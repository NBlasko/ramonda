import { describe, expect, test } from "vitest";
import { valueWords } from "../adapters/editor/completion";
import type { Config } from "../config/config";

/**
 * What the editor offers after `color: `, under each selector that holds colours to tokens.
 *
 * It asked only the kind selectors, so `color: { hardcoded: false }` and `"*"` still offered 210
 * colour words the rule refuses, and `color: { hardcoded: true }` beside `"<color>"` offered none it
 * takes (review round 1, 2026-12-23).
 */
describe("colour words offered under `hardcoded: false`", () => {
  const offers = (properties: Config["properties"]) => valueWords("color", { properties } as Config) ?? [];

  test.each([
    [{ "<color>": { hardcoded: false } }],
    [{ color: { hardcoded: false } }],
    [{ "*": { hardcoded: false } }],
  ])("%j offers no colour written out, and still the reference", (properties) => {
    expect(offers(properties)).not.toContain("red");
    expect(offers(properties)).not.toContain("rgb()");
    expect(offers(properties)).not.toContain("light-dark()");
    expect(offers(properties)).toContain("currentcolor");
  });

  test("the property's own name frees it again", () => {
    expect(offers({ "<color>": { hardcoded: false }, color: { hardcoded: true } })).toContain("red");
  });

  test.each([
    [{ "*": { hardcoded: false } }],
    [{ border: { hardcoded: false } }],
    [{ "<color>": { hardcoded: false } }],
  ])("on a composite, %j hides the colours and keeps the rest", (properties) => {
    const offered = valueWords("border", { properties } as Config) ?? [];
    expect(offered).not.toContain("red");
    expect(offered).not.toContain("oklch()");
    expect(offered).toContain("solid");
  });

  test("a kind that is not a colour hides no keyword", () => {
    expect(valueWords("width", { properties: { "*": { hardcoded: false } } } as Config)).toContain("auto");
  });
});
