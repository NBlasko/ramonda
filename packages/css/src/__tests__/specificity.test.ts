import { addedWeight, byWeight } from "../compiler/specificity";
import { describe, expect, test } from "vitest";

const weight = (selector: string) => {
  const { ids, classes, types } = addedWeight(selector);
  return [ids, classes, types];
};

/**
 * What a selector ADDS to the class it is written on. Every row was asked of Chromium, Firefox and
 * WebKit — the selector against a ladder of known weight, in both orders — so this is the browser's
 * count and not a reading of the specification.
 */
describe("what a selector adds to the class", () => {
  test.each([
    ["&", [0, 0, 0]],
    ["&&", [0, 1, 0]],
    ["&:hover", [0, 1, 0]],
    ["&.k:first-child", [0, 2, 0]],
    ["&::before", [0, 0, 1]],
    ["&:before", [0, 0, 1]],
    ["&::before:hover", [0, 1, 1]],
    ["div&", [0, 0, 1]],
    ["*&", [0, 0, 0]],
    ["& > b", [0, 0, 1]],
    ["& > *", [0, 0, 0]],
    [".theme &", [0, 1, 0]],
    ["&#i", [1, 0, 0]],
    ["&[data-on='a,b)']", [0, 1, 0]],
    ["&:is(.k, #zz)", [1, 0, 0]],
    ["&:not(.a, b)", [0, 1, 0]],
    ["&:where(#i)", [0, 0, 0]],
    [":where(&)", [0, -1, 0]],
    [":where(&).k", [0, 0, 0]],
    [":is(&, #zz)", [1, -1, 0]],
    ["&:has(> .m b)", [0, 1, 1]],
    ["&:nth-child(2n + 1)", [0, 1, 0]],
    ["&:nth-child(1 of .k, #zz)", [1, 1, 0]],
    ["&:nth-last-child(1 of .k)", [0, 2, 0]],
    ["&:lang(en)", [0, 1, 0]],
    ["&:not(:is(.a, b) > #q)", [1, 1, 0]],
    ["&:not(:where(#a))", [0, 0, 0]],
    ["&:not(svg|b)", [0, 0, 1]],
    ["&.k\\:x", [0, 1, 0]],
    ["&.\\31 0", [0, 1, 0]],
    ["&.k\\:a b", [0, 1, 1]],
    [":is(&:hover, &.a.b) b", [0, 2, 1]],
  ])("%s", (selector, expected) => {
    expect(weight(selector)).toEqual(expected);
  });

  test("an argument is read at any depth", () => {
    expect(weight(`&${":is(".repeat(200)}.a${")".repeat(200)} b`)).toEqual([0, 1, 1]);
  });
});

describe("a list, by weight", () => {
  test("arms of one weight stay one rule", () => {
    expect(byWeight("&:hover, &:focus").map((one) => one.selector)).toEqual(["&:hover, &:focus"]);
  });

  test("arms of different weights are a rule each", () => {
    expect(byWeight("&:hover, &:focus-within .title, &.on").map((one) => one.selector)).toEqual([
      "&:hover, &.on",
      "&:focus-within .title",
    ]);
  });

  test("a comma inside a function or a quote parts nothing", () => {
    expect(byWeight('&:is(.a, .b)[data-x="a, b"]')).toHaveLength(1);
  });
});
