import { Component, Select, type RamondaNode } from "@ramonda/core";
import { act, render } from "@ramonda/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Form } from "../Form";
import { object } from "bguard";
import { coerceNumber } from "bguard/coerce/number";
import type { StandardResult, StandardSchemaV1 } from "../types";

/** Takes any value: what is under test is the control, not the schema. */
function anything<V>(): StandardSchemaV1<V, V> {
  return { "~standard": { version: 1, vendor: "test", validate: (value) => ({ value }) as StandardResult<V> } };
}

let records: RamondaDiagnostic[];
beforeEach(() => {
  records = [];
  globalThis.__RAMONDA_DIAGNOSTICS__ = (record) => records.push(record);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  globalThis.__RAMONDA_DIAGNOSTICS__ = undefined;
  vi.restoreAllMocks();
});

/**
 * RMF005 — a field holding a number or a day, edited through a control that hands back text. Reported
 * once per field, naming what its control hands back and the control it belongs in; a control of
 * the right type, and a field still empty, say nothing.
 */
test.each([
  ["a number field without its type", 41, undefined, "12", 'hands back text: it belongs in `<input type="number">`'],
  ["a number field written type=number", 41, "number", "12", undefined],
  ["a number field on a slider", 41, "range", "12", undefined],
  [
    "a date field without its type",
    new Date(2026, 0, 1),
    undefined,
    "2026-10-28",
    'hands back text: it belongs in `<input type="date">`',
  ],
  ["a date field written type=date", new Date(2026, 0, 1), "date", "2026-10-28", undefined],
  ["a number field still empty", undefined, undefined, "12", undefined],
  [
    "a number field on a checkbox",
    41,
    "checkbox",
    "12",
    'hands back true or false: it belongs in `<input type="number">`',
  ],
  [
    "a text field on a slider",
    "abc",
    "range",
    "12",
    'holds text, and its control (`type="range"`) hands back a number',
  ],
  [
    "a text field in a number input",
    "abc",
    "number",
    "12",
    'holds text, and its control (`type="number"`) hands back a number',
  ],
  ["an empty text field on a slider", "", "range", "12", undefined],
  [
    "a box's field in a text input",
    true,
    undefined,
    "x",
    'holds true or false, and its control (`type="text"`) hands back text',
  ],
  ["a box's field on a checkbox", true, "checkbox", "x", undefined],
  ["a box's field on a radio, which writes its own value", true, "radio", "false", undefined],
  [
    "a text field on a checkbox",
    "abc",
    "checkbox",
    "12",
    'holds text, and its control (`type="checkbox"`) hands back true or false',
  ],
  [
    "a date field on a slider",
    new Date(2026, 0, 1),
    "range",
    "12",
    'hands back a number: it belongs in `<input type="date">`',
  ],
  [
    "a number field in a date input",
    41,
    "date",
    "2026-10-29",
    'hands back a day: it belongs in `<input type="number">`',
  ],
] as const)("%s", async (_name, start, type, typed, reported) => {
  const schema = anything<{ x?: number | Date | string | boolean }>();
  class Page extends Component {
    private f = this.use(Form<typeof schema>, () => ({ schema, defaultValues: { x: start }, onSubmit: () => {} }));
    render(): RamondaNode {
      const x = this.f.fields.x.$;
      return <input type={type} aria-label="X" name={x.name} oninput={x.oninput} />;
    }
  }
  const { container, unmount } = render((<Page />) as never);
  try {
    const field = container.querySelector("input") as HTMLInputElement;
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        field.value = typed;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    const found = records.filter((record) => record.code === "RMF005");
    expect(found.length).toBe(reported === undefined ? 0 : 1);
    if (reported !== undefined) expect(found[0]?.message).toContain(reported);
  } finally {
    unmount();
  }
});

/** A boolean field set through a `Select` — "No" picked as "false" — is no box in the wrong control. */
test("a box's field through a Select is not reported", async () => {
  const schema = anything<{ x?: boolean | string }>();
  class Page extends Component {
    private f = this.use(Form<typeof schema>, () => ({ schema, defaultValues: { x: true }, onSubmit: () => {} }));
    render(): RamondaNode {
      const x = this.f.fields.x.$;
      return (
        <Select aria-label="X" name={x.name} value={String(this.f.values.x)} oninput={x.oninput}>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </Select>
      );
    }
  }
  const { container, unmount } = render((<Page />) as never);
  try {
    const select = container.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      select.value = "false";
      select.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(records.filter((record) => record.code === "RMF005")).toEqual([]);
  } finally {
    unmount();
  }
});

/** A number field chosen through radios is told the same: a radio hands back its own `value`, as text. */
test("a number field through radios is told to hold the choice as text", async () => {
  const schema = anything<{ x?: number | string }>();
  class Page extends Component {
    private f = this.use(Form<typeof schema>, () => ({ schema, defaultValues: { x: 1 }, onSubmit: () => {} }));
    render(): RamondaNode {
      const x = this.f.fields.x.$;
      return (
        <div>
          <input
            type="radio"
            aria-label="One"
            name={x.name}
            value="1"
            checked={this.f.values.x === 1}
            oninput={x.oninput}
          />
          <input
            type="radio"
            aria-label="Two"
            name={x.name}
            value="2"
            checked={this.f.values.x === 2}
            oninput={x.oninput}
          />
        </div>
      );
    }
  }
  const { container, unmount } = render((<Page />) as never);
  try {
    const two = container.querySelectorAll("input")[1] as HTMLInputElement;
    await act(async () => {
      two.checked = true;
      two.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const found = records.filter((record) => record.code === "RMF005");
    expect(
      found.map(
        (record) =>
          record.message.includes("`coerceNumber<string>()`") &&
          record.message.includes("`z.string().min(1).pipe(z.coerce.number())`"),
      ),
    ).toEqual([true]);
    // Never the bare form, which is the advice that did not work.
    expect(found[0]?.message).not.toMatch(/`(z\.)?coerce\.?\w*\(\)`/i);
    // A coerced day is a UTC day: the 22nd in New York for `2026-12-23`.
    expect(found[0]?.message).not.toMatch(/coerce\.?date/i);
    expect(found[0]?.message).toContain("an option left empty, and a day, stay text");
    expect(found[0]?.message).not.toContain('<input type="number">');
  } finally {
    unmount();
  }
});

/**
 * A number field in a `Select` is told what fixes it: a select hands back the chosen option's `value`, and
 * no `<input type="number">` picks from a list — the field holds the choice as text, and a coercing
 * schema with its input NAMED submits a number (bug list #23: a bare `z.coerce.number()` does not
 * clear the report). The fix is run in the next test.
 */
test("a number field through a Select is told to hold the choice as text", async () => {
  const schema = anything<{ x?: number | string }>();
  class Page extends Component {
    private f = this.use(Form<typeof schema>, () => ({ schema, defaultValues: { x: 1 }, onSubmit: () => {} }));
    render(): RamondaNode {
      const x = this.f.fields.x.$;
      return (
        <Select aria-label="X" name={x.name} value={String(this.f.values.x)} oninput={x.oninput}>
          <option value="1">One</option>
          <option value="2">Two</option>
        </Select>
      );
    }
  }
  const { container, unmount } = render((<Page />) as never);
  try {
    const select = container.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      select.value = "2";
      select.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const found = records.filter((record) => record.code === "RMF005");
    expect(
      found.map(
        (record) =>
          record.message.includes("`coerceNumber<string>()`") &&
          record.message.includes("`z.string().min(1).pipe(z.coerce.number())`"),
      ),
    ).toEqual([true]);
    // Never the bare form, which is the advice that did not work.
    expect(found[0]?.message).not.toMatch(/`(z\.)?coerce\.?\w*\(\)`/i);
    // A coerced day is a UTC day: the 22nd in New York for `2026-12-23`.
    expect(found[0]?.message).not.toMatch(/coerce\.?date/i);
    expect(found[0]?.message).toContain("an option left empty, and a day, stay text");
    expect(found[0]?.message).not.toContain('<input type="number">');
  } finally {
    unmount();
  }
});

/**
 * The fix the report names, run: a bguard `coerceNumber<string>()` holds the choice as text and
 * submits a number. Before 0.16 a coercing schema's input was `unknown`, so the field had no
 * `inputValue` and the advice could only be `string()` and a conversion of the app's own.
 */
test("a choice held by `coerceNumber<string>()` is text in the Select and a number on submit", async () => {
  const schema = object({ x: coerceNumber<string>() });
  let submitted: unknown;
  class Page extends Component {
    form = this.use(Form<typeof schema>, () => ({
      schema,
      defaultValues: { x: "1" },
      onSubmit: (values) => {
        submitted = values;
      },
    }));
    render(): RamondaNode {
      const x = this.form.fields.x.$;
      return (
        <Select aria-label="X" name={x.name} value={x.inputValue} oninput={x.oninput}>
          <option value="1">One</option>
          <option value="2">Two</option>
        </Select>
      );
    }
  }
  let page: Page | undefined;
  const Probe = class extends Page {
    constructor(...args: ConstructorParameters<typeof Page>) {
      super(...args);
      page = this;
    }
  };
  const { container, unmount } = render((<Probe />) as never);
  try {
    const select = container.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      select.value = "2";
      select.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => page?.form.submit());
    expect(records.filter((record) => record.code === "RMF005")).toEqual([]);
    expect(submitted).toEqual({ x: 2 });
  } finally {
    unmount();
  }
});

/**
 * A file input hands the form nothing it can hold: its `value` is `C:\fakepath\…`, a name the browser
 * made up, and the field stored that as text. Bug list #28. `ramonda-check` already said a file input
 * hands back nothing; the form agrees now — the field keeps what it held, and RMF005 names where the
 * files are.
 */
test("a field in a file input keeps what it held, and is told where the files are", async () => {
  const schema = anything<{ x?: string }>();
  class Page extends Component {
    private f = this.use(Form<typeof schema>, () => ({ schema, defaultValues: { x: "kept" }, onSubmit: () => {} }));
    render(): RamondaNode {
      const x = this.f.fields.x.$;
      return (
        <div>
          <input type="file" aria-label="X" name={x.name} oninput={x.oninput} />
          <output>{String(this.f.values.x)}</output>
        </div>
      );
    }
  }
  const { container, unmount } = render((<Page />) as never);
  try {
    const field = container.querySelector("input") as HTMLInputElement;
    await act(async () => {
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector("output")?.textContent).toBe("kept");
    const found = records.filter((record) => record.code === "RMF005");
    expect(found.length).toBe(1);
    expect(found[0]?.message).toContain("event.currentTarget.files");
  } finally {
    unmount();
  }
});
