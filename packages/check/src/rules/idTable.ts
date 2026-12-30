import { dirname, resolve as resolvePath } from "node:path";
import ts from "typescript";
import { positionOf } from "../syntax";
import { coreElementTag } from "./coreElements";
import { openingOf, tagOf } from "./element";
import { follow, type Looking } from "./follow-value";
import { NAMES_IT } from "./naming";
import { enclosingElement } from "./html";
import { formTableFor } from "./formTable";
import type { FormControl, IdReference, LazySite, ProjectContext, Resolver, UnreadableId } from "./rule";

/**
 * The project's ids, and every place one is named — the fifth subject, built in one pass.
 *
 * Collected from EVERY JSX element, host tags and components alike. A component matters here for
 * one specific reason that is easy to miss: `<TextField id="email" />` is where the literal lives
 * when the host element inside `TextField` writes `id={this.props.id}`. Reading only host tags
 * would put that project's ids beyond reach while filling `unreadable` with the pass-through, and
 * the table would then be silent about a project that is in fact entirely readable.
 */

/**
 * The attributes that NAME an id.
 *
 * Both spellings of the label association are here — `for` as HTML writes it, `htmlFor` as the JSX
 * borrows it. They were not equivalent while these rules were being written; see
 * {@link LABELS_A_CONTROL} for what was measured and what core now does about it.
 */
export const NAMES_AN_ID: ReadonlySet<string> = new Set([
  "for",
  "aria-labelledby",
  "aria-describedby",
  "aria-controls",
  "aria-owns",
  "aria-activedescendant",
  "aria-details",
  "aria-errormessage",
  "aria-flowto",
  "htmlFor",
]);

/**
 * The attributes that point a label at a control, shared by the two rules that ask.
 *
 * **Both spellings, and that is newer than it looks.** `htmlFor` used to associate nothing: an HTML
 * attribute is written through `setAttribute`, which lowercases the name, and core special-cased
 * `className` into `class` while having no such case for its twin. Measured while these rules were
 * being written — `<label htmlFor="a">` rendered `htmlfor="a"` and `label.htmlFor` read `""` — and
 * core now implements the pair the documentation had always described as one rule.
 */
export const LABELS_A_CONTROL: ReadonlySet<string> = new Set(["for", "htmlFor"]);

/**
 * `input` types that carry their own name, or have no name to carry.
 *
 * `submit`, `reset` and `button` are named by their `value`, and by a browser default when there is
 * none — so they are never nameless. `hidden` is not rendered at all. `image` is named by its `alt`,
 * which is `unnamed-image`'s subject and not these rules'.
 */
export const NAMES_ITSELF: ReadonlySet<string> = new Set(["submit", "reset", "button", "hidden", "image"]);

/**
 * The elements a reader has to be told the purpose of, because nothing about them says it.
 *
 * HTML's labelable elements, minus `button`. A button is named by what is INSIDE it — the text on
 * it is its name — so a button with content is never nameless, and one with none is an empty
 * element rather than an unlabelled control.
 *
 * `meter` and `progress` are here for the reason the other three are: each renders a value and
 * nothing else, so a reader is told "50%" with no word for what is at 50% — WAI-ARIA 1.2 marks both
 * "Accessible Name Required: True". They are labelable exactly as an `<input>` is.
 *
 * `output` is labelable too and is NOT here: its role is `status`, a live region read out as it
 * changes, and ARIA requires no name of it. Here, it failed five correct readouts in this
 * repository's playgrounds. A `<label for>` naming one is still a label that names something — see
 * `label-that-names-nothing`, which keeps its own list of what a label may point at.
 */
const CONTROLS: ReadonlySet<string> = new Set(["input", "select", "textarea", "meter", "progress"]);

/** Whether a `<label>` encloses this element within the same render. */
function insideALabel(element: ts.JsxElement | ts.JsxSelfClosingElement): boolean {
  let at = enclosingElement(element);
  while (at !== undefined) {
    if (tagOf(at) === "label") return true;
    at = enclosingElement(at);
  }
  return false;
}

/**
 * What a JSX attribute's value says, when it says anything this can read in full.
 *
 * A NAME is followed to its declaration, exactly as `attr` follows one, and for a reason this table
 * feels harder than the per-element family does: keeping ids in one module is the ordinary way to
 * make two references agree, and reading only the literal turned that into a project-wide silence.
 * Measured with `fixtures/id-table-hop` — one `<h2 id={SUMMARY_ID}>` marked the project's ids
 * unreadable, and a mistyped `aria-labelledby` and a fragment link to nowhere in the same file were
 * both reported by nothing.
 */
function literalOf(value: ts.JsxAttributeValue | undefined, resolve: Resolver): string | undefined {
  if (value === undefined) return undefined;
  if (ts.isStringLiteral(value)) return value.text;
  if (ts.isJsxExpression(value) && value.expression !== undefined) {
    // A template with no substitutions is a literal that happens to be written in backticks, and
    // `literal` covers it; anything else has to settle on ONE answer or it is not read at all.
    return follow(value.expression, resolve, LITERAL)?.value;
  }
  return undefined;
}

/**
 * The same boundaries the element family's reader takes, and they matter more here.
 *
 * A branch or a call has no single answer, and this table's answer is used to say an id EXISTS —
 * so a guess would silence a real report rather than cause a false one, which is the quieter and
 * worse direction. A module `const` is one answer written once and counts.
 */
const LITERAL: Looking<string> = {
  leaf: (expression) => (ts.isStringLiteralLike(expression) ? expression.text : undefined),
  throughModuleScope: true,
  throughBranches: false,
  throughCalls: false,
  throughMutableBindings: false,
  throughMemoizedCalls: true,
};

/**
 * The literal head of a template — `row-` from `` `row-${i}` ``.
 *
 * `undefined` when the template begins with a substitution, which can produce anything and so
 * proves nothing about what the id may be.
 */
function prefixOf(value: ts.JsxAttributeValue | undefined): string | undefined {
  if (value === undefined || !ts.isJsxExpression(value) || value.expression === undefined) return undefined;
  const written = value.expression;
  if (!ts.isTemplateExpression(written)) return undefined;
  return written.head.text.length > 0 ? written.head.text : undefined;
}

/** Builds the table. One walk of every file, whatever rules end up asking about it. */
export function idTableFor(sources: readonly ts.SourceFile[], resolve: Resolver): ProjectContext {
  const ids = new Set<string>();
  const prefixes: string[] = [];
  const unreadable: UnreadableId[] = [];
  const references: IdReference[] = [];
  const controls: FormControl[] = [];
  const lazySites: LazySite[] = [];

  const readElement = (element: ts.JsxElement | ts.JsxSelfClosingElement): void => {
    const opening = openingOf(element);
    readLazy(opening, resolve, lazySites);
    /**
     * A COMPONENT that IS an element counts as that element here too.
     *
     * `<Select>` and `<TextArea>` are how core makes an author write a `<select>` and a
     * `<textarea>`, and this table decides which elements are CONTROLS — so reading only the
     * written tag meant an unlabelled `<Select>` was not a control at all and
     * `control-with-no-label` never met it. Measured beside an `<input>` carrying the identical
     * fault, which was reported.
     */
    const hostTag = tagOf(element) ?? coreElementTag(opening.tagName, resolve);
    // A component tag reads as `undefined`; its own name is what a report shows.
    const tag = hostTag ?? opening.tagName.getText();

    /**
     * A spreading element is not asked about its own REFERENCES, and does not silence the table.
     *
     * The first half is the stance the per-element family already takes: a spread may carry the
     * very attribute a rule is about. The second half is the line this family draws and the note on
     * `ProjectContext.unreadable` defends — measured, counting a spread as an unreadable id would
     * have silenced every rule here in every project in this repository.
     *
     * ## What it may NOT do is throw away an id that is written out
     *
     * This used to `return` here, so an element that spread anything at all contributed nothing —
     * including an `id` spelled out on the very same tag. Every rule in this family reports an
     * ABSENCE, so an id dropped from the table is a report against correct markup. Measured on a
     * plant: `<h2 {...rest} id="pricing">` with `<a href="#pricing">` beside it, and the link was
     * reported as going nowhere. So was a `<label htmlFor="email">` whose `<input {...rest}
     * id="email">` was one line below it.
     *
     * Both orders are recorded, and that is not the same asymmetry the element rules take. There,
     * widening what is reported can only add false reports, so a spread that could reach over the
     * attribute has to silence it. Here it is the reverse: widening the set of known ids can only
     * PREVENT a report and never cause one, which is the same sentence the literal `id` on a
     * component tag is already kept for.
     */
    const spreads = opening.attributes.properties.some(ts.isJsxSpreadAttribute);

    if (!spreads && hostTag !== undefined && CONTROLS.has(hostTag)) readControl(element, hostTag);

    for (const attribute of opening.attributes.properties) {
      if (!ts.isJsxAttribute(attribute)) continue;

      const name = attribute.name.getText();

      if (name.toLowerCase() === "id") {
        const written = literalOf(attribute.initializer, resolve);
        if (written !== undefined) {
          ids.add(written);
          continue;
        }
        const prefix = prefixOf(attribute.initializer);
        if (prefix !== undefined) {
          prefixes.push(prefix);
          continue;
        }

        /**
         * An `id` this cannot read silences the whole family — but only on a HOST element.
         *
         * Found by running the first version of this table against `apps/docs`, where both rules
         * went silent over `<ProfileCard id={this.id} />`. That `id` is a profile's id: it is handed
         * to `getProfile()` and never touches the DOM. A prop happening to be called `id` had
         * switched off two rules across the entire project.
         *
         * Nothing is lost by the narrowing, which is what makes it safe rather than convenient. A
         * component's `id` prop reaches the document only if that component writes it onto a host
         * element — and that host element is in the source too, where `id={this.props.id}` is
         * unreadable on its own terms and silences the family there. The pass-through is still
         * caught; only the data field is not.
         *
         * A LITERAL `id` on a component goes into the table above regardless, because widening the
         * set of known ids can only prevent a false report and never cause one.
         */
        // Not on a spreading element: `unreadable` silences every rule in the family, and that was
        // measured to be the wrong price for a spread — see `ProjectContext.unreadable`.
        if (hostTag !== undefined && !spreads) {
          unreadable.push({ written: attribute.getText(), ...positionOf(attribute) });
        }
        continue;
      }

      // Everything below is a REFERENCE, and a spreading element is not asked about its own.
      if (spreads) continue;

      if (NAMES_AN_ID.has(name) || NAMES_AN_ID.has(name.toLowerCase())) {
        const written = literalOf(attribute.initializer, resolve);
        if (written === undefined) continue;
        // `aria-labelledby` takes a LIST of ids, space-separated, and every one of them is a
        // reference. Reading it as a single id would report a working pair as missing.
        for (const target of written.split(/\s+/).filter((one) => one.length > 0)) {
          references.push({ attribute: name, target, tag, ...positionOf(attribute) });
        }
        continue;
      }

      // A fragment link — `href="#pricing"`. `#` alone is `link-without-a-destination`'s business.
      if (name.toLowerCase() === "href" && tag === "a") {
        const written = literalOf(attribute.initializer, resolve);
        if (written === undefined || !written.startsWith("#") || written.length === 1) continue;
        references.push({ attribute: name, target: written.slice(1), tag, ...positionOf(attribute) });
      }
    }
  };

  /** What the walk can see about how a control might be named. The judgement is the rule's. */
  const readControl = (element: ts.JsxElement | ts.JsxSelfClosingElement, tag: string): void => {
    const opening = openingOf(element);

    let type: string | undefined;
    let id: string | undefined;
    let opaqueId = false;
    let namingAttribute = false;
    let placeholder = false;

    for (const attribute of opening.attributes.properties) {
      if (!ts.isJsxAttribute(attribute)) continue;
      const name = attribute.name.getText().toLowerCase();

      if (name === "type") type = literalOf(attribute.initializer, resolve)?.toLowerCase();
      else if (name === "id") {
        const written = literalOf(attribute.initializer, resolve);
        if (written === undefined) opaqueId = true;
        else id = written;
      } else if (name === "placeholder") {
        /**
         * `placeholder=""` is not a name, and reading its PRESENCE as one put a report on the wrong
         * rule: `named-only-by-a-placeholder` told the author their placeholder is the only name
         * this control has, on a control that has no name at all, while `control-with-no-label` —
         * whose sentence that is — stayed quiet because a placeholder was written.
         *
         * A placeholder this cannot READ still counts. `placeholder={t("email")}` is somebody
         * putting words there, and only an empty literal is the source saying otherwise.
         */
        const written = literalOf(attribute.initializer, resolve);
        placeholder = written === undefined || written.trim().length > 0;
      } else if (NAMES_IT.has(name)) {
        /**
         * Written at all, in any form — with one exception the source settles itself.
         *
         * `aria-label={t("email")}` is somebody naming this control and whether the string is empty
         * is not a question this can answer, so anything unreadable counts. An EMPTY LITERAL is
         * different: `aria-label=""` and `aria-labelledby=""` name nothing, and reading their
         * presence as a name was a FALSE SILENCE — measured on a plant, `<input type="text"
         * aria-labelledby="" />` had no name at all and was reported by nothing, because the
         * attribute that names nothing had answered for the one that would have.
         *
         * The same shape as `placeholder=""` two branches up, found the same way and fixed the same
         * way. When a rule reads an attribute's PRESENCE as its meaning, ask what it SAYS.
         */
        const written = literalOf(attribute.initializer, resolve);
        if (written === undefined || written.trim().length > 0) namingAttribute = true;
      }
    }

    controls.push({
      tag,
      type,
      id,
      opaqueId,
      namingAttribute,
      placeholder,
      insideALabel: insideALabel(element),
      ...positionOf(opening),
    });
  };

  const walk = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) readElement(node);
    ts.forEachChild(node, walk);
  };

  for (const file of sources) walk(file);

  return { ids, prefixes, unreadable, references, controls, lazySites, resolve, forms: formTableFor(sources, resolve) };
}

/**
 * Whether the project could possibly define this id.
 *
 * Written once, here, rather than in each rule — the two rules in this family ask exactly the same
 * question and a second spelling of it is a second answer waiting to happen.
 */
export function couldExist(target: string, project: ProjectContext): boolean {
  if (project.ids.has(target)) return true;
  /**
   * The one quadratic path in the package — references × prefixes — and it is measured rather than
   * feared.
   *
   * Its worst case is a project where every id is a template and every reference resolves to
   * nothing, so every scan runs to the end. Generated at 4,000 components: 8,000 references against
   * 4,000 prefixes, 32 million comparisons, and the WHOLE run was 1.5 s and still linear against the
   * component count. A prefix fails on its first character, which is why.
   *
   * Written down so the shape is not a surprise if a project ever arrives that is large enough for
   * it to matter. The fix at that point is a trie, not a rewrite.
   */
  return project.prefixes.some((prefix) => target.startsWith(prefix));
}

/**
 * Records a `lazy` on core's `AsyncLoad`, with the module it actually names.
 *
 * Two silences, both taken from the runtime rather than invented:
 *
 * - **An explicit `cacheKey`** is the app's own claim about identity, and `claim()` believes it —
 *   two entries deliberately given one key are meant to share it.
 * - **Any SPREAD, on either side.** This rule is settled by an attribute that is NOT written, and
 *   a spread may be carrying it: `<AsyncLoad {...rest} lazy={…} />` where `rest` holds a
 *   `cacheKey` is correct code. An absent attribute is never provable past a spread, which is the
 *   asymmetry the element family already records.
 *
 * The `lazy` is followed one hop through a name, because a module-level `const loadPanel = () =>
 * import("./Panel")` is what the documentation now tells people to write — reading only the
 * attribute would go silent on the recommended spelling.
 */
function readLazy(opening: ts.JsxOpeningLikeElement, resolve: Resolver, into: LazySite[]): void {
  if (resolve.coreName(opening.tagName) !== "AsyncLoad") return;

  const attributes = opening.attributes.properties;
  if (attributes.some((attribute) => ts.isJsxSpreadAttribute(attribute))) return;

  let lazy: ts.Expression | undefined;
  for (const attribute of attributes) {
    if (!ts.isJsxAttribute(attribute)) continue;
    const name = attribute.name.getText();
    if (name === "cacheKey") return;
    if (name !== "lazy") continue;
    const value = attribute.initializer;
    if (value !== undefined && ts.isJsxExpression(value)) lazy = value.expression;
  }
  if (lazy === undefined) return;

  const built = ts.isIdentifier(lazy)
    ? resolve(lazy)?.declarations?.find((one): one is ts.VariableDeclaration => ts.isVariableDeclaration(one))
        ?.initializer
    : lazy;
  if (built === undefined) return;

  into.push({ text: built.getText(), module: moduleNamed(built), ...positionOf(opening) });
}

/**
 * The module a dynamic import inside this function names, resolved against the file it sits in.
 *
 * A RELATIVE specifier is the whole point: one string, and a different module per directory it is
 * written in. A bare one names the same package wherever it appears, so it is returned as written
 * and can never collide with itself. Anything that is not a literal is unreadable, and unreadable
 * means silent.
 */
function moduleNamed(built: ts.Expression): string | undefined {
  let found: string | undefined;
  (function look(node: ts.Node): void {
    if (found !== undefined) return;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [specifier] = node.arguments;
      if (specifier !== undefined && ts.isStringLiteralLike(specifier)) found = specifier.text;
      return;
    }
    ts.forEachChild(node, look);
  })(built);

  if (found === undefined) return undefined;
  if (!found.startsWith(".")) return found;
  return resolvePath(dirname(built.getSourceFile().fileName), found);
}
