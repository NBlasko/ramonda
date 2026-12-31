import { Component, createRef, ErrorBoundary, list, memoized, state } from "@ramonda/core";
import { Between, Button, Framed, Ping, Rows, SubTable, Table as Grid } from "./table";

function stamped(id: number) {
  return <p>{id + Date.now()}</p>;
}

export class Direct extends Component {
  @state n = 0;
  row(id: number) {
    this.n = id;
    return <p>{Math.random()}</p>;
  }
  render() {
    return <Grid row={this.row} />;
  }
}

export class HandedOn extends Component {
  row(id: number) {
    return this.cell(id);
  }
  @memoized cell(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  render() {
    return <Framed cell={this.row} />;
  }
}

export class Module extends Component {
  render() {
    return <Grid row={stamped} />;
  }
}

export class Chosen extends Component {
  @state wide = false;
  narrow(id: number) {
    return <p>{id}</p>;
  }
  broad(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  table() {
    const row = this.wide ? this.broad : this.narrow;
    return <Grid row={row} />;
  }
  render() {
    return <div>{this.table()}</div>;
  }
}

export class Inherited extends Component {
  row(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  head() {
    return <p>{Math.random()}</p>;
  }
  total() {
    return performance.now();
  }
  render() {
    return <SubTable row={this.row} head={this.head} total={this.total} />;
  }
}

export class Failing extends Component {
  failed() {
    return <p>{Date.now()}</p>;
  }
  render() {
    return (
      <ErrorBoundary fallback={this.failed}>
        <p>ok</p>
      </ErrorBoundary>
    );
  }
}

export class Listed extends Component<{ ids: { id: number }[]; rest: object }> {
  row(one: { id: number }) {
    return <li key={one.id}>{Date.now()}</li>;
  }
  foot() {
    return <li ref={createRef()}>end</li>;
  }
  render() {
    return <Rows {...this.props.rest} ids={this.props.ids} row={this.row} foot={this.foot} />;
  }
}

export class TwoAway extends Component {
  row(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  render() {
    return <Between cell={this.row} />;
  }
}

/** The body written in the tag. */
export class Written extends Component {
  @state n = 0;
  render() {
    return (
      <Grid
        row={(id) => {
          this.n = id;
          return <p>{id}</p>;
        }}
      />
    );
  }
}

/** Reached by its own render as well: one read, one report. */
export class Both extends Component {
  row(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  render() {
    return (
      <div>
        {this.row(0)}
        <Grid row={this.row} />
        {list([{ id: 1 }], (one) => (
          <Grid key={one.id} row={this.row} />
        ))}
      </div>
    );
  }
}

/** Nothing here runs while anything renders, or nothing says that it does. */
export class Quiet extends Component<{ rest: object }> {
  @state n = 0;
  press() {
    this.n = Date.now();
  }
  replaced(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  round(id: number) {
    return <p>{id + Date.now()}</p>;
  }
  fine(id: number) {
    return <p onclick={this.press}>{id}</p>;
  }
  render() {
    return (
      <div>
        <Button press={this.press} done={this.press} />
        <Grid row={this.replaced} {...this.props.rest} />
        <Ping row={this.round} />
        <Grid row={this.fine} />
      </div>
    );
  }
}
