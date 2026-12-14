import { Component, configureDev, hydrateRoot, type RamondaNode, renderPage } from "@ramonda/core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Field } from "../field";
import { Form } from "../Form";
import type { FieldNode, StandardResult, StandardSchemaV1 } from "../types";

/**
 * A `Date` is shown in the reader's time zone, which a server does not know. Measured: rendered in UTC and
 * hydrated in Belgrade, `2026-01-01T23:30Z` was `2026-01-01` in the page and `2026-01-02` in the browser,
 * so the reader saw the wrong day and hydration reported RMD007 and rewrote it. A form shows a date only
 * once it is mounted in the browser: `""` on the server and in the hydrating render, the day on the next
 * commit — the pattern `ssr/mismatches.md` gives for a value only the browser knows.
 */
type Values = { at: Date };
const schema: StandardSchemaV1<Values, Values> = {
  "~standard": { version: 1, vendor: "t", validate: (value) => ({ value }) as StandardResult<Values> },
};
const AT = new Date("2026-01-01T23:30:00Z");

class AtField extends Component<{ of: FieldNode<Date> }> {
  f = this.use(Field<Date>, () => ({ of: this.props.of }));
  render(): RamondaNode {
    return (
      <input
        type="date"
        className="through-field"
        name={this.f.name}
        value={this.f.inputValue}
        oninput={this.f.oninput}
      />
    );
  }
}

class Page extends Component {
  f = this.use(Form<typeof schema>, () => ({ schema, defaultValues: { at: AT }, onSubmit: () => {} }));
  render(): RamondaNode {
    const at = this.f.fields.at;
    return (
      <div>
        <input type="date" className="day" name={at.$.name} value={at.$.inputValue} oninput={at.$.oninput} />
        <input
          type="datetime-local"
          className="day-and-time"
          name={at.$.name}
          value={at.$.dateTimeValue}
          oninput={at.$.oninput}
        />
        <AtField of={at} />
      </div>
    );
  }
}

let codes: string[];
let zone: string | undefined;
beforeEach(() => {
  codes = [];
  zone = process.env.TZ;
  // Every package writes to this one global sink, and `@ramonda/devtools` probes a replaced sink with a
  // `selftest` record (`diagnosticsReachUs`) — which landed here once in a full run. Anything core or
  // this package says still counts; only the probe is not a diagnostic.
  globalThis.__RAMONDA_DIAGNOSTICS__ = (record: { code: string; scope?: string }) => {
    if (record.scope !== "ramonda/devtools") codes.push(record.code);
  };
});
afterEach(() => {
  globalThis.__RAMONDA_DIAGNOSTICS__ = undefined;
  process.env.TZ = zone;
});

const values = (element: Element) =>
  [".day", ".day-and-time", ".through-field"].map(
    (selector) => (element.querySelector(selector) as HTMLInputElement).value,
  );

test("a server writes no date, and the browser shows the reader's day with nothing to mend", async () => {
  configureDev({ strictRender: true });
  process.env.TZ = "UTC";
  const html = (await renderPage(<Page />)).body;
  const element = document.createElement("div");
  document.body.appendChild(element);
  element.innerHTML = html;
  expect(values(element)).toEqual(["", "", ""]);

  process.env.TZ = "Europe/Belgrade";
  hydrateRoot(<Page />, element);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(values(element)).toEqual(["2026-01-02", "2026-01-02T00:30", "2026-01-02"]);
  expect(codes).toEqual([]);
  element.remove();
});
