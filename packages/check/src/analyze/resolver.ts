import type { InstalledPackages } from "../installed";
import ts from "typescript";
import {
  theFormType,
  formValueOf,
  propertyNames,
  hookOptions,
  formCast,
  formTypeOf,
  aFormFits,
  formReset,
} from "./forms";
import { type FirstRender, firstRenderOf } from "../rules/first-render";
import { type FunctionProps, functionPropsOf } from "../rules/function-props";
import type { Resolver } from "../rules/rule";
import { coreExportName, importedFromPackage } from "../rules/core-import";
import { DOM_STUB_FILE } from "../rules/platform";
import { directSubclasses } from "./classes";
import { markupReader } from "../rules/markup";
import type { Installed, ReachedRead } from "../installed";
import type { ComponentNode } from "./types";

/**
 * The questions a rule may ask of the program.
 */
export function resolverFor({
  program,
  checker,
  resolve,
  resolveLocal,
  resolveStep,
  serverRendering,
  sources,
  packages,
  readsOfInstalled,
  splicedComponent,
}: {
  program: ts.Program;
  checker: ts.TypeChecker;
  resolve: (id: ts.Node) => ts.Symbol | undefined;
  resolveLocal: (id: ts.Node) => ts.Symbol | undefined;
  resolveStep: (id: ts.Node) => ts.Symbol | undefined;
  serverRendering: { found: boolean };
  sources: ts.SourceFile[];
  packages: InstalledPackages;
  readsOfInstalled: (installed: Installed) => readonly ReachedRead[];
  splicedComponent: (symbol: ts.Symbol) => ComponentNode | undefined;
}) {
  /** `HTMLFormElement`, found once it is first asked about — most runs never ask. */
  let form: { type: ts.Type | undefined } | undefined;

  const theForm = () => (form ??= { type: theFormType(program, checker) }).type;

  /** What a server render surely runs; built on the first `firstRender()`. */
  let firstRender: FirstRender | undefined;

  /** What components call of what they are handed; built on the first `functionProps()`. */
  let functionProps: FunctionProps | undefined;

  /** base → the classes that extend it directly; built on the first `subclassesOf`. */
  let subclassMap: Map<ts.ClassLikeDeclaration, ts.ClassLikeDeclaration[]> | undefined;

  /**
   * `resolve`, with every other question hung on it — see the `Resolver` note in `rules/rule.ts`.
   *
   * Attached rather than threaded as a second parameter because `resolve` already reaches every
   * helper that needs it, and a parameter a caller can forget is the shape that silenced every tree
   * rule for a commit.
   *
   * The SAME object as `resolve`, deliberately: `Object.assign` mutates it, so a caller holding
   * either one can ask either question.
   */
  const resolver: Resolver = Object.assign(resolve, {
    coreName: (id: ts.Node) => coreExportName(id, resolveLocal, resolveStep, resolve),
    fromPackage: (id: ts.Node, pkg: string, exportedAs?: string) =>
      importedFromPackage(id, pkg, resolveLocal, resolveStep, exportedAs),
    formValue: (expression: ts.Expression) => formValueOf(checker.getTypeAtLocation(expression)),
    holdsOnlyText: (expression: ts.Expression) => {
      const type = checker.getTypeAtLocation(expression);
      const TEXT =
        ts.TypeFlags.StringLike |
        ts.TypeFlags.NumberLike |
        ts.TypeFlags.BigIntLike |
        ts.TypeFlags.BooleanLike |
        ts.TypeFlags.Null |
        ts.TypeFlags.Undefined |
        ts.TypeFlags.Void;
      return (type.isUnion() ? type.types : [type]).every((member) => (member.flags & TEXT) !== 0);
    },
    isSurelyThere: (expression: ts.Expression) => {
      // Without it a type does not say that a value may be missing.
      const isStrictUnlessSaid = Number(ts.versionMajorMinor.split(".")[0]) >= 6;
      const { strict = isStrictUnlessSaid, strictNullChecks = strict } = program.getCompilerOptions();
      if (!strictNullChecks) return false;
      const type = checker.getTypeAtLocation(expression);
      const THERE = ts.TypeFlags.StringLike | ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive;
      return (type.isUnion() ? type.types : [type]).every(
        (member) => (member.flags & THERE) !== 0 && !(member.isStringLiteral() && member.value === ""),
      );
    },
    propertyNames: (expression: ts.Expression) => propertyNames(checker.getTypeAtLocation(expression), checker),
    hookOptions: (hook: ts.Expression) => hookOptions(checker.getTypeAtLocation(hook), checker),
    rendersOnServer: () => serverRendering.found,
    firstRender: () => (firstRender ??= firstRenderOf(sources, resolver)),
    functionProps: () => (functionProps ??= functionPropsOf(sources, resolver)),
    isArray: (expression: ts.Expression) => {
      const type = checker.getNonNullableType(checker.getTypeAtLocation(expression));
      const members = type.isUnion() ? type.types : [type];
      if (members.some((member) => (member.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0)) return undefined;
      return members.every((member) => checker.isArrayType(member) || checker.isTupleType(member));
    },
    installed: (name: ts.Node) => {
      const symbol = resolve(name);
      return symbol === undefined ? undefined : packages.named(symbol);
    },
    readsOfInstalled,
    markupOf: (tag: ts.JsxTagNameExpression) => markup.ofTag(tag),
    installedStableProps: (name: ts.Node) => {
      const symbol = resolve(name);
      if (symbol === undefined) return undefined;
      const node = splicedComponent(symbol);
      return node === undefined ? undefined : new Set(node.stableProps ?? []);
    },
    typeLiterals: (expression: ts.Expression, absentAs?: string) => {
      const type = checker.getTypeAtLocation(expression);
      const read: string[] = [];
      for (const member of type.isUnion() ? type.types : [type]) {
        // A stand-in's mark — `keyof HTMLElementEventMap` is `"stub:HTMLElementEventMap"` here — names
        // nothing the DOM lib would: what that type can be is not read.
        if (member.isStringLiteral() && member.value.startsWith("stub:")) return undefined;
        if (member.isStringLiteral()) read.push(member.value);
        else if (absentAs !== undefined && (member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) !== 0)
          read.push(absentAs);
        else return undefined;
      }
      return read;
    },
    formCast: (outer: ts.AsExpression | ts.TypeAssertion) => formCast(outer, theForm(), checker),
    mayBeFromTheDom: (expression: ts.Expression) => {
      const type = checker.getNonNullableType(checker.getTypeAtLocation(expression));
      return (type.isUnion() ? type.types : [type]).some((member) => {
        if ((member.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
        const declarations = checker.getApparentType(member).getSymbol()?.declarations ?? [];
        return declarations.some((declared) => {
          const file = declared.getSourceFile();
          return file.fileName === DOM_STUB_FILE || program.isSourceFileDefaultLibrary(file);
        });
      });
    },
    isDefaultLibrary: (file: ts.SourceFile) => program.isSourceFileDefaultLibrary(file),
    subclassesOf: (cls: ts.ClassLikeDeclaration) => {
      subclassMap ??= directSubclasses(program, resolve);
      const found: ts.ClassLikeDeclaration[] = [];
      for (let index = -1; index < found.length; index++) {
        const at = index < 0 ? cls : found[index];
        for (const sub of subclassMap.get(at) ?? []) if (sub !== cls && !found.includes(sub)) found.push(sub);
      }
      return found;
    },
    mayBeAForm: (expression: ts.Expression) => {
      // A form, a type that cannot be read, or one a form fits — `Element`, as `querySelector("form")` is typed.
      const type = checker.getTypeAtLocation(expression);
      return formTypeOf(type, theForm(), checker) !== "other" || aFormFits(type, theForm(), checker);
    },
    formReset: (node: ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.BindingElement) =>
      formReset(node, theForm(), checker),
  });

  /** What each component's markup is to the markup around it. */
  const markup = markupReader(resolver);

  return { resolver, markup };
}
