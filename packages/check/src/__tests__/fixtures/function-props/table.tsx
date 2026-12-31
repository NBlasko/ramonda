import { Component, compute, list, type RamondaNode } from "@ramonda/core";

type Row = (id: number) => RamondaNode;

/** Called in the render. */
export class Table extends Component<{ row: Row }> {
  render() {
    return <div>{this.props.row(1)}</div>;
  }
}

/** Handed on: the component below calls it. */
export class Framed extends Component<{ cell: Row }> {
  render() {
    return <Table row={this.props.cell} />;
  }
}

/** Two that hand it to each other. */
export class Ping extends Component<{ row: Row }> {
  render(): RamondaNode {
    return <Pong row={this.props.row} />;
  }
}
export class Pong extends Component<{ row: Row }> {
  render(): RamondaNode {
    return <Ping row={this.props.row} />;
  }
}

/** Through a base, a helper and a local. */
abstract class BaseTable extends Component<{ row?: Row; head: () => RamondaNode; total: () => number }> {
  body() {
    const { row } = this.props;
    return row?.(1);
  }
  @compute get sum() {
    const props = this.props;
    return props.total();
  }
  render() {
    const head = this.props.head;
    return (
      <div>
        {head()}
        {this.body()}
        {this.sum}
      </div>
    );
  }
}
export class SubTable extends BaseTable {}

/** Handed to a list, and read by its name. */
export class Rows extends Component<{
  row: (one: { id: number }) => RamondaNode;
  foot: () => RamondaNode;
  ids: { id: number }[];
}> {
  render() {
    return (
      <ul>
        {list(this.props.ids, this.props.row)}
        {this.props["foot"]()}
      </ul>
    );
  }
}

/** Called by a function that this one hands on in its turn. */
export class Between extends Component<{ cell: Row }> {
  row(id: number) {
    return this.props.cell(id);
  }
  render() {
    return <Table row={this.row} />;
  }
}

declare function debounce(run: () => void): () => void;

/** Handed to a click, and called from one. */
export class Button extends Component<{ press: () => void; done: () => void }> {
  finish() {
    this.props.done();
  }
  render() {
    return (
      <p>
        <button type="button" onclick={this.props.press}>
          press
        </button>
        <button type="button" onclick={this.finish}>
          done
        </button>
        <button type="button" onclick={debounce(() => this.props.done())}>
          later
        </button>
      </p>
    );
  }
}
