import { Component, bootstrap } from "@ramonda/core";

declare const rows: { id: string }[];

/** A component that gives a tbody, and never shows its children. */
class Body extends Component {
  render() {
    return (
      <tbody>
        <span />
      </tbody>
    );
  }
}

class Tables extends Component {
  render() {
    return (
      <div>
        <div>
          {/* REPORTED — a row outside any table. */}
          <tr />
          {/* Not reported: where it belongs. */}
          <table>
            <tbody>
              <tr />
            </tbody>
          </table>
          {/* Not reported: the callback renders where it sits, and that is inside a tbody. */}
          <table>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} />
              ))}
            </tbody>
          </table>
          {/* REPORTED — the same callback shape, in the wrong parent. */}
          <div>
            {rows.map((row) => (
              <tr key={row.id} />
            ))}
          </div>
          {/* REPORTED — an option with no select above it. */}
          <option>One</option>
          {/* Not reported. */}
          <details>
            <summary>More</summary>
          </details>
          {/* REPORTED — <Body /> gives a tbody. The row is not: Body never shows it. */}
          <Body>
            <tr />
          </Body>
        </div>
      </div>
    );
  }
}

class Controls extends Component {
  render() {
    return (
      <div>
        <div>
          {/* REPORTED — a link inside a link. */}
          <a href="/a">
            <a href="/b">inner</a>
          </a>
          {/* REPORTED — the same, with a wrapper in between. */}
          <a href="/c">
            <span>
              <a href="/d">inner</a>
            </span>
          </a>
          {/* Not reported: side by side. */}
          <div>
            <button type="button">one</button>
            <button type="button">two</button>
          </div>
          {/* REPORTED — a tbody again, now in a button. No button is in a button. */}
          <button type="button">
            <Body />
          </button>
        </div>
      </div>
    );
  }
}

/** Ruby annotation, whose parent set is closed in the same way a table's is. */
class Ruby extends Component {
  render() {
    return (
      <p>
        {/* Not reported: exactly where they belong. */}
        <ruby>
          漢<rp>(</rp>
          <rt>kan</rt>
          <rp>)</rp>
        </ruby>
        {/* REPORTED — an annotation with nothing to annotate. */}
        <rt>orphan</rt>
      </p>
    );
  }
}

bootstrap(<Ruby />, null);
bootstrap(<Tables />, null);
bootstrap(<Controls />, null);
