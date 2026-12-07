import ts from "typescript";
import { unwrap } from "./follow-value";
import { FORM_ATTRIBUTES, propRead, type ComponentSite } from "./formTable";
import type { ProjectRule } from "./rule";

export interface FormFieldWithoutWhatTheFormNeedsIssue {
  /**
   * `missing` — a field inside a `@ramonda/form` form is written without one of the attributes the
   * form needs; `not-passed` — a component used inside such a form is not handed a prop a field in
   * it is written with; `bag-overrides` — what is handed for a spread of a prop on a field sets
   * one of those attributes the field writes before it to nothing, and no later spread sets it again; `bag-unreadable` — what is handed for it cannot be read;
   * `bag-without-a-handler` — what is handed for it carries a `value` (`checked`) and no handler, on
   * a field that writes none of its own;
   * `unreadable-component` — a component used inside such a form whose render this cannot read;
   * `form-not-attached` — a component holds a `Form` and renders no `<form onsubmit={this.X.submit}>`
   * for it; `form-in-a-hook` — a hook holds a `Form`, which no form can be recognised through.
   */
  kind:
    | "missing"
    | "not-passed"
    | "bag-overrides"
    | "bag-unreadable"
    | "bag-without-a-handler"
    | "unreadable-component"
    | "form-not-attached"
    | "form-in-a-hook";
  /** The component or tag the report is about. */
  component: string;
  /** The attributes, prop or field the report names. */
  detail: string;
  file: string;
  line: number;
  column: number;
}

/**
 * What a spread must carry beside its model: `nothing` when the field writes its own handler; on a
 * `text` field an `oninput` beside a `value`; on a `pick` (a select) either handler beside a `value`;
 * on a `box` either handler beside a `checked` — its `value` is only what the form sends; on an
 * `unread` input, whose `type` cannot be read, what a box wants when the spread hands `checked`, and
 * what a text field wants otherwise.
 */
type Wants = "nothing" | "text" | "pick" | "box" | "unread";

/** A prop a field takes, asked of the uses of the component that writes it. */
interface Need {
  owner: ts.ClassLikeDeclaration;
  /** The prop's name. */
  name: string;
  /** A spread of it on a field — `{...this.props.attrs}` — rather than one attribute. */
  bag: boolean;
  /** For a spread, what it must carry beside a model — see `Wants`. */
  wants: Wants;
  /** For a spread, what the field writes after it, which the spread cannot override. */
  shadowed: readonly string[];
  /** For a spread, the form's attributes the field writes before it, which the spread can take away. */
  overridable: readonly string[];
  /**
   * Whether the field it is for is inside a form already, where it is written or further down: then every
   * use hands it, inside a form or not.
   */
  held: boolean;
  /** For a spread, whether the field writes its own `onchange` — see `SpreadBag.changes`. */
  changes: boolean;
  /** Another prop a use may hand instead: a pick's other handler — see `AttributeSource`. */
  or?: string;
  /**
   * The prop the field's model comes from, `value={this.props.value}`: a use that hands none leaves the
   * field the user's, as a field written with no `value` is, and is asked nothing.
   */
  model?: string;
  /**
   * For a spread, the field's other spreads, each before or after it — by the prop that carries it at this
   * level, by what it holds once read, or unknown — and what the field writes after each (bug list #18).
   */
  siblings?: readonly Sibling[];
}

/**
 * Another spread on the same field: still a prop of this level's owner (`name`), or what a use hands for
 * it — the keys it sets to something and the keys it sets to nothing — or `unknown` when that cannot be
 * read, so nothing it may set or take away is known. With it, what the field writes after it.
 */
type Sibling = { after: boolean; shadowed: readonly string[] } & (
  | { name: string }
  | { keys: { set: ReadonlySet<string>; unset: ReadonlySet<string> } }
  | { unknown: true }
);

/** One attribute a field takes from a prop: no spread, nothing it wants beside it. */
const A_PROP = { bag: false, wants: "nothing", shadowed: [], overridable: [], changes: false } as const;

/**
 * A field inside a `@ramonda/form` form, written without everything the form needs.
 *
 * The form is recognised by one shape: `<form onsubmit={this.X.submit}>`, where `X` is a field of the
 * same class — its own or one it inherits — initialised `this.use(Form, …)` and `Form` is imported from
 * `@ramonda/form`. Every controlled field inside it — written in that render, in a component rendered
 * there (by its own render or one it inherits, and through every component it renders), or handed as
 * children to a component that places its children inside one — is written with all five of `name`,
 * `value` (`checked` on a box), `oninput`, `onblur` and `aria-invalid`, each by name.
 *
 * A component that takes them as props — a design system's `StyledInput`, writing
 * `name={this.props.name}` — is checked where it is USED inside a form, and at every use, inside a form
 * or not, when the field sits in a form of the component's own: each use hands each of those props by
 * name. A spread hands none for sure — its type does not say what it copies, and a getter, as a form
 * field's `inputValue` is, is not copied. A wrapper that hands its own props on, `<StyledInput
 * {...this.props} />`, is checked where IT is used, as `name={this.props.name}` is. A spread of a prop
 * on a field, `{...this.props.attrs}` — the usual way to let a caller overwrite a default — is checked
 * at every use, inside a form or not: each hands it as an object written there, sets none of the form's
 * attributes the field writes before it to nothing, and hands no `value` (`checked`) without an
 * `oninput` or `onchange` beside it, unless the field writes its own by name. Every spread on one field
 * is read with the others, in the order written, and each key is whoever writes it last — a spread, or
 * an attribute the field writes after it; a spread that is not a prop, or cannot be read, may write any
 * key, and nothing it may write is reported (bug list #18). A shorthand, `{ oninput }`, is followed to
 * the `const` it names.
 *
 * Reported as well, since a form this cannot recognise is a form whose fields this cannot check: a
 * component that holds a `Form` and renders no `<form onsubmit={this.X.submit}>` for it, a hook that
 * holds one, and a component used inside a form whose render this cannot read. Core's components and
 * the router's `Link` and `HashLevel` are not: they render no field of their own, and what is written
 * inside them is read where it is written. The router's outlet and the router itself render pages, and
 * are.
 */
export const formFieldWithoutWhatTheFormNeeds = {
  id: "form-field-without-what-the-form-needs",

  report: {
    severity: "error",
    reportedWhen:
      "a field inside a `@ramonda/form` form is written without `name`, `value`, `oninput`, `onblur` or " +
      "`aria-invalid`, a component used there is not handed one of them, or the form cannot be recognised",
    heading: (found) => `${found.length} field(s) or form(s) without what @ramonda/form needs:`,
    lines: (issue) => [
      `  ${issue.file}:${issue.line}:${issue.column}`,
      `    <${issue.component}> ${
        {
          missing: `is inside a @ramonda/form form and is written without ${issue.detail}.`,
          "not-passed": `is not handed \`${issue.detail}\`, which a field it writes in a @ramonda/form form is written with.`,
          "bag-overrides": `is handed \`${issue.detail}\` set to nothing, in what a field in it spreads, and nothing sets it again.`,
          "bag-without-a-handler": `is handed \`${issue.detail}\` with a value and no handler for it beside it — \`oninput\` on a text field, either \`oninput\` or \`onchange\` on a box or a select — so the field it is spread on cannot be changed.`,
          "bag-unreadable": `is handed \`${issue.detail}\` as something this cannot read — a field in it spreads it, so what it sets there, or takes away, cannot be shown.`,
          "unreadable-component":
            "is used inside a @ramonda/form form, and its render cannot be read to check its fields.",
          "form-not-attached": `holds a Form in \`${issue.detail}\` and renders no <form onsubmit={this.${issue.detail}.submit}>.`,
          "form-in-a-hook": `is a hook holding a Form in \`${issue.detail}\`; a form is recognised only where a component holds it.`,
        }[issue.kind]
      }`,
    ],
    advice:
      "A field inside a @ramonda/form form is written with each attribute the form needs, by name:\n\n" +
      "```tsx\n" +
      "const email = this.form.fields.email.$;\n\n" +
      "<input\n" +
      "  name={email.name}\n" +
      "  value={email.inputValue}\n" +
      "  oninput={email.oninput}\n" +
      "  onblur={email.onblur}\n" +
      "  aria-invalid={email.invalid}\n" +
      "/>\n" +
      "```\n\n" +
      "The form is the one in `<form onsubmit={this.form.submit}>`, where `form = this.use(Form, …)`.\n" +
      "A component that takes the attributes as props is handed every one of them wherever it is used\n" +
      "inside a form.\n\n",
  },

  read(project) {
    const { fields, bags, sites, holders, holdsNothing } = project.forms;
    const found: FormFieldWithoutWhatTheFormNeedsIssue[] = [];

    for (const holder of holders) {
      // Named by the field that holds it, which the report's advice writes as `this.<field>.submit`.
      if (holder.isHook) {
        const detail = holder.fields[0] ?? "form";
        found.push({ kind: "form-in-a-hook", component: holder.component, detail, ...where(holder) });
        continue;
      }
      for (const field of holder.unattached)
        found.push({ kind: "form-not-attached", component: holder.component, detail: field, ...where(holder) });
    }

    // Every class rendered inside a form, through every component it renders in turn.
    const inForm = new Set<ts.ClassLikeDeclaration>();
    const inContext = (owner: ts.ClassLikeDeclaration | undefined, local: boolean) =>
      local || (owner !== undefined && inForm.has(owner));
    for (let grew = true; grew; ) {
      grew = false;
      for (const site of sites) {
        if (site.target !== undefined && !inForm.has(site.target) && inContext(site.owner, site.inForm)) {
          inForm.add(site.target);
          grew = true;
        }
      }
    }
    for (const site of sites) {
      if (site.target === undefined && inContext(site.owner, site.inForm)) {
        found.push({ kind: "unreadable-component", component: site.tag, detail: site.tag, ...where(site) });
      }
    }

    // What the fields inside a form need from the components that write them — see `Need`.
    const queue: Need[] = [];
    // A prop handed bare — `<X value />` — is `true`; one written as nothing is nothing.
    const holdsNothingHanded = (value: ts.Expression | undefined) => value !== undefined && holdsNothing(value);
    const seen = new Set<string>();
    const ids = new Map<ts.ClassLikeDeclaration, number>();
    const need = (asked: Omit<Need, "owner"> & { owner: ts.ClassLikeDeclaration | undefined }) => {
      const { owner } = asked;
      if (owner === undefined) return;
      if (!ids.has(owner)) ids.set(owner, ids.size);
      const { name, bag, wants, shadowed, overridable, held, changes, or, model, siblings } = asked;
      const key = `${ids.get(owner)}|${name}|${bag}|${wants}|${shadowed.join(",")}|${overridable.join(",")}|${held}|${changes}|${or}|${model}|${siblingKey(siblings)}`;
      if (seen.has(key)) return;
      seen.add(key);
      queue.push({ ...asked, owner });
    };

    for (const field of fields) {
      if (!inContext(field.owner, field.inForm)) continue;
      const missing = FORM_ATTRIBUTES.filter((name) => field.attributes[name].kind === "missing");
      if (missing.length > 0) {
        found.push({
          kind: "missing",
          component: field.tag,
          detail: missing.map((name) => `\`${name}\``).join(", "),
          ...where(field),
        });
      }
      const value = field.attributes.value;
      const model = value.kind === "prop" ? value.prop : undefined;
      for (const name of FORM_ATTRIBUTES) {
        const source = field.attributes[name];
        if (source.kind === "prop") {
          need({ ...A_PROP, owner: field.owner, name: source.prop, or: source.or, model, held: field.inForm });
        }
      }
    }
    // A spread of props on a field, anywhere: what each use hands for it is read there.
    for (const bag of bags) {
      const wants: Wants = bag.handled
        ? "nothing"
        : bag.box
          ? "box"
          : bag.unread
            ? "unread"
            : bag.pick
              ? "pick"
              : "text";
      need({
        owner: bag.owner,
        name: bag.prop,
        bag: true,
        wants,
        shadowed: bag.shadowed,
        overridable: bag.overridable,
        held: false,
        changes: bag.changes,
        siblings: bag.siblings.map(
          ({ prop, after, shadowed }): Sibling =>
            prop === undefined ? { after, shadowed, unknown: true } : { after, shadowed, name: prop },
        ),
      });
    }

    // Each use by the component it renders: an item is asked of its own uses, not of every use there is.
    const usesOf = new Map<unknown, typeof sites>();
    for (const site of sites) {
      const uses = usesOf.get(site.target);
      if (uses === undefined) usesOf.set(site.target, [site]);
      else uses.push(site);
    }
    // Walked by its index, as `need` adds to it: no array shifted under every item.
    for (let at = 0; at < queue.length; at++) {
      const asked = queue[at];
      const { owner, name, bag, held } = asked;
      // A spread nothing it hands can make wrong — written first, on a field with its own handler — is
      // not asked about at all.
      if (bag && asked.wants === "nothing" && asked.overridable.length === 0) continue;
      for (const site of usesOf.get(owner) ?? []) {
        // What a field needs from a form is asked inside one — where it is written, or where the use is;
        // what a spread on it carries, everywhere.
        if (!bag && !held && !inContext(site.owner, site.inForm)) continue;
        // A use that hands the field no model — not by name, and through no spread that may carry it —
        // leaves it the user's: nothing is asked of it.
        const hands = (prop: string) =>
          (site.props.has(prop) && !holdsNothingHanded(site.props.get(prop))) ||
          site.spreadsOwnProps ||
          site.spreadMayHand === undefined ||
          site.spreadMayHand.has(prop);
        if (!bag && asked.model !== undefined && !hands(asked.model)) continue;
        // What a prop the use hands is, one level up: `onchange={this.props.change}` is `change` there.
        const through = (prop: string | undefined) => {
          const value = prop === undefined ? undefined : site.props.get(prop);
          return value === undefined ? undefined : propRead(value);
        };
        // A pick's handler, by either of its names.
        const handedAs =
          !bag && asked.or !== undefined && !site.props.has(name) && site.props.has(asked.or) ? asked.or : name;
        const next = { model: through(asked.model), or: handedAs === name ? through(asked.or) : undefined };
        const named = asked.or === undefined ? name : `${name}\` or \`${asked.or}`;
        const handed = site.props.get(handedAs);
        if (!site.props.has(handedAs)) {
          // A bag that may come through a spread is not written here, and cannot be read.
          if (bag && (site.spreadMayHand === undefined || site.spreadMayHand.has(name)))
            found.push({ kind: "bag-unreadable", component: site.tag, detail: name, ...where(site) });
          // Handed through the owner's own props, `{...this.props}`: asked of the owner's uses.
          else if (site.spreadsOwnProps) need({ ...asked, owner: site.owner, held: held || site.inForm });
          // Not handed by name: a spread may carry it or not — its type does not say what it copies.
          else if (!bag) found.push({ kind: "not-passed", component: site.tag, detail: named, ...where(site) });
          continue;
        }
        if (handed === undefined) continue;
        const prop = propRead(handed);
        if (prop !== undefined) {
          const siblings = bag ? siblingsAt(site, asked.siblings, holdsNothing) : asked.siblings;
          need({ ...asked, ...next, owner: site.owner, name: prop, held: held || site.inForm, siblings });
          continue;
        }
        if (!bag) {
          if (holdsNothing(handed))
            found.push({ kind: "not-passed", component: site.tag, detail: named, ...where(site) });
          continue;
        }
        // A bag handed as nothing — `attrs={undefined}` — spreads nothing, as one left off does.
        if (!holdsNothing(handed))
          readBag(handed, site, asked, siblingsAt(site, asked.siblings, holdsNothing), holdsNothing, found);
      }
    }

    // One prop spread on more than one field is asked once for each — what it wants differs — and its
    // bag is read at each use as many times: one report says it.
    const said = new Set<string>();
    return found.filter((issue) => {
      const key = `${issue.kind}|${issue.detail}|${issue.file}|${issue.line}|${issue.column}`;
      if (said.has(key)) return false;
      said.add(key);
      return true;
    });
  },
} as const satisfies ProjectRule<FormFieldWithoutWhatTheFormNeedsIssue>;

/**
 * What a use hands for an object prop: the keys it sets to something and the keys it sets to nothing, or
 * `undefined` when that cannot be read — not an object written there, or one with a spread in it, which may
 * set any key again wherever it stands.
 */
function keysHanded(
  handed: ts.Expression,
  holdsNothing: (expression: ts.Expression) => boolean,
): { set: Set<string>; unset: Set<string> } | undefined {
  const written = unwrap(handed);
  if (!ts.isObjectLiteralExpression(written) || written.properties.some(ts.isSpreadAssignment)) return undefined;
  const set = new Set<string>();
  const unset = new Set<string>();
  for (const property of written.properties) {
    // A method written in the bag — `oninput(event) { … }` — is a handler written there, as an arrow is.
    if (ts.isMethodDeclaration(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
      set.add(property.name.text);
      continue;
    }
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return undefined;
    const key = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : undefined;
    if (key === undefined) return undefined;
    // `{ oninput }` is `{ oninput: oninput }`, and the name is followed to what it holds. A key that holds
    // nothing — `{ oninput: undefined }` — carries no handler and sets no model, as core reads it.
    const held = ts.isPropertyAssignment(property) ? property.initializer : property.name;
    if (holdsNothing(held)) unset.add(key);
    else set.add(key);
  }
  return { set, unset };
}

/**
 * A field's other spreads as a use hands them: read where written as an object, followed up a level where
 * handed a prop of the use's owner, and unknown otherwise — or where the use may hand it through a spread.
 */
function siblingsAt(
  site: ComponentSite,
  siblings: readonly Sibling[] | undefined,
  holdsNothing: (expression: ts.Expression) => boolean,
): Sibling[] {
  return (siblings ?? []).map((sibling): Sibling => {
    if (!("name" in sibling)) return sibling;
    const { after, shadowed, name } = sibling;
    const nothing = { after, shadowed, keys: { set: new Set<string>(), unset: new Set<string>() } };
    if (!site.props.has(name)) {
      const mayCome = site.spreadsOwnProps || site.spreadMayHand === undefined || site.spreadMayHand.has(name);
      return mayCome ? { after, shadowed, unknown: true } : nothing;
    }
    const handed = site.props.get(name);
    // Handed bare, `<X a />`, or as nothing: it spreads nothing.
    if (handed === undefined || holdsNothing(handed)) return nothing;
    const prop = propRead(handed);
    if (prop !== undefined) return { after, shadowed, name: prop };
    const keys = keysHanded(handed, holdsNothing);
    return keys === undefined ? { after, shadowed, unknown: true } : { after, shadowed, keys };
  });
}

/** A stable spelling of a field's other spreads, for telling one need from another. */
function siblingKey(siblings: readonly Sibling[] | undefined): string {
  return (siblings ?? [])
    .map(
      (one) =>
        `${one.after}:${one.shadowed.join("+")}:${
          "name" in one
            ? one.name
            : "unknown" in one
              ? "?"
              : `${[...one.keys.set].join("+")}/${[...one.keys.unset].join("+")}`
        }`,
    )
    .join(",");
}

/**
 * What a site hands for a spread on a field — an object written there — read with the field's other
 * spreads in the order they are written: a later one sets again what an earlier one set, or takes it away.
 * Each fault is reported on the spread that leaves it: the last one to set the value, or to take a handler
 * away. One that cannot be read leaves every key unknown, and nothing is reported that it may change.
 */
function readBag(
  handed: ts.Expression,
  site: ComponentSite,
  { name, wants, shadowed, overridable, changes }: Need,
  siblings: readonly Sibling[],
  holdsNothing: (expression: ts.Expression) => boolean,
  found: FormFieldWithoutWhatTheFormNeedsIssue[],
): void {
  const own = keysHanded(handed, holdsNothing);
  // What it hands cannot be read: one report, and nothing more is asked of it.
  if (own === undefined) {
    found.push({ kind: "bag-unreadable", component: site.tag, detail: name, ...where(site) });
    return;
  }
  // Every spread on the field in the order written, this one among them: what each sets and takes away
  // — nothing known for one that cannot be read here, or is still a prop handed further up — and what the
  // field writes after it.
  type Writer = {
    own: boolean;
    shadowed: readonly string[];
    keys?: { set: ReadonlySet<string>; unset: ReadonlySet<string> };
  };
  const writerOf = (sibling: Sibling): Writer => ({
    own: false,
    shadowed: sibling.shadowed,
    keys: "keys" in sibling ? sibling.keys : undefined,
  });
  const writers: Writer[] = [
    ...siblings.filter((one) => !one.after).map(writerOf),
    { own: true, shadowed, keys: own },
    ...siblings.filter((one) => one.after).map(writerOf),
  ];
  // Who has the last word on a key, walked back from the spread written last: an attribute the field
  // writes after a spread wins over it — even as nothing, `oninput={undefined}` — and a spread that cannot
  // be read may have it.
  const lastWord = (key: string): "field" | "unknown" | { own: boolean; set: boolean } | undefined => {
    for (const writer of [...writers].reverse()) {
      if (writer.shadowed.includes(key)) return "field";
      if (writer.keys === undefined) return "unknown";
      if (writer.keys.set.has(key)) return { own: writer.own, set: true };
      if (writer.keys.unset.has(key)) return { own: writer.own, set: false };
    }
    return undefined;
  };
  const ownWord = (key: string, set: boolean) => {
    const word = lastWord(key);
    return typeof word === "object" && word.own && word.set === set;
  };

  // A key this spread sets to nothing, and has the last word on, takes away what the field wrote before it.
  for (const key of own.unset) {
    if (!overridable.includes(key) || !ownWord(key, false)) continue;
    found.push({ kind: "bag-overrides", component: site.tag, detail: `${name}.${key}`, ...where(site) });
  }

  // `on:input` is the field's own handler as `oninput` is, however it reaches the field.
  // A handler counts when a spread has the last word on it — or one that cannot be read may.
  const handles = (key: string) => {
    const word = lastWord(key);
    return word === "unknown" || (typeof word === "object" && word.set);
  };
  // A box — or an input whose `type` cannot be read, handed `checked` — takes either handler.
  const box = wants === "box" || (wants === "unread" && handles("checked"));
  // A box's own `onchange`, written on the field, is a handler too.
  const carries =
    handles("oninput") ||
    handles("on:input") ||
    ((wants === "pick" || box) && (handles("onchange") || handles("on:change") || changes));
  // A value the field writes after the spread is the field's, whatever the spread says. Reported on the
  // spread that sets it last.
  const model = box ? "checked" : "value";
  const value = ownWord(model, true);
  if (wants !== "nothing" && value && !carries) {
    found.push({ kind: "bag-without-a-handler", component: site.tag, detail: name, ...where(site) });
  }
}

function where(at: { file: string; line: number; column: number }) {
  return { file: at.file, line: at.line, column: at.column };
}
