import { Component, created, mounted, state, type RamondaNode } from "@ramonda/core";
import { Eager, Footed, Grid, Loader, Sized } from "@acme/grid";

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
/** `Placed` puts it on the page. */
class Chart extends Component {
  render() {
    return <p>{window.devicePixelRatio /* BROWSER */}</p>;
  }
}
class Browser extends Component {
  render() {
    return <p>{window.innerWidth}</p>;
  }
}
/** Asks whether there is one, and shows it later. */
class Panel extends Component<{ footer: () => RamondaNode }> {
  @state isOpen = false;
  render() {
    const footer = this.props.footer();
    return <div class={footer ? "with" : "without"}>{this.isOpen ? footer : null}</div>;
  }
}
/** By way of a local, a method and a prop of another. */
class Placed extends Component<{ footer: () => RamondaNode }> {
  footer() {
    const footer = this.props.footer();
    return footer ?? <p>none</p>;
  }
  render() {
    return (
      <section>
        <Boxed content={this.footer()} />
      </section>
    );
  }
}
class Boxed extends Component<{ content: RamondaNode }> {
  render() {
    return <div>{this.props.content}</div>;
  }
}
/** Tells it once the page is made. */
class Tells extends Component<{ ready: () => void }> {
  @mounted go() {
    this.props.ready();
  }
  render() {
    return <p>tells</p>;
  }
}
class TellsAtOnce extends Component<{ ready: () => unknown }> {
  render() {
    this.props.ready();
    return <p>tells</p>;
  }
}
/** `Panel` asks whether there is a table, and builds none. */
class InPanel extends Component<{ row: Row }> {
  render() {
    return <Asked footer={<Table row={this.props.row} />} />;
  }
}
class Asked extends Component<{ footer: RamondaNode }> {
  @state isOpen = false;
  render() {
    return <div class={this.props.footer ? "with" : "without"}>{this.isOpen ? this.props.footer : null}</div>;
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
/** Caught a line further down. */
class Kept extends Component<{ load: () => Promise<unknown> }> {
  @created start() {
    const loading = this.props.load();
    loading.catch(() => {});
  }
  render() {
    return <p>kept</p>;
  }
}
class All extends Component<{ load: () => Promise<unknown> }> {
  @created async start() {
    await Promise.all([this.props.load()]).catch(() => {});
  }
  render() {
    return <p>all</p>;
  }
}
/** Handed on, and caught by nothing. */
class Returned extends Component<{ load: () => Promise<unknown> }> {
  @created start() {
    return this.again();
  }
  again() {
    return Promise.all([this.props.load()]);
  }
  render() {
    return <p>returned</p>;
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
  chart() {
    return <Chart />;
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
  measured = 0;
  measure() {
    this.measured = window.innerWidth;
  }
  sized() {
    return <p>{window.innerWidth}</p>;
  }
  async returned() {
    return localStorage.getItem("c").length; // BROWSER
  }
  byKey = () => <p>{window.innerWidth}</p>;
  byAnother = () => <p>{window.innerWidth}</p>;
  taken = () => <p>{window.innerWidth}</p>;
  @created swap() {
    this["byKey"] = () => <p>loading</p>;
    const self = this;
    self.byAnother = () => <p>loading</p>;
    ({ taken: this.taken } = { taken: () => <p>loading</p> });
  }
  replacedField = () => <p>{window.innerWidth}</p>;
  @created choose() {
    this.replacedField = () => <p>loading</p>;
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
    let row = () => <p>{window.innerWidth}</p>;
    if (!this.isClient) row = () => <p>loading</p>;
    return (
      <main>
        <Table row={row} />
        <i>{this.measured}</i>
        <Tells ready={this.measure} />
        <TellsAtOnce ready={this.measure} />
        <Panel footer={this.sized} />
        <Footed footer={this.sized} />
        <InPanel row={this.sized} />
        <Returned load={this.returned} />
        <Table row={this.byKey} />
        <Table row={this.byAnother} />
        <Table row={this.taken} />
        <Table row={this.replacedField} />
        <Panel footer={this.browser} />
        <Footed footer={this.browser} />
        <Placed footer={this.chart} />
        <Kept load={this.load} />
        <All load={this.load} />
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
