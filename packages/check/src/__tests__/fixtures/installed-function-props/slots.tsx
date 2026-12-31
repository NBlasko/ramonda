import { Component, created, state, type RamondaNode } from "@ramonda/core";

/** Where markup is put on a condition of its own, and what a component does with a promise it is handed. */

type Row = (id: number) => RamondaNode;
type Load = () => Promise<unknown>;

/** The usual optional slot. */
class Card extends Component<{ header?: RamondaNode; footer?: RamondaNode }> {
  render() {
    return (
      <div>
        {this.props.header && <header>{this.props.header}</header>}
        {this.props.footer ? <footer>{this.props.footer}</footer> : null}
      </div>
    );
  }
}
class Slot extends Component<{ row: Row }> {
  render() {
    const row = this.props.row(1);
    return <div>{row && <b>{row}</b>}</div>;
  }
}
class Early extends Component<{ row: Row }> {
  render() {
    const row = this.props.row(1);
    if (row) return <b>{row}</b>;
    return <p>none</p>;
  }
}
/** Shows how many there are, and them later. */
class Counts extends Component<{ row: Row }> {
  @state isOpen = false;
  render() {
    const cells = [this.props.row(1)];
    return (
      <p>
        {cells.length}
        {this.isOpen ? cells : null}
      </p>
    );
  }
}
class Items extends Component<{ items: RamondaNode[] }> {
  at = 0;
  render() {
    return <div>{this.props.items[this.at]}</div>;
  }
}
class Asks extends Component<{ footer: () => RamondaNode }> {
  @state isOpen = false;
  render() {
    const footer = this.props.footer();
    return <div class={footer ? "with" : "without"}>{this.isOpen ? footer : null}</div>;
  }
}
class Table extends Component<{ row: Row }> {
  render() {
    return <div>{this.props.row(1)}</div>;
  }
}
class Never extends Component {
  render() {
    return <p>{window.innerWidth}</p>;
  }
}
class Shown extends Component {
  render() {
    return <p>{window.outerHeight /* BROWSER */}</p>;
  }
}

/** One at a time. */
class Tabs extends Component<{ panels: () => RamondaNode[] }> {
  active = 0;
  render() {
    const [, second] = this.props.panels();
    return (
      <div>
        {this.props.panels()[this.active]}
        {this.props.panels().at(this.active)}
        {this.props.panels().filter((_, at) => at === this.active)}
        {second}
      </div>
    );
  }
}
/** Its tag has the same name, and it is there once it is open. */
class Drawer extends Component<{ footer: () => RamondaNode }> {
  @state isOpen = false;
  render() {
    const footer = this.props.footer();
    return <div>{footer && <footer>{this.isOpen ? footer : null}</footer>}</div>;
  }
}
class Shut extends Component<{ footer: () => RamondaNode }> {
  @state isOpen = false;
  render() {
    const footer = this.props.footer();
    if (footer) return <footer onclick={() => footer}>{this.isOpen ? footer : null}</footer>;
    return <p>none</p>;
  }
}

/** Says how many there are, and shows the first alone. */
class CountOf extends Component<{ cells: () => RamondaNode[] }> {
  render() {
    const cells = this.props.cells();
    if (cells) console.log(cells);
    return (
      <div>
        {cells && <b>{cells.length}</b>}
        {cells ? <b>{typeof cells}</b> : null}
      </div>
    );
  }
}
class First extends Component<{ cells: () => RamondaNode[] }> {
  render() {
    return <div>{this.props.cells().slice(0, 1)}</div>;
  }
}

/** Each catches it, further on. */
class Catches extends Component<{ load: Load }> {
  @created go() {
    this.start().catch(() => {});
  }
  start() {
    const loading = this.props.load();
    return loading;
  }
  @created async safely() {
    await this.safe(this.props.load());
    await Promise.any([this.props.load()]).catch(() => {});
    const jobs: Promise<unknown>[] = [];
    jobs.push(this.props.load());
    await Promise.all(jobs).catch(() => {});
  }
  safe(loading: Promise<unknown>) {
    return loading.catch(() => {});
  }
  render() {
    return <p>catches</p>;
  }
}

export class Slots extends Component {
  isWide = false;
  isTall = false;

  /** Whether it is written is the browser's to say. */
  @created measure() {
    if (window.innerWidth > 900 /* BROWSER */) {
      this.isWide = true;
    }
  }
  static swapped = () => <p>{window.innerWidth}</p>;
  @created swap() {
    Slots.swapped = () => <p>loading</p>;
  }

  shown() {
    return <Shown />;
  }
  never() {
    return <Never />;
  }
  row() {
    if (window.innerHeight > 900) this.isTall = true; // BROWSER
    return <p>{this.isTall ? "tall" : "short"}</p>;
  }
  ofThree() {
    return window.innerWidth > 900 ? <b>1</b> : window.innerWidth > 500 ? <i>2</i> : <p>3</p>;
  }
  ofSome() {
    switch (window.innerWidth) {
      case 900:
        return <b>1</b>;
      default:
        return <p>2</p>;
    }
  }
  panels() {
    return [<p>first</p>, <Never />];
  }
  kept() {
    const cell = <p>{window.innerWidth}</p>;
    return cell;
  }
  async load() {
    return localStorage.getItem("a").length;
  }

  render() {
    let widest = 0;
    return (
      <section class={this.isWide ? "wide" : "narrow"}>
        <Card header={<b>{window.outerWidth /* BROWSER */}</b>} />
        <Card footer={<b>{window.scrollX /* BROWSER */}</b>} />
        <Tabs panels={this.panels} />
        <CountOf cells={this.panels} />
        <First cells={this.panels} />
        <Drawer footer={this.never} />
        <Shut footer={this.never} />
        <Asks footer={this.kept} />
        <Table
          row={() => {
            widest = window.innerWidth;
            return <p>row</p>;
          }}
        />
        <i>{widest}</i>
        <Slot row={this.shown} />
        <Early row={this.shown} />
        <Counts row={this.never} />
        <Items items={[<b>{window.scrollY /* BROWSER */}</b>]} />
        <Table row={this.row} />
        <Table row={Slots.swapped} />
        <Asks footer={this.ofThree} />
        <Asks footer={this.ofSome} />
        <Catches load={this.load} />
      </section>
    );
  }
}
