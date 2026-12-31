import { Component, created, mounted, state, type RamondaNode } from "@ramonda/core";
import { Eager, Grid, Loader, Sized } from "@acme/grid";

/** What decides whether a function handed over surely runs, and whether what it answers is on the page. */

type Row = (id: number) => RamondaNode;

class Table extends Component<{ row: Row }> {
  render() {
    return <div>{this.props.row(1)}</div>;
  }
}
/** Calls it, and shows the answer later. */
class Hidden extends Component<{ cell: Row }> {
  @state isOpen = false;
  render() {
    const cell = this.props.cell(1);
    return <div>{this.isOpen ? cell : null}</div>;
  }
}
class Browser extends Component {
  render() {
    return <p>{window.innerWidth}</p>;
  }
}
/** Its children stand in what `Hidden` keeps. */
class Probe extends Component<{ children?: unknown }> {
  probe() {
    return <b>{this.props.children}</b>;
  }
  render() {
    return <Hidden cell={this.probe} />;
  }
}
/** The page is made by then. */
class After extends Component<{ title: () => string }> {
  text = "";
  @mounted fill() {
    this.text = this.props.title();
  }
  render() {
    return <p>{this.text}</p>;
  }
}
class Before extends Component<{ title: () => string }> {
  text = "";
  @created fill() {
    this.text = this.props.title();
  }
  render() {
    return <p>{this.text}</p>;
  }
}
/** What is spread may have another `row`. */
class Spread extends Component<{ row: Row; rest: object }> {
  render() {
    return <Table row={this.props.row} {...this.props.rest} />;
  }
}
class Rewritten extends Component<{ row: Row; alt: Row }> {
  render() {
    let { row } = this.props;
    row = this.props.alt;
    return <p>{row(1)}</p>;
  }
}
class Caught extends Component<{ load: () => Promise<unknown> }> {
  @created start() {
    this.props.load().catch(() => {});
  }
  render() {
    return <p>caught</p>;
  }
}
class Uncaught extends Component<{ load: () => Promise<unknown> }> {
  @created async start() {
    await this.props.load();
  }
  render() {
    return <p>uncaught</p>;
  }
}

export class Receivers extends Component {
  @state isClient = false;

  browser() {
    return <Browser />;
  }
  title() {
    return String(window.outerWidth);
  }
  early() {
    return String(window.outerWidth); // BROWSER
  }
  spread() {
    return <p>{window.innerWidth}</p>;
  }
  replaced() {
    return <p>{window.innerHeight}</p>;
  }
  async load() {
    return localStorage.getItem("a").length;
  }
  async fails() {
    return localStorage.getItem("b").length; // BROWSER
  }
  size() {
    return { a: 1, b: window.innerWidth };
  }

  /** Two ways to choose one, neither in the tag. */
  clientRow() {
    return <p>{window.outerHeight}</p>;
  }
  get chosen() {
    return this.isClient ? this.clientRow : undefined;
  }
  picked() {
    if (this.isClient) return this.clientRow;
    return null;
  }
  left() {
    if (!this.isClient) return;
    return this.clientRow;
  }
  /** And one that is always the same. */
  get held() {
    return this.wide;
  }
  wide() {
    return <p>{window.scrollX /* BROWSER */}</p>;
  }

  /** Called in a `try` here, and in none by `Table`. */
  twice() {
    const stored = localStorage.length; // BROWSER
    console.log(stored);
    return <p>twice</p>;
  }
  safely() {
    try {
      return this.twice();
    } catch {
      return null;
    }
  }

  render() {
    return (
      <main>
        <Hidden cell={this.browser} />
        <Probe>
          <Browser />
        </Probe>
        <After title={this.title} />
        <Before title={this.early} />
        <Spread row={this.spread} rest={{ row: this.plain }} />
        <Rewritten row={this.replaced} alt={this.plain} />
        <Caught load={this.load} />
        <Loader load={this.load} />
        <Uncaught load={this.fails} />
        <Sized size={this.size} />
        <Eager measure={() => window.scrollY /* BROWSER */} />
        <Table row={this.chosen} />
        <Table row={this.picked()} />
        <Grid row={this.left()} />
        <Table row={this.held} />
        {this.safely()}
        <Table row={this.twice} />
      </main>
    );
  }

  plain(id: number) {
    return <p>{id}</p>;
  }
}
