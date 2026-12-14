import { Component, bootstrap, list } from "@ramonda/core";

declare const rows: { id: string; label: string }[];
declare const wide: boolean;

class Panel extends Component {
  render() {
    return (
      <div>
        <span />
      </div>
    );
  }
}

class Rows extends Component {
  render() {
    return (
      <div>
        <div>
          {/* REPORTED — from a map, so there is no identity at all. */}
          <ul>
            {rows.map((row) => (
              <li>{row.label}</li>
            ))}
          </ul>
          {/* Not reported. */}
          <ul>
            {rows.map((row) => (
              <li key={row.id}>{row.label}</li>
            ))}
          </ul>

          {/* REPORTED — from a list, which throws for a row without a key (RMD067). */}
          <ul>
            {list(rows, (row) => (
              <li>{row.label}</li>
            ))}
          </ul>
          {/* Not reported. */}
          <ul>
            {list(rows, (row) => (
              <li key={row.id}>{row.label}</li>
            ))}
          </ul>

          {/* REPORTED once — the <tr> is the row, the <td> inside it is not. */}
          <table>
            <tbody>
              {rows.map((row) => (
                <tr>
                  <td>{row.label}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* REPORTED twice — both branches are rows. */}
          <ul>{rows.map((row) => (wide ? <li>{row.label}</li> : <li>{row.id}</li>))}</ul>

          {/* REPORTED — a component row needs a key exactly as much as a tag does. */}
          <div>
            {list(rows, () => (
              <Panel />
            ))}
          </div>

          {/* Not reported: not built from data at all. */}
          <li>a lone item</li>
        </div>
      </div>
    );
  }
}

class Styles extends Component {
  render() {
    return (
      <div>
        <div>
          {/* REPORTED — renamed to className, so the source does not say what the element gets. */}
          <span class="muted">styled by nothing</span>
          {/* Not reported. */}
          <span className="muted">styled</span>
          {/* REPORTED, and the sharp one — `className` wins and this `class` is dropped. */}
          <span class="muted" className="loud">
            one of these two
          </span>
          {/* REPORTED — a component is renamed too, so a `class` prop it declared reads undefined. */}
          <Panel class="muted" />
        </div>
      </div>
    );
  }
}

bootstrap(<Rows />, null);
bootstrap(<Styles />, null);

class Sibling extends Component {
  render() {
    return (
      <ul>
        <ul>
          {/* Not reported: the first of each key. */}
          <li key="a">one</li>
          {/* REPORTED — a sibling already claims "a". */}
          <li key="a">two</li>
          {/* Not reported: a key of its own. */}
          <li key="b">three</li>
          {/* REPORTED — numbers compare too. */}
          <li key={1}>four</li>
          <li key={1}>five</li>
          {/* Not reported: nothing here can read either of these. */}
          <li key={rows[0].id}>six</li>
          <li key={rows[1].id}>seven</li>
          {/* Not reported: the same key under a DIFFERENT parent is a different key. */}
          <li key="c">
            <ul>
              <li key="a">nested</li>
            </ul>
          </li>
        </ul>
      </ul>
    );
  }
}

bootstrap(<Sibling />, null);

type Line = { id: string; label: string };

// REPORTED — a function declared at the top level and handed over by its name.
function renderDeclared(row: Line) {
  return <li>{row.label}</li>;
}

/** Rows built by a method or a field handed over as `this.name` — the shape the framework's examples write. */
class MethodRows extends Component {
  // REPORTED — a method handed to `list()`.
  renderRow(row: Line) {
    return <li>{row.label}</li>;
  }

  // Not reported: it has its key.
  renderKeyed(row: Line) {
    return <li key={row.id}>{row.label}</li>;
  }

  // REPORTED — a field holding the callback.
  renderField = (row: Line) => <li>{row.label}</li>;

  // Not reported: called, never handed to a list.
  lone() {
    return <li>alone</li>;
  }

  // REPORTED — the `<li>` inside the `if`; the keyed one after it is not.
  renderBranch(row: Line) {
    if (row.label === "") {
      return <li>{row.id}</li>;
    }
    return <li key={row.id}>{row.label}</li>;
  }

  // REPORTED — a `case` of a `switch`.
  renderCase(row: Line) {
    switch (row.label) {
      case "":
        return <li>{row.id}</li>;
      default:
        return <li key={row.id}>{row.label}</li>;
    }
  }

  // REPORTED — a private method, handed over as `this.#renderPrivate`.
  #renderPrivate(row: Line) {
    return <li>{row.label}</li>;
  }

  render() {
    return (
      <ul>
        {list(rows, this.renderRow)}
        {list(rows, this.renderKeyed)}
        {list(rows, this.renderField)}
        {list(rows, this.renderBranch)}
        {list(rows, this.renderCase)}
        {list(rows, renderDeclared)}
        {list(rows, this.#renderPrivate)}
        {this.lone()}
      </ul>
    );
  }
}

bootstrap(<MethodRows />, null);
