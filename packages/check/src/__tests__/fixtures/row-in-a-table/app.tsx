import { Component, renderPage, state } from "@ramonda/core";

class Later extends Component {
  render() {
    return (
      <table>
        <tr>
          <td>built in the browser</td>
        </tr>
      </table>
    );
  }
}

class Table extends Component {
  @state isClient = false;
  render() {
    return (
      <div>
        {this.isClient ? <Later /> : null}
        <table>
          <tr>
            <td>1</td>
          </tr>
        </table>
        <table>
          <tbody>
            <tr>
              <td>1</td>
            </tr>
          </tbody>
        </table>
      </div>
    );
  }
}

renderPage(<Table />);
