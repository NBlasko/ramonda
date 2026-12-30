import { Component, renderPage, state } from "@ramonda/core";
import { RouteOutlet, createRoutes } from "@ramonda/router";
import { Board, Card, Chart, Chart as Graph, Drawer, Media, Panel, SafeChart, Themed } from "@acme/charts";
import { Table } from "@acme/hooks";

/**
 * An app that renders on a server, using an INSTALLED package's components. Its `.d.ts` says nothing of what
 * they read, and the package's graph does. `REPORT` stands on every line that is one.
 */

/** The app's own, and on the page only because `Panel` and `Card` show their children. */
class Size extends Component {
  render() {
    return <p>{window.innerWidth /* OWN */}</p>;
  }
}

class Kept extends Component {
  render() {
    return <p>{window.innerWidth}</p>;
  }
}

class Page extends Component {
  @state isClient = false;
  media = this.use(Media); // REPORT

  render() {
    return (
      <main>
        <Chart /> {/* REPORT */}
        <Graph /> {/* REPORT */}
        <Board /> {/* REPORT */}
        <Themed /> {/* REPORT */}
        <SafeChart />
        {this.isClient ? <Chart /> : null}
        <Panel title="shown">
          <Chart /> {/* REPORT */}
        </Panel>
        <Card>
          <Size />
        </Card>
        <Drawer>
          <Chart />
          <Kept />
        </Drawer>
        {/* Its graph is of an older run, which says nothing either way. */}
        <Table conf={1} />
        {/* ramonda-check-ignore this page is only ever printed from a browser */}
        <Chart />
        <RouteOutlet routes={routes} />
      </main>
    );
  }
}

/** Never on a page. */
export class Unused extends Component {
  render() {
    return <Chart />;
  }
}

const routes = createRoutes({
  "/chart": <Chart />, // REPORT
  "/safe": <SafeChart />,
});

export const answer = renderPage(<Page />);
