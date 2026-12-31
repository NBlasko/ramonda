import { Component, compute, list, memoized, state, type RamondaNode } from "@ramonda/core";
import { Table } from "./table";

type Row = (id: number) => RamondaNode;

function plain(id: number) {
  return <p>{id}</p>;
}

/* ── how a component calls what it was given ── */

export class Inside extends Component<{ cell: Row }> {
  row() {
    return <Table row={this.props.cell} />;
  }
  render() {
    return <Table row={this.row} />;
  }
}
export class FromLength extends Component<{ cell: Row }> {
  render() {
    return <p>{Array.from({ length: 3 }, (_, at) => this.props.cell(at))}</p>;
  }
}
export class FromMap extends Component<{ cell: Row; held: Map<string, number> }> {
  render() {
    const out: RamondaNode[] = [];
    this.props.held.forEach((id) => out.push(this.props.cell(id)));
    return <p>{out}</p>;
  }
}
export class OrPlain extends Component<{ cell?: Row }> {
  render() {
    const cell = this.props.cell ?? plain;
    return <p>{cell(1)}</p>;
  }
}
export class OrPlainOn extends Component<{ cell?: Row }> {
  render() {
    return <Table row={this.props.cell ?? plain} />;
  }
}
export class FromThis extends Component<{ cell: Row }> {
  render() {
    const { props } = this;
    return <p>{props.cell(1)}</p>;
  }
}
export class FromThisDeep extends Component<{ cell: Row }> {
  render() {
    const {
      props: { cell },
    } = this;
    return <p>{cell(1)}</p>;
  }
}
export class CalledEachWay extends Component {
  render() {
    return (
      <div>
        <Inside cell={(id) => <p>{id + Date.now()}</p>} />
        <FromLength cell={(id) => <p>{id + Date.now()}</p>} />
        <FromMap cell={(id) => <p>{id + Date.now()}</p>} held={new Map()} />
        <OrPlain cell={(id) => <p>{id + Date.now()}</p>} />
        <OrPlainOn cell={(id) => <p>{id + Date.now()}</p>} />
        <FromThis cell={(id) => <p>{id + Date.now()}</p>} />
        <FromThisDeep cell={(id) => <p>{id + Date.now()}</p>} />
      </div>
    );
  }
}

/* ── how a function is handed over ── */

export class Static extends Component {
  static row(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  render() {
    return <Table row={Static.row} />;
  }
}
export class Built extends Component {
  @memoized rowOf(from: number) {
    return (id: number) => <p>{from + id + Date.now()}</p>;
  }
  render() {
    return <Table row={this.rowOf(1)} />;
  }
}
export class ByGetter extends Component {
  get row() {
    return (id: number) => <p>{id + Date.now()}</p>;
  }
  render() {
    return <Table row={this.row} />;
  }
}
export class Taken extends Component {
  row(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  render() {
    const { row } = this;
    return <Table row={row} />;
  }
}

export class AsATyped extends Component {
  render() {
    const row = ((id: number) => <p>{id + Date.now()}</p>) as Row;
    return <Table row={row} />;
  }
}
export class StaticArrow extends Component {
  static row = (id: number) => <p>{id + Date.now()}</p>;
  render() {
    return <Table row={StaticArrow.row} />;
  }
}

/** The tag is in a function of the module. */
function grid() {
  return <Table row={() => <p>{Date.now()}</p>} />;
}
export class ByAHelper extends Component {
  render() {
    return <div>{grid()}</div>;
  }
}

/** Only the subclass renders the tag its base writes. */
abstract class HasATable extends Component {
  row(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  table() {
    return <Table row={this.row} />;
  }
}
export class ShowsIt extends HasATable {
  render() {
    return this.table();
  }
}

/** The base's own row is told of the base, and what a subclass puts in it of the subclass. */
export class WithACell extends Component {
  cell(): number {
    return 1;
  }
  row(id: number) {
    return (
      <p>
        {id + Date.now()}
        {this.cell()}
      </p>
    );
  }
  render(): RamondaNode {
    return <Table row={this.row} />;
  }
}
export class SameCell extends WithACell {}
export class OwnCell extends WithACell {
  override cell() {
    return Math.random();
  }
}

/** The override is two calls away from what the base hands over. */
export class WithALeaf extends Component {
  leaf(): number {
    return 1;
  }
  cell() {
    return this.leaf();
  }
  row() {
    return <p>{this.cell()}</p>;
  }
  render(): RamondaNode {
    return <Table row={this.row} />;
  }
}
export class OwnLeaf extends WithALeaf {
  override leaf() {
    return Math.random();
  }
}

/** An object's own method and getter, which the render does run. */
export class OnTheSpot extends Component {
  render() {
    const clock = {
      stamp() {
        return Date.now();
      },
      get now() {
        return performance.now();
      },
    };
    return (
      <p>
        {clock.stamp()}
        {clock.now}
      </p>
    );
  }
}

/** The object is made by a method, and its row is handed to a list. */
export class Elsewhere extends Component<{ ids: number[] }> {
  clock() {
    return {
      stamp() {
        return Date.now();
      },
      get now() {
        return performance.now();
      },
    };
  }
  render() {
    const cells = {
      row(id: number) {
        return <li key={id}>{Math.random()}</li>;
      },
    };
    return (
      <ul>
        {this.clock().stamp()}
        {this.clock().now}
        {list(this.props.ids, cells.row)}
      </ul>
    );
  }
}

/** The base takes the getter apart, and a subclass has its own. */
export class TakesApart extends Component {
  get size(): number {
    return 1;
  }
  row() {
    const { size } = this;
    return <p>{size}</p>;
  }
  render(): RamondaNode {
    return <Table row={this.row} />;
  }
}
export class OwnSize extends TakesApart {
  override get size() {
    return Date.now();
  }
}

/* ── correct code ── */

/** Bound from its own name, which the compiler refuses and the checker has to survive. */
export class FromItself extends Component {
  render() {
    // @ts-expect-error
    const row = row.bind(this);
    return <Table row={row} />;
  }
}

/** What is asked about is not what is handed over. */
class Picker extends Component<{ pick?: () => void }> {
  row(id: number) {
    return <p onclick={this.props.pick}>{id}</p>;
  }
  render() {
    return <Table row={(this.props.pick && this.row) as Row} />;
  }
}
export class ToAPicker extends Component {
  @state n = 0;
  pick() {
    this.n = 1;
  }
  save() {
    this.n = 2;
  }
  plain(id: number) {
    return <p>{id}</p>;
  }
  render() {
    return (
      <div>
        <Picker pick={this.pick} />
        <Table row={(this.save && this.plain) as Row} />
      </div>
    );
  }
}

/** A function written where it is handed to a click. */
export class Declared extends Component {
  row(id: number) {
    function press() {
      console.log(Date.now());
    }
    return <p onclick={press}>{id}</p>;
  }
  render() {
    return <Table row={this.row} />;
  }
}

declare class Chart extends Component<{ options: object }> {}
class Charted extends Component<{ done: () => void }> {
  render() {
    const { done } = this.props;
    return (
      <Chart
        options={{
          onClick() {
            done();
          },
          get later() {
            return done();
          },
        }}
      />
    );
  }
}
export class ToAChart extends Component {
  @state n = 0;
  finish() {
    this.n = 1;
  }
  render() {
    return <Charted done={this.finish} />;
  }
}

/** The tag is in a method nothing calls. */
export class Unused extends Component {
  @state n = 0;
  row(id: number) {
    this.n = id;
    return <p>{id}</p>;
  }
  unused() {
    return <Table row={this.row} />;
  }
  render() {
    return <button type="button" onclick={() => this.row(1)} />;
  }
}

abstract class Totals extends Component<{ cell: Row }> {
  @compute get sum(): unknown {
    return this.props.cell(1);
  }
  render(): RamondaNode {
    return <p>{String(this.sum)}</p>;
  }
}
export class NoTotals extends Totals {
  override get sum(): unknown {
    return 1;
  }
}
export class Overrides extends Component {
  row(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  render() {
    return <NoTotals cell={this.row} />;
  }
}

/** The inner class has a `row` of its own. */
export class Outer extends Component {
  @state n = 0;
  row() {
    this.n = 1;
  }
  make() {
    class Inner extends Component {
      row(id: number) {
        return <p>{id}</p>;
      }
      render() {
        return <Table row={this.row} />;
      }
    }
    return Inner;
  }
  render() {
    const Inner = this.make();
    return (
      <div>
        <Inner />
        <button type="button" onclick={this.row} />
      </div>
    );
  }
}
