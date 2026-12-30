import { Component, Select, bootstrap } from "@ramonda/core";
import {
  Action,
  Beside,
  Bullets,
  Guarded,
  Handed,
  Keep,
  Maybe,
  NavLink,
  Parts,
  Rest,
  Row,
  Rows,
  Styled,
  Teaser,
  Twice,
} from "@acme/markup";

declare const rows: { id: string }[];

/**
 * Markup that meets through a component. The mark on a line says which rule reports it, and a line with no mark
 * is not reported.
 */
class Links extends Component {
  render() {
    return (
      <div>
        <a href="/a">
          <NavLink href="/b">in</NavLink> {/* SAME */}
        </a>
        <NavLink href="/c">
          <a href="/d">in</a> {/* SAME */}
        </NavLink>
        <NavLink href="/e">
          <span>
            <NavLink href="/f">in</NavLink> {/* SAME */}
          </span>
        </NavLink>
        <a href="/g">
          <Teaser /> {/* SAME */}
        </a>
        {/* Beside the link inside it, and not in it. */}
        <Teaser>
          <a href="/h">in</a>
        </Teaser>
        {/* A link only when it is given an address. */}
        <a href="/i">
          <Action>in</Action>
          <Action href="/x">in</Action> {/* SAME */}
        </a>
        <a href="/m">
          <Guarded /> {/* SAME */}
        </a>
        <button type="button">
          <NavLink href="/j">in</NavLink>
        </button>
        <Handed href="/n">
          <button type="button">in a link</button>
        </Handed>
        <Rest href="/o">
          <button type="button">in a link</button>
        </Rest>
        <Styled>
          <label>in</label> {/* SAME */}
        </Styled>
        <Keep>
          <a href="/k">
            <Keep>
              <a href="/l">in</a> {/* SAME */}
            </Keep>
          </a>
        </Keep>
      </div>
    );
  }
}

class Tables extends Component {
  render() {
    return (
      <div>
        <Row /> {/* PARENT */}
        <Rows rows={rows} /> {/* PARENT */}
        <Maybe plain /> {/* PARENT */}
        {/* The row beside its words is the app's to ask for. */}
        <Beside />
        <table>
          <tbody>
            <Row>
              <td>in place</td>
            </Row>
            <Rows rows={rows} />
          </tbody>
          <Parts />
        </table>
        <Row key="PARENT">
          <li>out</li> {/* PARENT FOREIGN */}
        </Row>
        <Keep>
          <td>out</td> {/* PARENT */}
        </Keep>
        <Select value="a">
          <option value="a">a</option>
          <div>out</div> {/* FOREIGN */}
        </Select>
      </div>
    );
  }
}

class Lists extends Component {
  render() {
    return (
      <div>
        <ul>
          <Teaser /> {/* FOREIGN */}
          <Action /> {/* FOREIGN */}
          <Keep>
            <li>in</li>
            <p>out</p> {/* FOREIGN */}
          </Keep>
          <Keep>words</Keep> {/* FOREIGN */}
        </ul>
        <Bullets>
          <li>in</li>
          <div>out</div> {/* FOREIGN */}
          <Teaser /> {/* FOREIGN */}
        </Bullets>
        <Twice>
          <div>out</div> {/* FOREIGN */}
          <li>in one, and in an li in another</li> {/* PARENT */}
        </Twice>
      </div>
    );
  }
}

bootstrap(<Links />, null);
bootstrap(<Tables />, null);
bootstrap(<Lists />, null);
