---
title: Validation
description: Any Standard Schema library, when a message is ready to be seen, cross-field rules, and errors that only the server knows.
section: Forms
order: 99.2
---

# Validation

The form takes a **Standard Schema**. That is an interface, not a library — so bguard, zod,
valibot and arktype all work as they are, with no adapter and no dependency from this package
on any of them.

```tsx
import { object, string, email, minLength } from "bguard";

const schema = object({
  email: string().custom(email()),
  password: string().custom(minLength(8)),
});
```

```tsx
// zod, and the form code around it does not change
import { z } from "zod";

const schema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});
```

Whatever you pass, `defaultValues` and the `values` handed to `onSubmit` are typed from it.

## Input and output are not the same type — `InferIn` and `InferOut`

A schema often *changes* what goes through it: a string becomes a number, an absent field
becomes a default, a date string becomes a `Date`. So the form distinguishes the two sides.

- **`defaultValues`** is the input side — what the fields hold while being edited.
- **`onSubmit(values)`** receives the output side — coerced, defaulted, and only ever called
  when the schema is satisfied.

Which is why `onSubmit` never has to re-check anything or narrow a type. If it ran, the values
are valid.

`InferIn<S>` and `InferOut<S>` are those two sides, read off the schema. Name them when a function
outside the component has to take one — `function save(values: InferOut<typeof schema>)` — so the
signature follows the schema rather than repeating it.

## When a message appears

A form that is red before it has been filled in is telling someone off for not having typed
yet. So the answer and the *display* of the answer are two different things.

Validation runs continuously — `isValid` is always the real answer. A field's `error` is held
back until one of these is true:

- the field has been **blurred**, or
- the field has been **edited**, or
- a **submit has been attempted** — which reveals messages on every field, including the ones
  nobody visited.

That is the default. `validateOn` moves when a field validates for the *first* time:

```tsx
private form = this.use(Form<typeof schema>, () => ({ schema, defaultValues, onSubmit, validateOn: "blur" }));
```

| | |
|---|---|
| `"change"` | As soon as it is edited. The default. |
| `"blur"` | When it loses focus. |
| `"submit"` | Only when submit is attempted. |

Once a field *has* an error, it revalidates on every change regardless — so a message
disappears the moment the value is fixed, rather than making someone tab away to find out.

## Whole-form and per-field

`error` is the first message for that field; `errors` is all of them.

```tsx
// A method, so `list()` is handed the same function on every render.
private message(text: string): RamondaNode {
  return <li key={text}>{text}</li>;
}

// …in render()
{f.email.$.error ? <em>{f.email.$.error}</em> : null}

<ul>{list(f.password.$.errors, this.message)}</ul>
```

A message's text is its key; one message listed twice is one value shown twice, which is no collision. `list()` rather than
`.map()`, even for markup this plain — a row whose message is unchanged is kept as it is, and
`this.message` is the same function on every render. See [rendering lists](/lists).

An issue whose path is empty belongs to no field. Those arrive as `formErrors`:

```tsx
{this.form.formErrors.length > 0 ? <p role="alert">{this.form.formErrors.join(", ")}</p> : null}
```

## Cross-field rules

"The passwords do not match" is a rule about two fields that has to appear under one of them.

The form re-runs the **whole schema** on every change, which is what makes this work: edit
`password` and the rule on `confirm` is asked again, so its message updates even though
`confirm` itself did not move.

In bguard the rule reads the other field through the context, and lands where it ran:

```ts
import { object, string, minLength, type InferType } from "bguard";
import type { ExceptionContext } from "bguard/core";

type Signup = InferType<typeof schema>;

const schema = object({
  password: string().custom(minLength(8)),
  confirm: string().custom((received: string, ctx: ExceptionContext) => {
    // A callback rather than a string: `root.pasword` would not compile, and the result comes
    // back typed instead of `unknown`.
    if (received !== ctx.ref((root: Signup) => root.password)) {
      ctx.addIssue("the same password", received, "u:mismatch");
    }
  }),
});
```

`addIssue` takes what was **expected**, what was **received**, and a message key. For a key with no
message of its own, bguard uses the key as the message — which is what [translating the
messages](#translating-the-messages) builds on.

**There is a string form, and it is for one case.** `ctx.ref("home.city")` takes a dotted path,
splits it on the dots and indexes plainly — so it reaches into arrays too, `ctx.ref("contacts.0.kind")`.
It hands back `unknown`, and a name that is not there is `undefined` rather than a compile error, so
reach for it only when the path is genuinely not known until it runs. Everywhere else the callback is
the same thing with the compiler watching.

Inside a row, neither one is what you want: see [a rule about one row](/forms/arrays#a-rule-about-one-row),
where `ctx.sibling` asks for the row's own field without your rebuilding the path from an index.
`unknownRefPaths` catches what the compiler cannot — see [the bguard submodule](/forms/bguard).

The message appears under `confirm`, which is the field the reader has to change. In zod the
equivalent is `.refine(…, { path: ["confirm"] })` — the same outcome, with the path written out
by hand.

**There is no option to narrow it**, and that was measured rather than assumed. On a bguard schema
with a `custom` per field plus one cross-field rule, a whole-form pass costs 3.3 µs at 11 fields,
14.9 µs at 31, 48.3 µs at 101 and 154.8 µs at 301 — a three-hundred-field form revalidates in a
hundredth of a 60fps frame.

A field-local pass could not do better anyway: a rule that reads another field is invisible to it,
so narrowing would trade a correct message for microseconds.

## Translating the messages

A field's `errors` are the messages, one sentence each in the validator's language. Its `issues`
are the same failures with everything the schema put on them — the `message`, and anything beside
it: a validator's key for the failure, what it expected. A translation maps the key, and the app
renders its own sentence — from the dictionary [Translations](/translations) builds:

```tsx
import type { FieldIssue } from "@ramonda/form";

const SR: Record<string, string> = {
  "u:mismatch": "Lozinke se ne poklapaju",
  "u:required": "Obavezno polje",
};

// The key if the schema sent one, else the message — which is the key for a rule's own message.
export const inSerbian = (issue: FieldIssue): string =>
  SR[typeof issue.code === "string" ? issue.code : issue.message] ?? issue.message;
```

Then `form.fields.confirm.$.issues.map(inSerbian)` in place of `errors`.

**What reaches `issues` depends on the validator.** A field gets an issue as the schema hands it
over through Standard Schema. bguard 0.10.0 hands over the `message` and the `path` only, and its
messages in its default language — so a built-in assertion such as `minLength` arrives as an English
sentence with no key. Write the rules whose messages you translate with `addIssue` and a key of your
own, as above: bguard uses that key as the message, and it is what `inSerbian` looks up.

## A schema that changes

Sometimes the rules depend on something: a business account needs a tax number and a personal one
does not, a country decides what a postcode looks like, an "advanced" toggle turns extra checks on.

**Hold the schema in a `@compute`.** It is a value like any other, and the props callback is cached
on the signals it reads — so a compute means the schema is rebuilt when what it depends on moves,
and not otherwise:

```tsx
import { Component, compute, state } from "@ramonda/core";

class SignupForm extends Component {
  @state accountType: "personal" | "business" = "personal";

  @compute get schema(): StandardSchemaV1<Signup, Signup> {
    return this.accountType === "business" ? businessSchema : personalSchema;
  }

  private form = this.use(Form<typeof personalSchema>, (self: SignupForm) => ({
    schema: self.schema,
    defaultValues: BLANK,
    onSubmit: self.save,
  }));

  save(values: Signup): void {
    // your own submit
  }

  chooseBusiness(): void {
    this.accountType = "business";
  }
}
```

Two module constants here, which is the cheapest form. When the schema has to be *built* from the
value — a country's postcode rule — build it in the compute; it runs when `country` moves and not
on every render.

**Do not build it in the props callback.** `schema: makeSchema(self.country)` builds a new schema
object every time the callback runs, and a schema is usually the most expensive thing in the bag to
construct.

**A new schema applies from the next validation, not on arrival.** The form validates on the events
you asked for, and a schema changing is not one of them — so what is on screen is what the previous
schema said. Switch to a stricter schema and the form still reads valid until the next input or
submit.

That is usually what you want: the schema changed because the reader picked something, and putting
fresh errors on fields they have not reached yet is what `validateOn: "submit"` exists to avoid.

**Two things happen in order, and the order matters if you validate by hand.** Writing the state
schedules a render; the props callback runs as part of it. So a `submit()` in the same handler runs
*before* the form has the new schema, and validates against the old one:

```tsx
// ✗ submits against the schema it is replacing
switchToBusiness(): void {
  this.accountType = "business";
  this.form.submit();
}
```

```tsx
// ✓ the state change is all it takes — the next submit uses the new rules
switchToBusiness(): void {
  this.accountType = "business";
}
```

If a toggle really has to show its effect immediately, put the validation after the commit with
[`@updated`](/concepts/lifecycle), which runs once the render has landed. Run it once per schema:
`submit()` writes state, so an `@updated` that submits on every update starts another update, and
never settles ([RMD009](/reference/diagnostics/rmd009)).

```tsx
private validatedFor: unknown;

@updated
applySchema(): void {
  if (this.validatedFor === this.schema) return;
  this.validatedFor = this.schema;
  if (this.accountType === "business") this.form.submit();
}
```

## Async schemas

A Standard Schema may return a promise, and the form stays synchronous when the schema is —
nothing is deferred, no microtask is introduced, and a form with a synchronous schema behaves
exactly as if async validation did not exist.

When a schema *is* async, the form keeps the answers in order: a slow validation that finishes
after a newer one has already answered is dropped rather than overwriting it.

## Errors the schema cannot know

"That address is already registered" lives on the server. A field's own `setError` puts one on it:

```tsx
async save(values: Signup) {
  const answer = await register(values);
  if (!answer.ok) this.form.fields.email.$.setError("that address is already registered");
}
```

The field is reached the way every field is, so a name that is not in the schema is a type error. When
the API names the field itself — `{ field: "email", message: … }` — `this.form.setError(answer.field,
answer.message)` takes the path as the string it arrived as.

Either way the message marks the field touched, so it shows, and the next validation of that field
clears it — which is what you want: the message goes away as soon as the reader changes the thing it
is about.

If `onSubmit` throws instead of handling its own failure, the form reports
[RMF003](/reference/diagnostics/rmf003) in development and leaves `isSubmitting`
behind it. The form cannot know whether a network error should become a message, a retry or a
redirect, so it does not guess.

## Submitting

```tsx
<form onsubmit={this.form.submit}>
```

`submit` calls `preventDefault`, marks every field so held-back messages appear, validates, and
calls `onSubmit` only if the schema is satisfied. `isSubmitting` is true while an async handler
is in flight, and `submitCount` counts attempts — including the ones that failed validation,
which is what you want for "why is this button not doing anything".

### A failed submit moves the caret

When validation fails, the **first invalid field takes focus** — first in the order on screen, not
the order the validator happened to report.

Without it a submit does nothing visible when the messages are below the fold: the reader presses the
button again, and again. For someone using a screen reader there is no signal at all, which makes
this accessibility rather than polish.

Three things follow from how it is scoped:

- **It stays inside the form the submit came from**, so a page with two forms cannot pull focus into
  the other one.
- **A disabled control is skipped**, because `focus()` on one silently does nothing and would leave
  the form looking as inert as before.
- **A programmatic `form.submit()` moves nothing.** No event, no element — and the right boundary
  anyway: your code called it, so your code decides where the reader should be looking.

## The schema contract — `StandardSchemaV1`

The package validates through **Standard Schema v1** and depends on no validator. The interface is
vendored rather than imported, which is what the spec intends: it is a contract between libraries
rather than a runtime package.

| | |
|---|---|
| `StandardSchemaV1<In, Out>` | the contract a schema implements. bguard, zod, valibot and arktype all do, so none of them needs an adapter |
| `StandardResult<Out>` | what a validation returns: a `value`, or `issues` |
| `StandardIssue` | one problem — a `message`, and a `path` of keys, with numbers for array positions. No path means the root |
| `FieldIssue` | one problem as a field holds it: the `message`, and whatever else the schema put on it. A field's `issues` — [translating the messages](#translating-the-messages) |
| `FormProps<S>` | the `Form` hook's options: `schema`, `defaultValues`, `onSubmit`, and `validateOn` |
| `ValidateOn` | `"change"`, `"blur"` or `"submit"` — [when a message appears](#when-a-message-appears) |

**A schema may validate synchronously or asynchronously, decided per call.** The contract allows
either, which is why a form built on a synchronous schema never awaits anything — see
[async schemas](#async-schemas).

## Next

- [Array fields](/forms/arrays) — validating rows, where an error has to survive the row moving.
- [The bguard submodule](/forms/bguard) — HTML validation attributes derived from the same schema.
- [Forms on the server](/forms/server) — what a validated form looks like before any script runs.
