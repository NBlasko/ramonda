import { Component, created, list, state, type RamondaNode } from "@ramonda/core";

type Row = (id: number) => RamondaNode;

/** Shows what `row` answers. */
export class Grid extends Component<{ row: Row }> {
  render() {
    return <div>{this.props.row(1)}</div>;
  }
}

/** Through a list. */
export class Listed extends Component<{ cells: () => RamondaNode[] }> {
  render() {
    return <ul>{[...this.props.cells().filter(Boolean).slice(0, 3), <li>last</li>]}</ul>;
  }
}

/** By way of a local, a `??` and the component above. */
export class Framed extends Component<{ cell?: Row; head: Row; foot: () => string }> {
  render() {
    const cell = this.props.cell ?? ((id: number) => <p>{id}</p>);
    const { head, foot } = this.props;
    return (
      <section title={foot()}>
        <Grid row={cell} />
        {head(1)}
      </section>
    );
  }
}

/** Through a method it hands over itself. */
export class Between extends Component<{ cell: Row }> {
  row(id: number) {
    return this.props.cell(id);
  }
  render() {
    return <Grid row={this.row} />;
  }
}

/** Calls each while it renders, and none of them surely in the first render, or none that shows. */
export class Perhaps extends Component<{
  later: Row;
  each: Row;
  ids: { id: number }[];
  safe: Row;
  measure: () => number;
}> {
  @state isClient = false;
  size() {
    try {
      return this.props.safe(1);
    } catch {
      return null;
    }
  }
  render() {
    const size = this.props.measure();
    console.log(size);
    return (
      <ul>
        {this.isClient ? this.props.later(1) : null}
        {list(this.props.ids, (one) => (
          <li key={one.id}>{this.props.each(one.id)}</li>
        ))}
        {this.size()}
      </ul>
    );
  }
}

/** Only for a click. */
export class Press extends Component<{ press: () => void }> {
  render() {
    return (
      <button type="button" onclick={this.props.press}>
        press
      </button>
    );
  }
}

/** Calls it before the render, in a field. */
export class Eager extends Component<{ measure: () => unknown }> {
  size = this.props.measure();
  render() {
    return <p>{this.size}</p>;
  }
}

/** Shows one thing of what is answered. */
export class Sized extends Component<{ size: () => { a: number; b: number } }> {
  render() {
    const { a } = this.props.size();
    return <p>{a}</p>;
  }
}

/** Asks whether there is one, and shows it later. */
export class Footed extends Component<{ footer: () => RamondaNode }> {
  @state isOpen = false;
  render() {
    const footer = this.props.footer();
    return <div class={footer ? "with" : "without"}>{this.isOpen ? footer : null}</div>;
  }
}

/** What goes wrong in it goes no further. */
export class Loader extends Component<{ load: () => Promise<unknown> }> {
  @created start() {
    this.props.load().catch(() => {});
  }
  render() {
    return <p>loader</p>;
  }
}
