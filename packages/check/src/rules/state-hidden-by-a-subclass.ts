import ts from "typescript";
import { memberName, positionOf } from "../syntax";
import { hasDecorator } from "./render-reach";
import { classChain } from "./formTable";
import type { Rule } from "./rule";

/**
 * A member of a subclass named as a `@state` field it inherits — a plain field, a parameter property, a getter, a method,
 * a second `@state`.
 *
 * The member takes the name over. A plain field (`count = 5` over `@state count`) holds the value, and no write of it
 * renders again, through the decorator and written by the build alike. A getter or a method hides it as well — and
 * there the two paths part: through the decorator the inherited state still answers, the build's getter and setter
 * are on the base class, where the subclass's member hides them. Either way the field is no longer what `@state`
 * promises, and nothing says so.
 *
 * A second `@state` on the name is reported too: the instance already has the field as state, and development says
 * so as `RMD050`, through the decorator and written by the build alike. A member that exists in types only is not
 * reported — `declare open: true`, an `abstract` member, an overload's signature.
 */
export interface StateHiddenByASubclassIssue {
  /** The subclass. */
  component: string;
  /** The member that hides the field. */
  member: string;
  /** The class the `@state` field is declared on. */
  base: string;
  file: string;
  line: number;
  column: number;
}

const NOTHING_AT_RUN_TIME = new Set([ts.SyntaxKind.DeclareKeyword, ts.SyntaxKind.AbstractKeyword]);

export const stateHiddenByASubclass = {
  id: "state-hidden-by-a-subclass",

  report: {
    /** An ERROR: the field stops rendering on write, or answers differently with the build and without it. */
    severity: "error",
    reportedWhen:
      "a subclass declares a member — a field, a parameter property, a getter, a method, a second `@state` — named as a `@state` field it inherits",
    heading: (found) => `${found.length} member(s) that hide a \`@state\` field they inherit:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}>.${issue.member} hides the \`@state\` field <${issue.base}>.${issue.member}: writing it`,
      `    renders nothing again, or it answers in place of the state.`,
    ],
    advice:
      "Leave the name to the state. To start a subclass at another value, set it where the base can see it — a\n" +
      "prop the base reads in its initializer, or a write in the subclass's constructor after `super()`:\n\n" +
      "    constructor(...args) { super(...args); this.count = 5; }\n\n" +
      "To keep a value of its own, give it another name.",
  },

  read(cls, { self, resolve }) {
    const inherited = new Map<string, string>();
    for (const base of classChain(cls, resolve).slice(1)) {
      for (const member of base.members) {
        if (!ts.isPropertyDeclaration(member) || !hasDecorator(member, "state", resolve)) continue;
        const name = memberName(member);
        if (name !== undefined && !inherited.has(name)) inherited.set(name, base.name?.text ?? "(anonymous)");
      }
    }
    if (inherited.size === 0) return [];

    const found: StateHiddenByASubclassIssue[] = [];
    const report = (name: string, at: ts.Node) =>
      found.push({ component: self.name, member: name, base: inherited.get(name) as string, ...positionOf(at) });
    for (const member of cls.members) {
      // A parameter property — `constructor(public open: boolean)` — is a field of the subclass, written in the
      // constructor's parameters.
      if (ts.isConstructorDeclaration(member)) {
        for (const parameter of member.parameters) {
          if (!ts.isParameterPropertyDeclaration(parameter, member) || !ts.isIdentifier(parameter.name)) continue;
          if (inherited.has(parameter.name.text)) report(parameter.name.text, parameter.name);
        }
        continue;
      }
      const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
      if (modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)) continue;
      // Types only, nothing at run time: `declare open: true` narrows the field, `abstract` and an overload's
      // signature have no body. The state is still what answers.
      if (modifiers?.some((modifier) => NOTHING_AT_RUN_TIME.has(modifier.kind))) continue;
      if (ts.isFunctionLike(member) && !("body" in member && member.body)) continue;
      const name = memberName(member);
      if (name === undefined || !inherited.has(name)) continue;
      report(name, member.name as ts.Node);
    }
    return found;
  },
} as const satisfies Rule<StateHiddenByASubclassIssue>;
