import { Component, ErrorBoundary, list, renderPage, state, type RamondaNode } from "@ramonda/core";
import { Between, Framed, Grid, Perhaps, Press } from "@acme/grid";
import { Receivers } from "./receivers";
import { Round } from "./round";
import { Slots } from "./slots";

/**
 * Functions handed to components that call them, of an installed package and of the app. `CLOCK`, `WRITE` and
 * `BROWSER` stand on every line that is reported, by the rule each is of.
 */

type Row = (id: number) => RamondaNode;

/** The app's own, as the package writes its. */
class Table extends Component<{ row: Row }> {
  render() {
    return <div>{this.props.row(1)}</div>;
  }
}
class Around extends Component<{ cell: Row }> {
  render() {
    const { cell } = this.props;
    return <Table row={cell} />;
  }
}
class Opened extends Component<{ row: Row }> {
  @state isOpen = false;
  render() {
    return <div>{this.isOpen ? this.props.row(1) : null}</div>;
  }
}
/** Its answer goes nowhere. */
class Measured extends Component<{ measure: () => unknown }> {
  render() {
    const size = this.props.measure();
    console.log(size);
    return <p>measured</p>;
  }
}
class Titled extends Component<{ title: () => string }> {
  render() {
    return <p title={this.props.title()}>titled</p>;
  }
}
class Kept extends Component<{ children?: unknown }> {
  @state isOpen = false;
  render() {
    return <div>{this.isOpen ? this.props.children : null}</div>;
  }
}
class Wide extends Component {
  render() {
    return <p>{window.innerWidth /* BROWSER */}</p>;
  }
}

function fromModule() {
  return <p>{window.outerWidth /* BROWSER */}</p>;
}

class Page extends Component {
  @state n = 0;
  @state isClient = false;

  clock(id: number) {
    return <p>{id + Date.now() /* CLOCK */}</p>;
  }
  random() {
    return <p>{Math.random() /* CLOCK */}</p>;
  }
  now() {
    return String(performance.now() /* CLOCK */);
  }
  later() {
    return <p>{Date.now() /* CLOCK */}</p>;
  }
  each(id: number) {
    this.n = id; // WRITE
    return <p>{id}</p>;
  }
  press() {
    this.n = Date.now() + window.innerWidth;
  }

  width() {
    return <p>{window.innerWidth /* BROWSER */}</p>;
  }
  height() {
    return <p>{window.innerHeight /* BROWSER */}</p>;
  }
  scrolled() {
    return <p>{this.offset()}</p>;
  }
  offset() {
    return window.scrollY; // BROWSER
  }
  language() {
    return navigator.language; // BROWSER
  }
  stored() {
    return localStorage.getItem("a"); // BROWSER
  }
  asked() {
    return this.isClient ? <p>{window.innerWidth}</p> : null;
  }
  shown() {
    return <Wide />;
  }

  /** Read by nothing that is surely shown. */
  quiet() {
    return window.innerWidth;
  }
  opened() {
    return <p>{window.innerWidth}</p>;
  }

  render() {
    return (
      <main>
        <Grid row={this.clock} />
        <Framed head={this.random} foot={this.now} />
        <Perhaps later={this.later} each={this.each} safe={this.opened} measure={this.quiet} ids={[]} />
        <Press press={this.press} />

        <Grid row={this.width} />
        <Between cell={this.height} />
        <Table row={this.scrolled} />
        <Titled title={this.language} />
        <Measured measure={this.stored} />
        <Around cell={this.asked} />
        <Around cell={this.shown} />
        <Grid row={fromModule} />
        <Grid row={() => <p>{window.scrollX /* BROWSER */}</p>} />

        <Measured measure={this.quiet} />
        <Opened row={this.opened} />
        {this.isClient ? <Grid row={this.opened} /> : null}
        {list([{ id: 1 }], (one) => (
          <Grid key={one.id} row={this.opened} />
        ))}
        <Kept>
          <Grid row={this.opened} />
        </Kept>
        <Grid row={this.isClient ? this.opened : this.plain} />
        <ErrorBoundary fallback={this.opened}>
          <p>fine</p>
        </ErrorBoundary>
      </main>
    );
  }

  plain(id: number) {
    return <p>{id}</p>;
  }
}

/** Two that hand it to each other, and a page nobody renders. */
class Ping extends Component<{ row: Row }> {
  render(): RamondaNode {
    return <Pong row={this.props.row} />;
  }
}
class Pong extends Component<{ row: Row }> {
  render(): RamondaNode {
    return <Ping row={this.props.row} />;
  }
}
export class Unused extends Component {
  row() {
    return <p>{window.innerWidth}</p>;
  }
  render() {
    return (
      <div>
        <Grid row={this.row} />
        <Ping row={this.row} />
      </div>
    );
  }
}

export const answer = renderPage(
  <div>
    <Page />
    <Receivers />
    <Round />
    <Slots />
  </div>,
);
