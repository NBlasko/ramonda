import { Component, bootstrap } from "@ramonda/core";
import { Chart } from "@acme/charts";
import { Table } from "@acme/hooks";

/** An app only a browser runs: the same components, and nothing to say about them. */
class Page extends Component {
  render() {
    return (
      <main>
        <Chart />
        <Table conf={1} />
      </main>
    );
  }
}

bootstrap(<Page />, null);
