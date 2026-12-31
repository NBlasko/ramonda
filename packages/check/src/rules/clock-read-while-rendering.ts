import ts from "typescript";
import { computedKeyOf, isThisUse, memberName, positionOf } from "../syntax";
import { walkRenders } from "./render-reach";
import { reactiveReadIn, runModelOf } from "./fresh-object-in-hook-props";
import { propsCallbackOf } from "./props-callback";
import type { Rule } from "./rule";

/**
 * A clock or a random number read by something a render reaches.
 *
 * A render has to be a function of state and props, and these two are neither. Read one and the
 * same inputs produce a different answer every pass, which breaks three things at once: the diff
 * sees a change that is not one and rebuilds, a `@compute` recomputes forever, and a
 * server-rendered page cannot be hydrated because the server's answer and the client's were taken a
 * few hundred milliseconds apart.
 *
 * **That last one is why this rule earns its place even though the framework already reports it.**
 * `RMD021` fires when it can see the read, but the symptom users actually meet is `RMD007` — a
 * hydration MISMATCH — and RMD007's advice sends a reader looking for non-determinism they have to
 * find themselves. This names it, in a branch nobody has rendered yet.
 *
 * `new Date(value)` is left alone. Parsing a timestamp is deterministic; it is the argument-less
 * `new Date()` that asks what time it is.
 */
export interface ClockReadWhileRenderingIssue {
  /** The component or hook. */
  component: string;
  /** What was read — `Date.now()`, `new Date()`, `Math.random()`, `performance.now()`, `crypto.randomUUID()`. */
  read: string;
  /** How the render got there. */
  through: readonly string[];
  file: string;
  line: number;
  column: number;
}

/**
 * The reads that are not a function of state and props.
 *
 * Deliberately short. `Date`, `Math`, `performance` and `crypto` are what the platform offers, and a
 * rule that also guessed at `uuid()` or `nanoid()` would be guessing at names — which is how a
 * checker starts reporting a helper called `randomHexColour` that returns a constant.
 */
/** What a read is, and whether it is RANDOM — two calls in one tick differ — or a clock, which does not. */
interface Read {
  read: string;
  random: boolean;
}

function nonDeterministic(node: ts.Node): Read | undefined {
  // `new Date()` with no arguments. With one, it parses, and parsing is deterministic.
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Date") {
    return node.arguments === undefined || node.arguments.length === 0
      ? { read: "new Date()", random: false }
      : undefined;
  }

  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  const call = node.expression;
  if (!ts.isIdentifier(call.expression)) return undefined;

  const owner = call.expression.text;
  const member = call.name.text;

  if (owner === "Date" && member === "now") return { read: "Date.now()", random: false };
  if (owner === "Math" && member === "random") return { read: "Math.random()", random: true };
  if (owner === "performance" && member === "now") return { read: "performance.now()", random: false };
  // The platform's random id and random bytes — named by the runtime's RMD021 beside `Math.random()`.
  if (owner === "crypto" && (member === "randomUUID" || member === "getRandomValues")) {
    return { read: `crypto.${member}()`, random: true };
  }
  return undefined;
}

export const clockReadWhileRendering = {
  id: "clock-read-while-rendering",

  report: {
    severity: "error",
    reportedWhen:
      "`Date.now()`, `new Date()` or `Math.random()` is reached from a render, by any path, a function handed as a prop to a component that calls it in its own among them; or read in a hook's props callback — a random read always, a clock where the callback uses its owner or its props in any way, as any use may read a signal, or the project renders on a server",
    alsoReportedAs: "RMD021",
    heading: (found) => `${found.length} clock or random read(s) reached from a render:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}> reads \`${issue.read}\` — reached by ${issue.through.join(" → ")}.`,
    ],
    advice:
      "A render has to be a function of state and props, and neither of these is. The same inputs\n" +
      "then produce a different answer every pass: the diff sees a change that is not one, a\n" +
      "`@compute` recomputes forever, and a server-rendered page cannot be hydrated — the server's\n" +
      "answer and the client's were taken a few hundred milliseconds apart.\n\n" +
      "That last one is the reason to catch it here. What a reader actually meets is a hydration\n" +
      "mismatch, whose advice is to go and find the non-determinism; this names it instead.\n\n" +
      "Decide the value once and keep it: read the clock in `@created` and hold it in `@state`, and\n" +
      "mark it `@persist` so the client restores the server's value rather than taking a new one.\n\n" +
      "`new Date(value)` is not reported — parsing a timestamp is deterministic. It is the\n" +
      "argument-less `new Date()` that asks what time it is.\n\n" +
      "The runtime answers only part of this. `RMD021` watches the RANDOM half and deliberately\n" +
      "leaves the clock alone — the platform reads the clock behind your back, so a guard on it\n" +
      "reports calls the app never made. `new Date()` is caught by `RMD020` as a fresh identity, and\n" +
      "`Date.now()` only when a hydration disagrees (`RMD007`); in a client-only app nothing catches\n" +
      "it at all. That gap is what this rule is for.\n\n" +
      "In a hook's props callback, any use of the owner or its props counts as one that can run it\n" +
      "again, a plain field too: which uses reach a signal is not something a checker can settle. The\n" +
      "fix is the same either way — read the clock in `@created`, and hand the hook what it kept.\n\n",
  },

  read(cls, { self, resolve }) {
    const found: ClockReadWhileRenderingIssue[] = [];
    // One read, reported once: a callback shared by two `use`s (twenty-ninth review), or a method that
    // is both the props callback and called from a render (thirty-first review).
    const reportedAt = new Set<ts.Node>();

    walkRenders(cls, {
      resolve,
      visit(node, through) {
        const read = nonDeterministic(node)?.read;
        if (read === undefined) return;
        reportedAt.add(node);
        found.push({ component: self.name, read, through: [...through], ...positionOf(node) });
      },
    });

    /**
     * A hook's props callback, which is cached on the signals it reads: a random number or a clock
     * read there is frozen into the props until something unrelated runs the callback again, and then
     * it jumps — for a query key, an entry that changes on somebody else's state change. The runtime
     * reports the random half as RMD021; this read only renders, and was silent on it. A function
     * handed over in the bag is run later, by the hook, and is not the callback's read.
     */
    for (const member of cls.members) {
      if (!ts.isPropertyDeclaration(member) || member.initializer === undefined) continue;
      const call = member.initializer;
      if (!ts.isCallExpression(call) || !isThisUse(call)) continue;
      const callback = propsCallbackOf(call.arguments[1], cls, resolve);
      if (callback === undefined) continue;
      const named = memberName(member) ?? "?";
      /**
       * A RANDOM read always: it differs between two calls in one tick, and the runtime reports it either
       * way (RMD021, measured). A CLOCK read where it can be two values — where something can run the
       * callback again, or where the project renders on a server, which calls it once on each side. A
       * callback that reads nothing, in a browser-only app, takes the clock once and keeps it: what such a
       * callback is for. Three reviews disagreed about this; each case above is one of theirs.
       */
      let twice: boolean | undefined;
      // What runs is the one run model every props-callback walk shares (TODO item 5).
      const runs = runModelOf(callback, resolve);
      (function look(node: ts.Node): void {
        // A function that does not run while the callback does: only its computed key is read, while the
        // object is built.
        if (node !== callback && ts.isFunctionLike(node) && !runs.functionRuns(node)) {
          const key = computedKeyOf(node);
          if (key !== undefined) look(key);
          return;
        }
        const reading = nonDeterministic(node);
        let read = reading?.read;
        if (reading !== undefined && !reading.random) {
          twice ??= resolve.rendersOnServer() || reactiveReadIn(callback, cls, resolve) !== undefined;
          if (!twice) read = undefined;
        }
        // One callback shared by two `use`s is one read, reported once (twenty-ninth review).
        if (read !== undefined && !reportedAt.has(node)) {
          reportedAt.add(node);
          found.push({ component: self.name, read, through: [`the props callback of ${named}`], ...positionOf(node) });
        }
        ts.forEachChild(node, look);
      })(callback);
    }

    return found;
  },
} as const satisfies Rule<ClockReadWhileRenderingIssue>;
