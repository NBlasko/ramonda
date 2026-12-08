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
 * rounds followed those bodies, one shape at a time, and every round found new ones — 10, 10, 7, 8,
 * 9, 8 faults — because the question "what does a function do with an object it was given" is the
 * question of running it. So the shape is refused, and the reads are made visible instead. The places
 * the owner may be used whole are a closed list (`ownerUse`): the seventh round found the positions an
 * open list had missed — `self ?? x`, `[self]`, `({ tick } = self)` — one by one.
 *
 * ## What is not refused
 *
 * - **A destructured parameter.** `function labelOf({ tick }: { tick: number })` names what it reads
 *   in its signature, at the call — the declared form of a shared helper, read as the callback's own
 *   destructure is.
 * - **Handed lazily**, inside a function in the bag: `onReset: () => resetFrom(self)` runs later,
 *   not while the callback runs, so nothing it reads is read by the callback.
 * - **A spread** — `{ ...self }` copies every `@state`, which is known without reading anything else;
 *   `{ ...self.props }` subscribes to nothing.
 * - **Nothing receives it** — a class with no constructor anywhere up its chain, or a parameter list
 *   that ends before it and never reads `arguments`.
 *
 * Every other place counts: a parameter that takes it whole, a rest parameter, `arguments`, a spread
 * before it, `.apply`, `.bind`, `.call` making it the function's `this`, held inside a literal that
 * is handed on, a function nothing here can name or one declared without a body — the library's
 * included, as `JSON.stringify(self.props)` reads every prop. So does a call through the owner to a
 * function that is not one of its own methods or the language's built-ins — `self.tools.run()`, or
 * `tools.run()` destructured — whose reads are in a body the walk cannot reach.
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
      "a hook's props callback uses the whole owner, or all of its props, anywhere but a member read by name, a destructure by name, a `const` alias, a spread into the props, a comparison, `void` or a value in the props — handed to a function whose signature does not say what it reads, or held anywhere else — or calls through it, or through a name taken from it, a function that is not one of its own methods or the language's built-ins, so what the callback depends on is not written where it is",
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
      "A helper shared between components declares what it reads in its signature:\n\n" +
      "    function labelOf({ tick }: { tick: number }) { … }\n" +
      "    label: labelOf(self)\n\n" +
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
