import ts from "typescript";
import { positionOf } from "../syntax";
import { hasDecorator } from "./render-reach";
import type { Rule } from "./rule";

/**
 * A `@state` field on a `#private` name, a computed name, or `static`.
 *
 * `@ramonda/build` writes each `@state` field as its signal and a getter and setter on the class (see the build's
 * `state.ts`); these three it cannot, and none of them works as `@state` means:
 *
 * - **`#private`** — a field decorator cannot intercept reads of a private name, so `this.#count++` changes the
 *   field and nothing renders again. Measured on main: the page stayed at 0 after the click.
 * - **a computed name** — there is no name to write a getter and setter for, nor to carry in the hydration blob.
 * - **`static`** — a component's state is its instance's; a static field is one value for every instance, with no
 *   component to render again.
 *
 * So each is an error, pointing at what works on both paths: a TypeScript `private` field, which keeps the field
 * out of other classes' reach while it type-checks and is a plain name when it runs.
 *
 * ## The chain is NOT walked
 *
 * Every class in the program is analysed, so a base's field is reported once, where it is declared.
 */
export interface StateFieldTheBuildCannotWriteIssue {
  /** The class the field is declared on. */
  component: string;
  /** The field, as written. */
  member: string;
  /** Which of the three it is. */
  kind: "private" | "computed" | "static";
  file: string;
  line: number;
  column: number;
}

const WHY = {
  private: "a private `#` name: a decorator cannot see its reads, so writing it renders nothing",
  computed: "a computed name: there is no name to write its getter and setter for",
  static: "`static`: one value for every instance, with no component to render again",
} as const;

export const stateFieldTheBuildCannotWrite = {
  id: "state-field-the-build-cannot-write",

  report: {
    /**
     * An ERROR: each of the three is wrong, not slow — a `#private` field never renders again, a static one belongs
     * to no instance, a computed one has no name to restore from the hydration blob.
     */
    severity: "error",
    reportedWhen: "`@state` decorates a `#private` field, a field with a computed name, or a `static` field",
    heading: (found) => `${found.length} \`@state\` field(s) the build cannot write, and that do not work as state:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}>.${issue.member} is ${WHY[issue.kind]}.`,
    ],
    advice:
      "Give the field a plain name on the instance. To keep it out of other classes' reach, make it a\n" +
      "TypeScript `private` field — it type-checks as private and is an ordinary name when it runs:\n\n" +
      "    @state private count = 0;\n\n" +
      "A value every instance shares is not component state: keep it in a module, or a context.",
  },

  read(cls, { self, resolve }) {
    const found: StateFieldTheBuildCannotWriteIssue[] = [];
    for (const member of cls.members) {
      if (!ts.isPropertyDeclaration(member)) continue;
      if (!hasDecorator(member, "state", resolve)) continue;
      const kind = ts.isPrivateIdentifier(member.name)
        ? "private"
        : ts.isComputedPropertyName(member.name)
          ? "computed"
          : member.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)
            ? "static"
            : undefined;
      if (kind === undefined) continue;
      found.push({ component: self.name, member: member.name.getText(), kind, ...positionOf(member.name) });
    }
    return found;
  },
} as const satisfies Rule<StateFieldTheBuildCannotWriteIssue>;
