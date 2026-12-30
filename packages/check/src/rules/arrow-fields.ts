import ts from "typescript";
import { positionOf } from "../syntax";
import type { Rule, RuleContext, TextEdit } from "./rule";

/**
 * A class field holding a function literal.
 *
 * Ramonda binds every method to its instance, so `onPick = (id) => this.select(id)` buys exactly
 * nothing over `onPick(id) { this.select(id) }` — and costs one closure per instance, which for a
 * list of a thousand rows is a thousand closures.
 *
 * The check is syntactic on purpose. At runtime the two are indistinguishable: by the time anything
 * could look, `bindInstanceMethods` has already written a bound function onto the instance under
 * every method's name, and a field holding `debounce(this.save, 200)` is a function there too — and
 * that one is legitimate, because a wrapper cannot be expressed as a method. Only the source can
 * tell a function LITERAL from a call that returns one.
 */
export interface ArrowFieldIssue {
  /** The class the field is on. */
  component: string;
  field: string;
  file: string;
  line: number;
  column: number;
  /** Whether the body mentions `this` — which decides whether it becomes a method or leaves the class. */
  readsThis: boolean;
  /** The method, where writing one changes nothing but where the function lives. */
  edit?: TextEdit;
}

/** Names core reads itself, or puts on the instance before it binds: a method of that name is not bound. */
const CORE_NAMES = new Set(["constructor", "render", "props", "options", "use"]);

/**
 * The field written as a method, or nothing where the two are not the same:
 *
 * - core binds no `#private` method, and none under a name of its own;
 * - a type on the field gives the arrow's parameters theirs, and a method has nowhere to put it;
 * - a method over a field some other base declares is TS2425, so only a class directly on core's;
 * - an interface merged with the class may hold the member too, and a method there is a duplicate;
 * - an arrow that always throws is typed `never`, and a method `void`, which its callers would see;
 * - a field that is written over, decorated or optional is more than the function in it;
 * - a comment in the text that goes would go with it.
 */
function asMethod(
  cls: ts.ClassLikeDeclaration,
  member: ts.PropertyDeclaration,
  resolve: RuleContext["resolve"],
): TextEdit | undefined {
  const { name, initializer: arrow } = member;
  if (arrow === undefined || !ts.isArrowFunction(arrow) || !ts.isIdentifier(name)) return undefined;
  if (CORE_NAMES.has(name.text)) return undefined;
  if (member.type !== undefined || member.questionToken !== undefined || member.exclamationToken !== undefined) {
    return undefined;
  }
  const modifiers = member.modifiers ?? [];
  if (modifiers.some((one) => !KEPT.has(one.kind) && one.kind !== ts.SyntaxKind.ReadonlyKeyword)) return undefined;

  const base = cls.heritageClauses?.find((one) => one.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
  const extended = base === undefined ? undefined : resolve.coreName(base);
  if (extended !== "Component" && extended !== "Hook") return undefined;
  const files = new Set([cls, ...resolve.subclassesOf(cls)].map((one) => one.getSourceFile()));
  if ([...files].some((file) => isWrittenOver(file, name.text))) return undefined;
  if (cls.name !== undefined && hasAnInterface(member.getSourceFile(), cls.name.text)) return undefined;
  if (ts.isBlock(arrow.body) && arrow.type === undefined && mayOnlyThrow(arrow.body)) return undefined;

  const text = member.getSourceFile().text;
  const { body, parameters, typeParameters, type } = arrow;
  const from = member.getStart();
  const signatureEnd = type?.getEnd() ?? arrow.equalsGreaterThanToken.getStart();
  const asynchronous = arrow.modifiers?.[0];
  const signature = text.slice(asynchronous?.getEnd() ?? arrow.getStart(), signatureEnd).trim();
  const dropped = [
    text.slice(from, name.getStart()),
    text.slice(name.getEnd(), arrow.getStart()),
    signature,
    text.slice(signatureEnd, body.getStart()),
    text.slice(arrow.getEnd(), member.getEnd()),
  ];
  if (dropped.some((part) => part.includes("/*") || part.includes("//"))) return undefined;

  // `id => …`: the one parameter an arrow may write without parentheses.
  const bare = typeParameters === undefined && parameters.length === 1 && !signature.startsWith("(");
  const before = modifiers.filter((one) => KEPT.has(one.kind)).map((one) => `${one.getText()} `);
  const block = ts.isBlock(body) ? body.getText() : `{ return ${body.getText()}; }`;
  return {
    from,
    to: member.getEnd(),
    text: `${before.join("")}${asynchronous === undefined ? "" : "async "}${name.text}${bare ? `(${signature})` : signature} ${block}`,
    says: `\`${name.text} = … => …\` → a method`,
  };
}

/** What a method may say of itself as a field does. `readonly` it may not, and needs not. */
const KEPT = new Set([
  ts.SyntaxKind.PublicKeyword,
  ts.SyntaxKind.ProtectedKeyword,
  ts.SyntaxKind.PrivateKeyword,
  ts.SyntaxKind.OverrideKeyword,
]);

/** Whether the file declares an interface of this name, at any depth. */
function hasAnInterface(file: ts.SourceFile, name: string): boolean {
  const look = (node: ts.Node): boolean =>
    (ts.isInterfaceDeclaration(node) && node.name.text === name) || (ts.forEachChild(node, look) ?? false);
  return look(file);
}

/**
 * Whether the body may end in a `throw` on every path: it has one, no `return`, and its last statement is
 * not a plain one that runs to its end.
 */
function mayOnlyThrow(body: ts.Block): boolean {
  const last = body.statements.at(-1);
  if (last === undefined || ts.isExpressionStatement(last) || ts.isVariableStatement(last)) return false;
  let throws = false;
  let returns = false;
  (function look(node: ts.Node): void {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    throws ||= ts.isThrowStatement(node);
    returns ||= ts.isReturnStatement(node);
    ts.forEachChild(node, look);
  })(body);
  return throws && !returns;
}

/** Whether anything in the file assigns a member of this name, on whatever object. */
function isWrittenOver(file: ts.SourceFile, name: string): boolean {
  let written = false;
  (function look(node: ts.Node): void {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === name
    ) {
      written = true;
    }
    if (!written) ts.forEachChild(node, look);
  })(file);
  return written;
}

/**
 * Function literals held in fields, on a class this analyzer already calls a component.
 *
 * Deliberately narrow: an arrow or a `function` written IN the field. A field initialised from a
 * call — `debounce(this.save, 200)`, `memoize(fn)` — is left alone, because a wrapper has nowhere
 * else to live and the value is a function only after the call has run.
 */
export const arrowFields = {
  id: "arrow-fields",

  report: {
    severity: "error",
    reportedWhen:
      "a class field holds a function literal, so every instance builds a fresh one and props " +
      "comparison can never match",
    heading: (found) => `${found.length} class field(s) holding a function literal:`,
    lines: (field) => [
      `  ${field.file}:${field.line}:${field.column}`,
      `    ${field.component}.${field.field} — ` +
        (field.readsThis
          ? "write it as a method. Ramonda binds every method to its instance, so it keeps `this`\n" +
            "    when it is passed to an element, and one function is shared by every instance."
          : "it does not read `this`, so move it out of the class — a module constant is built once\n" +
            "    rather than once per instance."),
      "",
    ],
    advice:
      "A field initialised from a CALL is a different thing and is not reported: `debounce(this.save, 200)`\n" +
      "has nowhere else to live. This is about a function written in the field itself.",
  },

  read(cls, { self, resolve }) {
    const found: ArrowFieldIssue[] = [];

    for (const member of cls.members) {
      if (!ts.isPropertyDeclaration(member) || !member.initializer) continue;
      // `static` is not an instance member: it exists once per class, so there is no closure per
      // instance to save and nothing for method binding to have done. A static arrow is a plain
      // constant that happens to be callable.
      if (member.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) continue;
      const value = member.initializer;
      if (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) continue;

      let readsThis = false;
      const look = (n: ts.Node): void => {
        if (n.kind === ts.SyntaxKind.ThisKeyword) readsThis = true;
        // A nested class or a `function` re-binds `this`, so what is inside one says nothing
        // about whether THIS field needs the instance.
        if (ts.isClassDeclaration(n) || ts.isClassExpression(n) || ts.isFunctionDeclaration(n)) return;
        if (!readsThis) ts.forEachChild(n, look);
      };
      ts.forEachChild(value, look);

      const edit = readsThis ? asMethod(cls, member, resolve) : undefined;

      found.push({
        component: self.name,
        field: member.name.getText(),
        ...positionOf(member.name),
        readsThis,
        ...(edit ? { edit } : {}),
      });
    }

    return found;
  },
} as const satisfies Rule<ArrowFieldIssue>;
