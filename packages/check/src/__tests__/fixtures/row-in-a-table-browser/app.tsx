import { Component, bootstrap } from "@ramonda/core";

class Table extends Component {
  render() {
    return (
      <div>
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

bootstrap(<Table />, document.body);
