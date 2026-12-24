import { Component, Select } from "@ramonda/core";
import { Form, type StandardSchemaV1 } from "@ramonda/form";
import { htmlConstraints } from "@ramonda/form/bguard";

// A `type` that may be left off — read as what it is, or text — in a project with strict null checks,
// which the check's own fixtures are not.
declare const maybeEmail: "email" | undefined;
/** A type a form fits, its handler typed as an event handler is: a function of the event, or `null`. */
declare const formLike: { reset(): void; onclick: ((event: PointerEvent) => void) | null };
/** One it does not: a handler that takes nothing cannot be a form's, which is handed its event. */
declare const notAForm: { reset(): void; onclick: (() => void) | null };
declare const maybeNumber: "number" | undefined;
declare const schema: StandardSchemaV1<{ age: number; born: Date; name: string }>;
const html = htmlConstraints(schema);
/**
 * A number chosen from a list, as RMF005 and the check advise: text in, a number out. Both
 * `coerceNumber<string>()` (bguard 0.16) and `z.string().min(1).pipe(z.coerce.number())` (Zod 4.6)
 * have this input and output — measured with `tsc`, 2026-12-24.
 */
declare const choice: StandardSchemaV1<{ qty: string }, { qty: number }>;

export class Signup extends Component {
  private f = this.use(Form<typeof schema>, () => ({
    schema,
    defaultValues: { age: 30, born: new Date(2000, 0, 1), name: "" },
    onSubmit: () => {},
  }));
  private g = this.use(Form<typeof choice>, () => ({
    schema: choice,
    defaultValues: { qty: "1" },
    onSubmit: () => {},
  }));

  clear() {
    formLike.reset();
    notAForm.reset();
  }

  render() {
    const { age, born, name } = this.f.fields;
    return (
      <form>
        <input type="number" aria-label="age" value={age.$.inputValue} oninput={age.$.oninput} />
        <input aria-label="age as text" value={age.$.inputValue} oninput={age.$.oninput} />
        <input type="date" aria-label="born" value={born.$.inputValue} oninput={born.$.oninput} />
        <input aria-label="born as text" value={born.$.inputValue} oninput={born.$.oninput} />
        <input
          {...html("born")}
          aria-label="born, its type from the constraints"
          value={born.$.inputValue}
          oninput={born.$.oninput}
        />
        <input
          {...html("born")}
          type="datetime-local"
          aria-label="born, constraints and its own type"
          value={born.$.dateTimeValue}
          oninput={born.$.oninput}
        />
        <input
          type="datetime-local"
          aria-label="born, day and time"
          value={born.$.dateTimeValue}
          oninput={born.$.oninput}
        />
        <input
          type="datetime-local"
          aria-label="born, a day in a day and time"
          value={born.$.inputValue}
          oninput={born.$.oninput}
        />
        <input
          type="date"
          aria-label="born, a day and time in a day"
          value={born.$.dateTimeValue}
          oninput={born.$.oninput}
        />
        <input aria-label="name" value={name.$.inputValue} oninput={name.$.oninput} />
        <input type="range" aria-label="name on a slider" value={name.$.inputValue} oninput={name.$.oninput} />
        <input type={maybeEmail} aria-label="name, its type left off or email" value={name.$.inputValue} />
        <input type={maybeNumber} aria-label="age, its type left off or number" value={age.$.inputValue} />
        <Select aria-label="age in a select" value={age.$.inputValue} oninput={age.$.oninput}>
          <option value="1">1</option>
        </Select>
        <Select
          aria-label="qty, the advice followed"
          value={this.g.fields.qty.$.inputValue}
          oninput={this.g.fields.qty.$.oninput}
        >
          <option value="1">1</option>
        </Select>
      </form>
    );
  }
}
