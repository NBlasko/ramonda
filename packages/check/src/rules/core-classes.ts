import ts from "typescript";
import { heritage } from "./render-reach";
import type { Resolver } from "./rule";

/**
 * Core's classes an app extends, and what extending one makes a class.
 *
 * A walk up the bases stops at core's declaration files, so `class Card extends ErrorBoundary` is known to
 * be a component only by the NAME core exports — hence two lists, each compared with core's source by a
 * test so a class core adds is not missed. One module, because two rules asked this question and each
 * carried its own copy of the walk (found by the branch review); the analyzer's own `componentKind`
 * answers it a third way, by name through the declaration files, and agrees with this for every shape
 * it reads.
 *
 * Not "any of core's classes": core also exports `ServerRedirect`, `Ref` and `State`, and a class
 * extending one is neither a component nor a hook. Nor "any of core's classes but `Hook`": `Listener`,
 * `Interval` and the rest are hooks.
 */
export const CORE_COMPONENTS: ReadonlySet<string> = new Set([
  "AsyncLoad",
  "Component",
  "ErrorBoundary",
  "Select",
  "TextArea",
]);

export const CORE_HOOKS: ReadonlySet<string> = new Set([
  "Active",
  "Armed",
  "Head",
  "Hook",
  "Interval",
  "Listener",
  "Portal",
  "Timeout",
]);

/**
 * What a class is to core — a component or a hook — through its own `extends` or a base of the app's,
 * by the first of core's classes the walk reaches. `undefined` for anything else.
 */
export function coreKindOf(cls: ts.ClassLikeDeclaration, resolve: Resolver): "component" | "hook" | undefined {
  for (const declaring of [cls, ...heritage(cls, resolve)]) {
    const base = declaring.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
      ?.expression;
    const core = base === undefined ? undefined : resolve.coreName(base);
    if (core === undefined) continue;
    return CORE_COMPONENTS.has(core) ? "component" : CORE_HOOKS.has(core) ? "hook" : undefined;
  }
  return undefined;
}
