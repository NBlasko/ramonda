import ts from "typescript";
import { hookNamed, isThisUse, positionOf } from "../syntax";
import { brief, reactiveReadIn } from "./fresh-object-in-hook-props";
import type { Rule } from "./rule";

/**
 * The owner, or all of its props, used WHOLE while a hook's props callback runs — handed to a function,
 * `label: labelOf(self)`, `n: pageOf(self.props)`, or anywhere else, `self ?? fallback`, `[self]`.
 *
 * The callback is cached on the signals it reads, and runs again when one moves. What a function
 * given the whole owner reads is not written where the callback is: it is in that function's body,
 * and in whatever that body hands it on to, returns, stores, constructs, binds or awaits. Six review
 * rounds followed those bodies, and six more trusted a signature that names what it reads — and found,
 * each round, a way the function behind it could be another one, or the owner's own code could run:
 * a `let`, a field, a constructor writing a `readonly` one, a subclass, `==`, an iterator. So the
 * owner is handed to no function at all, and the reads are written out instead.
 *
 * ## The closed list (`ownerUse`)
 *
 * - **A member read by name** — `self.tick`, `self["tick"]` — or called, when the nearest instance
 *   declaration is a method with a body or a field holding an arrow or function expression.
 * - **A destructure by name**, or a **`const` alias**, held to the same list.
 * - **A spread into an object or markup** — `{ ...self }` copies every `@state`; `{ ...self.props }`
 *   subscribes to nothing. Into the props it is a read; anywhere else it is refused.
 * - **`===`, `!==` and `void`**, which run none of the owner's code.
 * - **A value in the props**, at any depth, as a context hands on its owner (`form: this`).
 * - **Handed lazily**, inside a function in the props: `onReset: () => resetFrom(self)` runs later.
 *
 * Every other use is refused: handed to any function or constructor, `.call`, `.apply` or `.bind` on a
 * member, `self ?? x`, `[self]`, `[...self]`, `self == x`, a key only known at run time. So is a call
 * through the owner, or through a name taken from it, to anything but one of its own methods or the
 * language's built-ins — `self.tools.run()`, `tools.run()` — whose reads are in a body the walk cannot
 * reach.
 */
export interface OwnerHandedOnInHookPropsIssue {
  /** The class writing the `use`. */
  component: string;
  /** The hook, as written. */
  hook: string;
  /** The owner, or its props. */
  handed: "owner" | "props";
  /** Where it is used, as written — the call it is handed to, or the expression it sits in. */
  in: string;
  file: string;
  line: number;
  column: number;
}

export const ownerHandedOnInHookProps = {
  id: "owner-handed-on-in-hook-props",

  report: {
    severity: "error",
    reportedWhen:
      "a hook's props callback uses the whole owner, or all of its props, anywhere but a member read by name, a destructure by name, a `const` alias, a spread into an object or markup, `===`, `!==`, `void` or a value in the props — handed to any function, or held anywhere else — or calls through it, or through a name taken from it, a function that is not one of its own methods or the language's built-ins, so what the callback depends on is not written where it is",
    heading: (found) => `${found.length} owner(s) or props used whole in a hook's props:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}>'s props for ${issue.hook} use ${
        issue.handed === "owner" ? "the whole owner" : "all of its props"
      } in \`${issue.in}\` — what is read through it is not written where the callback is.`,
    ],
    advice:
      "A hook's props callback runs again when a signal it read moves, so what it reads has to be\n" +
      "visible where it is written. Hand over the values the function needs, not the whole owner:\n\n" +
      "    label: labelOf(self.tick)\n\n" +
      "A helper shared between components takes those values as its parameters:\n\n" +
      "    function labelOf(tick: number) { … }\n\n" +
      "A value derived from one class is a `@compute` on it, read as `self.label`. A call that only\n" +
      "needs the owner later — on a click, after a load — goes inside a function in the bag:\n" +
      "`onReset: () => resetFrom(self)` runs then, not while the callback does.\n\n",
  },

  read(cls, { self, resolve }) {
    const found: OwnerHandedOnInHookPropsIssue[] = [];
    const seen = new Set<string>();

    for (const member of cls.members) {
      if (!ts.isPropertyDeclaration(member)) continue;
      const call = member.initializer;
      if (call === undefined || !ts.isCallExpression(call) || !isThisUse(call)) continue;
      if (call.arguments.length < 2) continue;
      const callback = call.arguments[1];
      if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) continue;

      reactiveReadIn(callback, cls, resolve, undefined, undefined, (at, handed) => {
        // Once per place and per what: `Object.is(self, self.props)` uses both.
        const key = `${at.pos}:${at.getSourceFile().fileName}:${handed}`;
        if (seen.has(key)) return;
        seen.add(key);
        found.push({
          component: self.name,
          hook: hookNamed(call.arguments[0]).getText(),
          handed,
          in: brief(at),
          ...positionOf(at),
        });
      });
    }

    return found;
  },
} as const satisfies Rule<OwnerHandedOnInHookPropsIssue>;
