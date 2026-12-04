import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, statSync } from "node:fs";
import { analyzeProject } from "../analyze";
import { CORE_HOOKS } from "../rules/component-without-a-name";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "component-without-a-name");
const run = () => analyzeProject(join(fixture, "tsconfig.json"));
const lineOf = (file: string, text: string) =>
  readFileSync(join(fixture, file), "utf8")
    .split("\n")
    .findIndex((line) => line.includes(text)) + 1;

/**
 * Bug list #8: no rule about a class reads a class EXPRESSION or an anonymous default export, so a
 * component written that way passed the whole check in silence. Refused, and the report names the shape
 * that is read.
 */
describe("a component or a hook with no class declaration", () => {
  test("is reported as a class expression or an anonymous default, and nothing else is", () => {
    const found = run().findings["component-without-a-name"];
    expect(found.map((issue) => `${issue.file.split("/").pop()}:${issue.line} ${issue.kind} ${issue.shape}`)).toEqual([
      `app.tsx:${lineOf("app.tsx", "const Card")} component class-expression`,
      `app.tsx:${lineOf("app.tsx", "const Named")} component class-expression`,
      `app.tsx:${lineOf("app.tsx", "const Counter")} hook class-expression`,
      `app.tsx:${lineOf("app.tsx", "const OnKey")} hook class-expression`,
      `app.tsx:${lineOf("app.tsx", "const Guard")} component class-expression`,
      `app.tsx:${lineOf("app.tsx", "const Sub")} component class-expression`,
      `app.tsx:${lineOf("app.tsx", "return class")} component class-expression`,
      `default-component.tsx:${lineOf("default-component.tsx", "export default class")} component anonymous-default`,
    ]);
  });

  /** The advice for a class a function makes: declare it there. Measured read, so the advice holds. */
  test("a component declared inside a function is read like any other", () => {
    const findings = run().findings;
    expect(findings["component-without-a-name"].some((issue) => issue.line === lineOf("app.tsx", "class Made"))).toBe(
      false,
    );
    expect(findings["state-written-while-rendering"].map((issue) => issue.component)).toEqual(["Made"]);
  });
});

/**
 * The hooks the rule knows, read from core's source: every exported class whose `extends` reaches core's
 * `Hook`. A hook core adds and the list leaves out would make the rule silent on it.
 */
test("the hooks the rule knows are the ones core exports", () => {
  const source = join(here, "..", "..", "..", "core", "src");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (name === "__tests__") return [];
      return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
    });
  const bases = new Map<string, string>();
  const exported = new Set<string>();
  for (const file of files(source)) {
    for (const match of readFileSync(file, "utf8").matchAll(
      /^(export )?(?:abstract )?class (\w+)(?:<[^>{]*>)? extends (\w+)/gm,
    )) {
      bases.set(match[2] as string, match[3] as string);
      if (match[1] !== undefined) exported.add(match[2] as string);
    }
  }
  const isHook = (name: string): boolean => {
    for (let at: string | undefined = name, hop = 0; at !== undefined && hop < 10; at = bases.get(at), hop++) {
      if (at === "Hook") return true;
    }
    return false;
  };
  const hooks = [...exported].filter(isHook);
  hooks.push("Hook");
  expect([...CORE_HOOKS].sort()).toEqual([...new Set(hooks)].sort());
});
