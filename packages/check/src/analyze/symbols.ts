import ts from "typescript";

/**
 * What a name stands for: here, where it was imported from, and past every alias.
 */
export function symbolReader({ checker }: { checker: ts.TypeChecker }) {
  function resolve(id: ts.Node): ts.Symbol | undefined {
    /**
     * `({ id })` — the identifier is the property's name AND a reference to a value, and
     * `getSymbolAtLocation` answers with the property. What every caller here is asking is what the
     * VALUE is, so the shorthand is asked its own question.
     *
     * Found by planting a props object written `({ id })` after the long form was fixed: the id
     * table could not read it, which marked the project's ids unreadable and switched the whole id
     * family off.
     */
    if (ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id) {
      const value = checker.getShorthandAssignmentValueSymbol(id.parent);
      if (value !== undefined) return value.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(value) : value;
    }
    let symbol = checker.getSymbolAtLocation(id);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol;
  }

  /**
   * The symbol as WRITTEN, alias unfollowed — the other half of `resolve`.
   *
   * `late-request-read` is the rule that needs it: an app is entitled to its own function called
   * `requestContext`, so identity is the module specifier the reader typed, and reaching that means
   * holding the local symbol whose declaration is the `ImportSpecifier` itself. Followed through
   * the alias, the declaration is core's and says nothing about how this file reached it.
   */
  function resolveLocal(id: ts.Node): ts.Symbol | undefined {
    return checker.getSymbolAtLocation(id);
  }

  /**
   * ONE hop along an alias chain, which is what walking a re-export needs.
   *
   * `resolve` jumps to the end and `resolveLocal` does not move at all, and neither can answer
   * "which module did this binding come from" for `export { list } from "@ramonda/core"` in an
   * app's own `ui` module: the end is core's declaration, whose path differs per project, and the
   * start is an import naming `./ui`. Stepping is the only way to read the chain the reader wrote.
   */
  function resolveStep(id: ts.Node): ts.Symbol | undefined {
    const symbol = checker.getSymbolAtLocation(id);
    if (symbol === undefined || (symbol.flags & ts.SymbolFlags.Alias) === 0) return undefined;
    return checker.getImmediateAliasedSymbol(symbol);
  }

  function bindingSymbol(element: ts.ArrayBindingElement | undefined): ts.Symbol | undefined {
    if (!element || !ts.isBindingElement(element) || !ts.isIdentifier(element.name)) return undefined;
    return checker.getSymbolAtLocation(element.name);
  }

  return { resolve, resolveLocal, resolveStep, bindingSymbol };
}
