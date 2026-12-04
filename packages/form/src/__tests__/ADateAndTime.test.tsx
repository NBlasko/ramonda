import { Component, type RamondaNode } from "@ramonda/core";
import { act, render } from "@ramonda/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Form } from "../Form";
import type { StandardResult, StandardSchemaV1 } from "../types";

/**
 * A `Date` in `<input type="datetime-local">`. Bug list #27: bguard's `date()` is `format: "date-time"`,
 * whose constraint is that control, and the field showed nothing — `inputValue` writes a day, which the
 * control does not take — and stored the control's text instead of a `Date`. `dateTimeValue` is the
 * value that control shows, and the field reads it back as a `Date` in the reader's time zone.
 */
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

function page(start: Date | string | undefined) {
  const schema = anything<{ at?: Date | string }>();
  const held: unknown[] = [];
  class Page extends Component {
    private f = this.use(Form<typeof schema>, () => ({ schema, defaultValues: { at: start }, onSubmit: () => {} }));
    render(): RamondaNode {
      const at = this.f.fields.at.$;
      held.push(this.f.values.at);
      return (
        <input
          type="datetime-local"
          aria-label="At"
          name={at.name}
          value={typeof start === "string" ? String(at.inputValue) : at.dateTimeValue}
          oninput={at.oninput}
        />
      );
    }
  }
  const mounted = render((<Page />) as never);
  const input = mounted.container.querySelector("input") as HTMLInputElement;
  const type = async (text: string) =>
    act(async () => {
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  return { ...mounted, input, type, last: () => held[held.length - 1] };
}

test("a Date is shown as the control takes it, to the minute, in the reader's time zone", () => {
  const { input, unmount } = page(new Date(2001, 1, 3, 10, 5, 0));
  expect(input.value).toBe("2001-02-03T10:05");
  unmount();
});

test("nothing is shown as nothing", () => {
  const { input, unmount } = page(undefined);
  expect(input.value).toBe("");
  unmount();
});

test("a pick is held as a Date, an emptied control as nothing", async () => {
  const { type, last, unmount } = page(new Date(2001, 1, 3, 10, 5));
  await type("2026-12-03T08:30");
  const picked = last() as Date;
  expect(picked).toBeInstanceOf(Date);
  expect([picked.getFullYear(), picked.getMonth(), picked.getDate(), picked.getHours(), picked.getMinutes()]).toEqual([
    2026, 11, 3, 8, 30,
  ]);
  await type("");
  expect(last()).toBeUndefined();
  expect(records.filter((record) => record.code === "RMF005")).toEqual([]);
  unmount();
});

test("a field with nothing in it yet is held as a Date once picked", async () => {
  const { type, last, unmount } = page(undefined);
  await type("2026-12-03T08:30");
  expect(last()).toBeInstanceOf(Date);
  unmount();
});

test("a date and time written as text stays text", async () => {
  const { type, last, unmount } = page("2001-02-03T10:05");
  await type("2026-12-03T08:30");
  expect(last()).toBe("2026-12-03T08:30");
  unmount();
});
